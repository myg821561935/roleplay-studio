import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp } from 'node:fs/promises';
import { buildAnthropicRequest, readAnthropicResponse, streamAnthropic } from '../server/provider/anthropic.js';
import { buildGeminiRequest, readGeminiResponse, streamGemini } from '../server/provider/gemini.js';
import { buildOpenAICompatibleRequest, streamOpenAICompatible } from '../server/provider/openaiCompatible.js';
import { JsonStore } from '../server/lib/jsonStore.js';
import { ConfigService } from '../server/config/configService.js';
import { buildUsageSnapshot } from '../server/services/agent/usageLedger.js';
import { readSseResponse } from '../public/modules/streamingTransport.js';
import { createMessageReasoningNode, updateStreamingReasoningNode } from '../public/modules/messageReasoningView.js';

test('ConfigService normalizes advanced RP samplers, reasoning budget, and promptCaching', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wave1-cfg-'));
  const service = new ConfigService(new JsonStore(root));
  await service.saveProviders({
    activeProviderId: 'custom-rp',
    providers: [{
      id: 'custom-rp',
      kind: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:8080/v1',
      apiKey: 'local',
      model: 'qwen3-rp',
      topP: 0.92,
      topK: 48,
      minP: 0.06,
      repetitionPenalty: 1.08,
      stopSequences: ['<|end|>', '用户：'],
      reasoningMode: 'enabled',
      reasoningEffort: 'high',
      reasoningBudgetTokens: 4096,
      promptCaching: 'enabled'
    }]
  });

  const saved = (await service.getAll()).providers.providers[0];
  assert.equal(saved.topP, 0.92);
  assert.equal(saved.topK, 48);
  assert.equal(saved.minP, 0.06);
  assert.equal(saved.repetitionPenalty, 1.08);
  assert.deepEqual(saved.stopSequences, ['<|end|>', '用户：']);
  assert.equal(saved.reasoningEffort, 'high');
  assert.equal(saved.reasoningBudgetTokens, 4096);
  assert.equal(saved.promptCaching, 'enabled');
});

test('Anthropic request enables extended thinking, ephemeral caching blocks, and streams thinking_delta', async () => {
  const { init } = buildAnthropicRequest({
    provider: {
      apiKey: 'sk-ant',
      model: 'claude-sonnet-4-5',
      maxTokens: 2048,
      temperature: 0.85,
      topK: 32,
      reasoningMode: 'enabled',
      reasoningBudgetTokens: 2048,
      promptCaching: 'enabled',
      stopSequences: ['\nHuman:']
    },
    messages: [
      { role: 'system', content: '世界书主设定。' },
      { role: 'system', content: '本轮动态指令。' },
      { role: 'user', content: '第一轮' },
      { role: 'assistant', content: '第一回应' },
      { role: 'user', content: '第二轮' }
    ]
  });

  const body = JSON.parse(init.body);
  assert.equal(body.temperature, undefined);
  assert.deepEqual(body.thinking, { type: 'enabled', budget_tokens: 2048 });
  assert.equal(body.max_tokens, 3072);
  assert.equal(body.top_k, 32);
  assert.deepEqual(body.stop_sequences, ['\nHuman:']);
  assert.equal(Array.isArray(body.system), true);
  assert.deepEqual(body.system[0].cache_control, { type: 'ephemeral' });
  assert.equal(Array.isArray(body.messages[1].content), true);
  assert.deepEqual(body.messages[1].content[0].cache_control, { type: 'ephemeral' });

  const reasoningChunks = [];
  const tokenChunks = [];
  const sseBody = [
    'event: message_start\ndata: {"message":{"usage":{"input_tokens":1200,"cache_read_input_tokens":900,"cache_creation_input_tokens":300}}}\n\n',
    'event: content_block_delta\ndata: {"delta":{"type":"thinking_delta","thinking":"先梳理线索。"}}\n\n',
    'event: content_block_delta\ndata: {"delta":{"type":"text_delta","text":"窗外细雨微斜。"}}\n\n',
    'event: message_delta\ndata: {"usage":{"output_tokens":45}}\n\n'
  ].join('');
  const streamResult = await streamAnthropic({
    provider: { apiKey: 'sk-ant', model: 'claude-sonnet-4-5' },
    messages: [{ role: 'user', content: '测试' }],
    onReasoning: (chunk) => reasoningChunks.push(chunk),
    onToken: (token) => tokenChunks.push(token),
    fetchImpl: async () => new Response(sseBody, { status: 200 })
  });

  assert.equal(reasoningChunks.join(''), '先梳理线索。');
  assert.equal(tokenChunks.join(''), '窗外细雨微斜。');
  assert.equal(streamResult.reasoning, '先梳理线索。');
  assert.equal(streamResult.usage.cache_read_input_tokens, 900);

  const nonStream = await readAnthropicResponse(new Response(JSON.stringify({
    content: [
      { type: 'thinking', thinking: '内部推演' },
      { type: 'text', text: '最终台词' }
    ],
    usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 80 }
  }), { status: 200 }));
  assert.equal(nonStream.reasoning, '内部推演');
  assert.equal(nonStream.content, '最终台词');
});

