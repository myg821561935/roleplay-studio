import { parseRoleplayResponse } from '../../agent/roleplayResponse.js';
import { runPiRuntime } from '../../agent/runtime/piRuntime.js';
import { extractActionEnvelope } from '../../simulation/actionProtocol.js';
import {
  attachRoutingMetadata,
  buildRoutingAttempt,
  buildRoutingMetadata,
  isAbortError,
  serializeToolResult
} from './providerRouting.js';
import { chunkText } from './turnStateHelpers.js';

export async function runCompleteWithFallback({
  providerClient,
  primaryProvider,
  fallbackChain = [],
  messages,
  taskKey = 'chat',
  tools = null,
  signal = null
}) {
  const chain = [primaryProvider, ...fallbackChain].filter(Boolean);
  const startedAt = Date.now();
  const attempts = [];
  let lastError;

  for (let index = 0; index < chain.length; index += 1) {
    const provider = chain[index];
    const attemptStartedAt = Date.now();
    try {
      signal?.throwIfAborted();
      const jsonTask = ['fact', 'summary'].includes(taskKey);
      const requestProvider = jsonTask && /^https:\/\/(?:api\.deepseek\.com|api\.openai\.com)(?:\/|$)/u.test(provider.baseUrl || '')
        ? { ...provider, responseFormat: 'json_object' }
        : provider;
      const result = await providerClient.complete({ provider: requestProvider, messages, tools, signal });
      attempts.push(buildRoutingAttempt({ provider, status: 'success', startedAt: attemptStartedAt }));
      return attachRoutingMetadata(result, {
        taskKey,
        primaryProvider,
        selectedProvider: provider,
        fallbackUsed: index > 0,
        attempts,
        startedAt
      });
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw error;
      lastError = error;
      attempts.push(buildRoutingAttempt({ provider, status: 'error', startedAt: attemptStartedAt, error }));
    }
  }
  if (lastError && typeof lastError === 'object') {
    lastError.routing = buildRoutingMetadata({
      taskKey,
      primaryProvider,
      selectedProvider: null,
      fallbackUsed: attempts.length > 1,
      attempts,
      startedAt
    });
  }
  throw lastError || new Error('ALL_PROVIDERS_FAILED');
}

export async function runStreamWithFallback({
  providerClient,
  primaryProvider,
  fallbackChain = [],
  messages,
  onToken,
  onReasoning = null,
  taskKey = 'chat',
  signal = null,
  tools = null
}) {
  const chain = [primaryProvider, ...fallbackChain].filter(Boolean);
  const startedAt = Date.now();
  const attempts = [];
  let lastError;
  let emitted = false;
  for (let index = 0; index < chain.length; index += 1) {
    if (signal?.aborted) {
      const abortError = new Error('GENERATION_ABORTED');
      abortError.code = 'GENERATION_ABORTED';
      throw abortError;
    }
    const provider = chain[index];
    const attemptStartedAt = Date.now();
    try {
      const result = await providerClient.stream({
        provider,
        messages,
        tools,
        signal,
        onReasoning: typeof onReasoning === 'function' ? async (chunk) => { await onReasoning(chunk); } : undefined,
        onToken: async (token) => {
          emitted = true;
          await onToken?.(token);
        }
      });
      attempts.push(buildRoutingAttempt({ provider, status: 'success', startedAt: attemptStartedAt }));
      return attachRoutingMetadata(result, {
        taskKey,
        primaryProvider,
        selectedProvider: provider,
        fallbackUsed: index > 0,
        attempts,
        startedAt
      });
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) {
        const abortError = new Error('GENERATION_ABORTED');
        abortError.code = 'GENERATION_ABORTED';
        abortError.routing = buildRoutingMetadata({
          taskKey,
          primaryProvider,
          selectedProvider: provider,
          fallbackUsed: index > 0,
          attempts,
          startedAt
        });
        throw abortError;
      }
      if (emitted) throw error;
      lastError = error;
      attempts.push(buildRoutingAttempt({ provider, status: 'error', startedAt: attemptStartedAt, error }));
    }
  }
  if (lastError && typeof lastError === 'object') {
    lastError.routing = buildRoutingMetadata({
      taskKey,
      primaryProvider,
      selectedProvider: null,
      fallbackUsed: attempts.length > 1,
      attempts,
      startedAt
    });
  }
  throw lastError || new Error('ALL_PROVIDERS_FAILED');
}

