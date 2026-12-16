const DEFAULT_BASE_URL = 'https://api.anthropic.com/v1';
const DEFAULT_VERSION = '2023-06-01';

export function buildAnthropicRequest({ provider, messages, stream = false }) {
  const validated = validateAnthropicRequest({ provider, messages });
  const baseUrl = String(provider.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const systemList = validated.messages
    .filter((message) => message.role === 'system')
    .map((message) => String(message.content || '').trim())
    .filter(Boolean);
  const system = systemList.join('\n\n');
  const chatMessages = validated.messages
    .filter((message) => message.role !== 'system')
    .map((message) => ({
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content: String(message.content || '')
    }));

  const cachingEnabled = provider.promptCaching === 'enabled' || provider.promptCaching === true;
  if (cachingEnabled && chatMessages.length >= 3) {
    const anchor = chatMessages[chatMessages.length - 2];
    if (anchor.content) {
      anchor.content = [{ type: 'text', text: anchor.content, cache_control: { type: 'ephemeral' } }];
    }
  }

  const body = {
    model: validated.model,
    max_tokens: Number(provider.maxTokens ?? 2000),
    temperature: Number(provider.temperature ?? 0.9),
    messages: chatMessages
  };
  if (provider.topP !== undefined && provider.topP !== null && provider.topP !== '') {
    body.top_p = Number(provider.topP);
  }
  if (provider.topK !== undefined && provider.topK !== null && provider.topK !== '') {
    body.top_k = Math.trunc(Number(provider.topK));
  }
  if (Array.isArray(provider.stopSequences) && provider.stopSequences.length) {
    body.stop_sequences = provider.stopSequences.map(String).filter(Boolean).slice(0, 8);
  }
  if (String(provider.reasoningMode || '').toLowerCase() === 'enabled') {
    const budget = Math.max(1024, Math.trunc(Number(provider.reasoningBudgetTokens || 4096)));
    body.max_tokens = Math.max(body.max_tokens, budget + 1024);
    body.thinking = { type: 'enabled', budget_tokens: budget };
    delete body.temperature;
  }
  if (cachingEnabled && systemList.length) {
    const staticCount = systemList.length > 1 ? systemList.length - 1 : 1;
    const staticText = systemList.slice(0, staticCount).join('\n\n');
    const tailText = systemList.slice(staticCount).join('\n\n');
    body.system = [
      { type: 'text', text: staticText, cache_control: { type: 'ephemeral' } },
      ...(tailText ? [{ type: 'text', text: tailText }] : [])
    ];
  } else if (system) {
    body.system = system;
  }
  if (stream) body.stream = true;

  return {
    url: `${baseUrl}/messages`,
    init: {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': validated.apiKey,
        'anthropic-version': String(provider.version || DEFAULT_VERSION),
        ...filterHeaders(provider.headers)
      },
      body: JSON.stringify(body)
    }
  };
}

export async function callAnthropic({ provider, messages, fetchImpl = fetch, signal = null }) {
  const { url, init } = buildAnthropicRequest({ provider, messages });
  const response = await fetchImpl(url, signal ? { ...init, signal } : init);
  return readAnthropicResponse(response);
}