test('Gemini separates thought parts from story text and forwards thinkingConfig + samplers', async () => {
  const { init } = buildGeminiRequest({
    provider: {
      apiKey: 'gem-key',
      model: 'gemini-2.5-pro',
      topP: 0.9,
      topK: 40,
      reasoningMode: 'enabled',
      reasoningBudgetTokens: 2048,
      stopSequences: ['STOP']
    },
    messages: [{ role: 'user', content: '行动' }]
  });
  const body = JSON.parse(init.body);
  assert.equal(body.generationConfig.topP, 0.9);
  assert.equal(body.generationConfig.topK, 40);
  assert.deepEqual(body.generationConfig.stopSequences, ['STOP']);
  assert.deepEqual(body.generationConfig.thinkingConfig, { includeThoughts: true, thinkingBudget: 2048 });

  const thoughts = [];
  const tokens = [];
  const sse = [
    'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"先分析态度。"}]}}]}\n\n',
    'data: {"candidates":[{"content":{"parts":[{"text":"她抬眸望向你。"}]}}],"usageMetadata":{"promptTokenCount":300,"candidatesTokenCount":50,"cachedContentTokenCount":200,"thoughtsTokenCount":120}}\n\n'
  ].join('');
  const result = await streamGemini({
    provider: { apiKey: 'gem-key', model: 'gemini-2.5-pro' },
    messages: [{ role: 'user', content: '行动' }],
    onReasoning: (c) => thoughts.push(c),
    onToken: (t) => tokens.push(t),
    fetchImpl: async () => new Response(sse, { status: 200 })
  });
  assert.equal(thoughts.join(''), '先分析态度。');
  assert.equal(tokens.join(''), '她抬眸望向你。');
  assert.equal(result.reasoning, '先分析态度。');
  assert.equal(result.usage.cached_tokens, 200);
  assert.equal(result.usage.reasoning_tokens, 120);

  const nonStream = await readGeminiResponse(new Response(JSON.stringify({
    candidates: [{ content: { parts: [{ thought: true, text: '推理' }, { text: '正文' }] } }]
  }), { status: 200 }));
  assert.equal(nonStream.reasoning, '推理');
  assert.equal(nonStream.content, '正文');
});