export async function runCompleteWithToolLoop({
  agentRuntime,
  providerClient,
  listTools,
  executeTool,
  completeWithFallback,
  streamWithFallback,
  provider,
  fallbackChain,
  messages,
  taskKey = 'chat',
  tools = null,
  onToken = null,
  onReasoning = null,
  signal = null
}) {
  const mcpTools = Array.isArray(tools) ? tools : await listTools();
  if (agentRuntime === 'pi') {
    let prefix = '';
    const streamed = typeof onToken === 'function' && typeof providerClient.stream === 'function';
    const result = await runPiRuntime({
      messages,
      tools: mcpTools,
      signal,
      executeTool,
      complete: async (currentMessages) => {
        const call = streamed ? streamWithFallback : completeWithFallback;
        const next = await call({
          primaryProvider: provider,
          fallbackChain,
          messages: currentMessages,
          taskKey,
          tools: mcpTools.length ? mcpTools : null,
          onToken,
          onReasoning,
          signal
        });
        if (streamed && next.toolCalls?.length) prefix += next.content || '';
        if (!streamed && onToken && !next.toolCalls?.length) {
          if (next.reasoning) await onReasoning?.(next.reasoning);
          for (const token of chunkText(parseRoleplayResponse(extractActionEnvelope(next.content).content).content)) {
            signal?.throwIfAborted();
            await onToken(token);
          }
        }
        return next;
      }
    });
    return prefix ? { ...result, content: prefix + result.content } : result;
  }
  if (!mcpTools.length) {
    return completeWithFallback({ primaryProvider: provider, fallbackChain, messages, taskKey, signal });
  }

  const MAX_TOOL_ROUNDS = 5;
  let currentMessages = [...messages];
  let streamedPrefix = '';
  let result = null;

  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    signal?.throwIfAborted();
    const streamed = typeof onToken === 'function' && typeof providerClient.stream === 'function';
    const call = streamed ? streamWithFallback : completeWithFallback;
    result = await call({
      primaryProvider: provider,
      fallbackChain,
      messages: currentMessages,
      taskKey,
      tools: mcpTools,
      onToken,
      onReasoning,
      signal
    });

    if (!Array.isArray(result.toolCalls) || result.toolCalls.length === 0) {
      if (!streamed && onToken) {
        if (result.reasoning) await onReasoning?.(result.reasoning);
        for (const token of chunkText(parseRoleplayResponse(extractActionEnvelope(result.content).content).content)) {
          signal?.throwIfAborted();
          await onToken(token);
        }
      }
      if (streamedPrefix) result = { ...result, content: streamedPrefix + result.content };
      return result;
    }
    if (streamed && result.content) streamedPrefix += result.content;

    currentMessages = [
      ...currentMessages,
      {
        role: 'assistant',
        content: result.content || '',
        tool_calls: result.toolCalls.map((callItem) => ({
          id: callItem.id,
          type: 'function',
          function: { name: callItem.name, arguments: JSON.stringify(callItem.arguments) }
        }))
      }
    ];

    for (const callItem of result.toolCalls) {
      signal?.throwIfAborted();
      const toolResult = await executeTool(callItem, signal);
      signal?.throwIfAborted();
      currentMessages.push({
        role: 'tool',
        tool_call_id: callItem.id,
        content: toolResult
      });
    }
  }

  throw new Error('工具调用达到本轮上限，请简化操作后重试。');
}

export async function listConnectedMcpTools(mcpRegistry) {
  if (!mcpRegistry) return [];
  try {
    const tools = await mcpRegistry.listAllTools();
    return Array.isArray(tools) ? tools : [];
  } catch {
    return [];
  }
}

export async function callMcpToolByName(mcpRegistry, call, signal = null) {
  if (!mcpRegistry) return JSON.stringify({ error: 'MCP registry not available' });
  const tools = await listConnectedMcpTools(mcpRegistry);
  const tool = tools.find((entry) => entry.toolName === call.name || entry.name === call.name) || null;
  if (!tool) return JSON.stringify({ error: `Tool ${call.name} not found` });
  try {
    const result = await mcpRegistry.callTool({
      serverId: tool.serverId,
      toolName: tool.toolName,
      arguments: call.arguments || {},
      ...(signal ? { signal } : {})
    });
    return serializeToolResult(result);
  } catch (error) {
    return JSON.stringify({ error: error.message || 'Tool execution failed' });
  }
}
