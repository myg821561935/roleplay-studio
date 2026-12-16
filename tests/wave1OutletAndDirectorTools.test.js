import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp } from 'node:fs/promises';
import { createApp } from '../server/app.js';
import { JsonStore } from '../server/lib/jsonStore.js';
import { ConfigService } from '../server/config/configService.js';
import { SessionService } from '../server/services/sessionService.js';
import { AgentService } from '../server/services/agentService.js';
import { assemblePrompt } from '../server/agent/promptAssembler.js';
import { normalizeWorldBook } from '../server/character/worldBookImport.js';

test('WorldBook position 7 / outlet injects into {{outlet::name}} slots and only degrades unconsumed outlets', () => {
  const imported = normalizeWorldBook([
    {
      name: '气候法则',
      content: '常年雷雨不断。',
      position: 7,
      outletName: 'WeatherSlot',
      constant: true
    },
    {
      name: '未被预设消费的插槽',
      content: '兜底保留文本。',
      position: 'outlet',
      extensions: { outlet_name: 'OrphanSlot' },
      constant: true
    }
  ]);
  assert.equal(imported[0].position, 'outlet');

  const assembled = assemblePrompt({
    characterCard: { name: '林栖', description: '旅人' },
    worldBook: imported,
    promptModules: [
      { id: 'sys-weather', content: '环境约定：{{outlet::WeatherSlot}}', role: 'system', enabled: true }
    ],
    messages: [{ role: 'user', content: '出发' }],
    userMessage: '抬头看天'
  });

  const slotMsg = assembled.messages.find((m) => m.role === 'system' && m.content.includes('环境约定：'));
  assert.ok(slotMsg);
  assert.match(slotMsg.content, /气候法则\n常年雷雨不断/);
  assert.equal(
    assembled.messages.some((m) => m.role === 'system' && m.content.includes('# 世界书（扩展效果后）') && m.content.includes('气候法则')),
    false
  );
  assert.equal(
    assembled.messages.some((m) => m.role === 'system' && m.content.includes('# 世界书（扩展效果后）') && m.content.includes('兜底保留文本')),
    true
  );
  assert.equal(assembled.sections.worldBookPositionCompatibility.length, 1);
  assert.equal(assembled.sections.worldBookPositionCompatibility[0].capability, 'outlet');
  assert.equal(assembled.sections.worldBookPositionCompatibility[0].title, '未被预设消费的插槽');
});

test('Director control trio: impersonateUser, guided regenerate, and partial selection rewrite', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wave1-director-'));
  const store = new JsonStore(root);
  const configService = new ConfigService(store);
  const sessionService = new SessionService(store);
  await configService.saveProviders({
    activeProviderId: 'mock',
    providers: [{
      id: 'mock',
      kind: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:9999/v1',
      apiKey: 'secret',
      model: 'mock-rp'
    }]
  });
  await configService.savePersona({ name: '沈夜', enabled: true, personality: '冷静敏锐', description: '查案人' });

  const capturedPrompts = [];
  let mode = 'reply';
  const agent = new AgentService({
    configService,
    sessionService,
    providerClient: {
      complete: async ({ messages }) => {
        capturedPrompts.push(messages);
        if (mode === 'impersonate') {
          return { content: '我压低声音，指尖停在腰间佩刀上：“阁下何必藏头露尾？”' };
        }
        if (mode === 'guided-regen') {
          return { content: '他缓缓放下茶盏，目光幽深地盯着你。“此事另有隐情。”' };
        }
        if (mode === 'partial-rewrite') {
          return { content: '眼神骤然冷冽如冰，却仍保持克制。' };
        }
        return { content: '他抬头看了你一眼，表情平淡地继续斟茶。' };
      }
    }
  });

  // 1. Impersonate
  mode = 'impersonate';
  const imp = await agent.impersonateUser({ sessionId: 'main', draftHint: '拔刀试探' });
  assert.match(imp.text, /佩刀/);
  assert.match(capturedPrompts.at(-1)[1].content, /拔刀试探/);

  // 2. Normal turn followed by Guided Regenerate
  mode = 'reply';
  const firstTurn = await agent.sendMessage({ sessionId: 'main', content: '我推开雅间木门。' });
  const assistantId = firstTurn.reply.id;

  mode = 'guided-regen';
  const regen = await agent.regenerateAssistantMessage({
    sessionId: 'main',
    messageId: assistantId,
    directorGuidance: '让她语气更压抑克制，留一个悬念'
  });
  assert.equal(regen.reply.swipes.length, 2);
  assert.equal(regen.reply.directorGuidance, '让她语气更压抑克制，留一个悬念');
  assert.equal(
    capturedPrompts.at(-1).some((m) => m.role === 'system' && m.content.includes('让她语气更压抑克制')),
    true
  );

  // 3. Partial selection rewrite
  mode = 'partial-rewrite';
  const rewritten = await agent.rewriteMessageSelection({
    sessionId: 'main',
    messageId: assistantId,
    selectedText: '目光幽深地盯着你。',
    instruction: '改成冷冽压抑的压迫感'
  });
  assert.equal(rewritten.reply.swipes.length, 3);
  assert.match(rewritten.reply.content, /眼神骤然冷冽如冰，却仍保持克制。/);
  assert.match(rewritten.reply.content, /此事另有隐情/);

  await assert.rejects(
    () => agent.rewriteMessageSelection({ sessionId: 'main', messageId: assistantId, selectedText: '不存在的原文' }),
    /SELECTION_NOT_FOUND/
  );
});

test('HTTP API exposes POST /api/chat/impersonate and POST /api/messages/:id/rewrite-selection', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wave1-http-'));
  const app = createApp({
    rootDir: root,
    providerClient: {
      complete: async ({ messages }) => {
        const sys = messages[0]?.content || '';
        if (sys.includes('Impersonate')) return { content: '我拱手一礼，静待对方开口。' };
        if (sys.includes('局部选段改写')) return { content: '月光悄然洒落窗棂。' };
        return { content: '月色照进屋檐。门扉轻响。' };
      }
    }
  });

  const callApi = async (method, urlPath, body) => {
    const chunks = [];
    const req = {
      method,
      url: urlPath,
      headers: {
        host: '127.0.0.1:3000',
        origin: 'http://127.0.0.1:3000',
        'sec-fetch-site': 'same-origin',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {})
      },
      async *[Symbol.asyncIterator]() {
        if (body !== undefined) yield Buffer.from(JSON.stringify(body));
      }
    };
    let statusCode = 200;
    const res = {
      writeHead(code) { statusCode = code; },
      setHeader() {},
      end(data) { if (data) chunks.push(Buffer.from(data)); }
    };
    await app(req, res);
    return { statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  };

  try {
    await callApi('PUT', '/api/providers', {
      activeProviderId: 'mock',
      providers: [{ id: 'mock', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'm' }]
    });
    const imp = await callApi('POST', '/api/chat/impersonate', { sessionId: 'main' });
    assert.equal(imp.statusCode, 200);
    assert.match(imp.data.text, /拱手一礼/);

    const chat = await callApi('POST', '/api/chat', { sessionId: 'main', content: '进屋查看。' });
    const msgId = chat.data.reply.id;
    const rewrite = await callApi('POST', `/api/messages/${encodeURIComponent(msgId)}/rewrite-selection`, {
      sessionId: 'main',
      selectedText: '月色照进屋檐。',
      instruction: '更唯美一些'
    });
    assert.equal(rewrite.statusCode, 200);
    assert.match(rewrite.data.reply.content, /月光悄然洒落窗棂。门扉轻响。/);
  } finally {
    app.close();
  }
});