export async function streamAnthropic({ provider, messages, onToken, onReasoning, fetchImpl = fetch, signal = null }) {
  const { url, init } = buildAnthropicRequest({ provider, messages, stream: true });
  const response = await fetchImpl(url, signal ? { ...init, signal } : init);
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Anthropic stream error ${response.status}: ${text.slice(0, 240)}`);
  }
  if (!response.body?.getReader) {
    throw new Error('Anthropic stream response missing readable body');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let reasoning = '';
  let usage = null;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split('\n\n');
      buffer = events.pop() || '';
      for (const eventText of events) {
        const parsed = readAnthropicStreamEvent(eventText);
        if (!parsed) continue;
        if (parsed.usage) usage = mergeAnthropicUsage(usage, parsed.usage);
        if (parsed.thinking) {
          reasoning += parsed.thinking;
          await onReasoning?.(parsed.thinking);
        }
        if (parsed.text) {
          content += parsed.text;
          await onToken?.(parsed.text);
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }

  return {
    content,
    ...(reasoning ? { reasoning } : {}),
    ...(usage ? { usage } : {}),
    raw: usage ? { usage } : null
  };
}

function mergeAnthropicUsage(prev, next) {
  const base = { ...(prev || {}) };
  if (Number.isFinite(Number(next.input_tokens))) base.prompt_tokens = Number(next.input_tokens);
  if (Number.isFinite(Number(next.output_tokens))) base.completion_tokens = Number(next.output_tokens);
  if (Number.isFinite(Number(next.cache_read_input_tokens))) base.cache_read_input_tokens = Number(next.cache_read_input_tokens);
  if (Number.isFinite(Number(next.cache_creation_input_tokens))) base.cache_creation_input_tokens = Number(next.cache_creation_input_tokens);
  if (Number.isFinite(base.prompt_tokens) || Number.isFinite(base.completion_tokens)) {
    base.total_tokens = Number(base.prompt_tokens || 0) + Number(base.completion_tokens || 0);
  }
  return base;
}

function readAnthropicStreamEvent(eventText) {
  const lines = String(eventText || '').split('\n');
  let eventType = '';
  for (const line of lines) {
    if (line.startsWith('event: ')) {
      eventType = line.slice(7).trim();
    } else if (line.startsWith('data: ')) {
      const data = line.slice(6).trim();
      if (!data) continue;
      try {
        const payload = JSON.parse(data);
        if (eventType === 'message_start' && payload?.message?.usage) {
          return { text: '', thinking: '', usage: payload.message.usage };
        }
        if (eventType === 'message_delta' && payload?.usage) {
          return { text: '', thinking: '', usage: payload.usage };
        }
        if (eventType === 'content_block_delta' && payload?.delta?.type === 'text_delta') {
          return { text: payload.delta.text || '', thinking: '' };
        }
        if (eventType === 'content_block_delta' && payload?.delta?.type === 'thinking_delta') {
          return { text: '', thinking: payload.delta.thinking || '' };
        }
      } catch {
        // ignore parse error
      }
    }
  }
  return null;
}

export async function readAnthropicResponse(response) {
  const text = await response.text();
  const payload = parseJson(text, response.status);
  if (!response.ok) {
    throw new Error(`Anthropic provider error ${response.status}: ${JSON.stringify(payload).slice(0, 240)}`);
  }

  const content = Array.isArray(payload.content)
    ? payload.content
      .filter((part) => part?.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('')
    : '';
  const reasoning = Array.isArray(payload.content)
    ? payload.content
      .filter((part) => part?.type === 'thinking' && typeof part.thinking === 'string')
      .map((part) => part.thinking)
      .join('')
    : '';

  if (!content) {
    throw new Error(`Anthropic response missing assistant content: ${JSON.stringify(payload).slice(0, 240)}`);
  }

  const usage = payload?.usage ? mergeAnthropicUsage(null, payload.usage) : null;
  return {
    content,
    ...(reasoning ? { reasoning } : {}),
    ...(usage ? { usage } : {}),
    raw: payload
  };
}

function validateAnthropicRequest({ provider, messages }) {
  if (!provider || typeof provider !== 'object' || Array.isArray(provider)) {
    throw new Error('provider must be an object');
  }
  if (!Array.isArray(messages)) throw new Error('messages must be an array');
  return {
    apiKey: requireNonEmptyString(provider.apiKey, 'Provider apiKey is required'),
    model: requireNonEmptyString(provider.model, 'Provider model is required'),
    messages
  };
}

function requireNonEmptyString(value, message) {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(message);
  return value.trim();
}

function filterHeaders(headers = {}) {
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return {};
  const reserved = new Set(['content-type', 'x-api-key', 'anthropic-version']);
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !reserved.has(name.toLowerCase())));
}

function parseJson(text, status) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Anthropic provider returned non-JSON response ${status}: ${text.slice(0, 160)}`);
  }
}