test('OpenAI-compatible forwards OpenRouter cache breakpoints, samplers, and streams reasoning', async () => {
  const { init } = buildOpenAICompatibleRequest({
    provider: {
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'or-key',
      model: 'anthropic/claude-sonnet-4',
      topK: 50,
      minP: 0.05,
      repetitionPenalty: 1.07,
      reasoningEffort: 'medium',
      promptCaching: 'enabled',
      stopSequences: ['###']
    },
    messages: [
      { role: 'system', content: '系统主设定' },
      { role: 'user', content: '问1' },
      { role: 'assistant', content: '答1' },
      { role: 'user', content: '问2' }
    ]
  });
  const body = JSON.parse(init.body);
  assert.equal(body.top_k, 50);
  assert.equal(body.min_p, 0.05);
  assert.equal(body.repetition_penalty, 1.07);
  assert.equal(body.reasoning_effort, 'medium');
  assert.deepEqual(body.stop, ['###']);
  assert.deepEqual(body.messages[0].content[0].cache_control, { type: 'ephemeral' });
  assert.deepEqual(body.messages[2].content[0].cache_control, { type: 'ephemeral' });

  const reasoningSeen = [];
  const sse = [
    'data: {"choices":[{"delta":{"reasoning_content":"深度推演中"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"落笔成章。"}}],"usage":{"prompt_tokens":500,"completion_tokens":30,"prompt_tokens_details":{"cached_tokens":400},"completion_tokens_details":{"reasoning_tokens":90}}}\n\n',
    'data: [DONE]\n\n'
  ].join('');
  const result = await streamOpenAICompatible({
    provider: { baseUrl: 'https://api.example.com/v1', apiKey: 'k', model: 'm' },
    messages: [{ role: 'user', content: '你好' }],
    onReasoning: (c) => reasoningSeen.push(c),
    onToken: () => {},
    fetchImpl: async () => new Response(sse, { status: 200 })
  });
  assert.equal(reasoningSeen.join(''), '深度推演中');
  assert.equal(result.reasoning, '深度推演中');

  const usage = buildUsageSnapshot({ provider: { id: 'p1', model: 'm' }, content: result.content, providerResult: result });
  assert.equal(usage.cachedPromptTokens, 400);
  assert.equal(usage.reasoningTokens, 90);
});

test('Frontend SSE transport and messageReasoningView stream and fold reasoning drawers', async () => {
  const events = [];
  const sseResponse = new Response([
    'event: reasoning\ndata: {"content":"分析伏笔..."}\n\n',
    'event: token\ndata: {"content":"风起青萍之末。"}\n\n',
    'event: done\ndata: {"ok":true}\n\n'
  ].join(''), { status: 200 });
  const res = await readSseResponse(sseResponse, {
    onReasoning: (c) => events.push(['reasoning', c]),
    onToken: (t) => events.push(['token', t])
  });
  assert.equal(res.ok, true);
  assert.deepEqual(events, [['reasoning', '分析伏笔...'], ['token', '风起青萍之末。']]);

  const fakeDoc = {
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        children: [],
        className: '',
        textContent: '',
        open: false,
        append(...nodes) { this.children.push(...nodes); },
        insertBefore(node, ref) {
          const idx = this.children.indexOf(ref);
          if (idx >= 0) this.children.splice(idx, 0, node);
          else this.children.push(node);
        }
      };
    }
  };
  const contentNode = fakeDoc.createElement('div');
  const article = fakeDoc.createElement('article');
  article.append(contentNode);
  const preview = { node: article, contentNode };
  updateStreamingReasoningNode(preview, '思考一段', fakeDoc);
  updateStreamingReasoningNode(preview, '思考二段', fakeDoc);
  assert.equal(preview.reasoningNode.open, true);
  assert.equal(preview.reasoningBodyNode.textContent, '思考一段思考二段');

  const staticDrawer = createMessageReasoningNode({
    reasoning: '已完成思考内容',
    usage: { reasoningTokens: 64 }
  }, fakeDoc);
  assert.equal(staticDrawer.className, 'message-reasoning-drawer');
  assert.match(staticDrawer.children[0].textContent, /思考过程.*64 tokens/);
  assert.equal(staticDrawer.children[1].textContent, '已完成思考内容');
});
