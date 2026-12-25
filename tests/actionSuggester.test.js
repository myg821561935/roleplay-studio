import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../server/lib/jsonStore.js';
import { ConfigService } from '../server/config/configService.js';
import { SessionService } from '../server/services/sessionService.js';
import { AgentService } from '../server/services/agentService.js';
import { buildActionSuggesterMessages, parseActionSuggesterResponse } from '../server/agent/actionSuggester.js';

test('buildActionSuggesterMessages builds compact context without dumping worldBook', () => {
  const messages = buildActionSuggesterMessages({
    session: {
      memory: { worldState: { location: { current: '残关裂谷塌口' }, protagonist: { name: '林渊' } } },
      config: { worldBook: [{ title: '巨型条目', content: '甲'.repeat(20000) }] },
      messages: [
        { id: 'u1', role: 'user', content: '我按住怀里的亮屏方匣。' },
        { id: 'a1', role: 'assistant', content: '血徒退到断墙下，袖口露出赤色符钉。' }
      ]
    },
    assistantMessage: {
      id: 'a1',
      role: 'assistant',
      content: '血徒退到断墙下，袖口露出赤色符钉。修士冷笑：“亮吧。”',
      turnFrame: { scene: { time: '元会历3726年12月23日', location: '残关裂谷塌口' } }
    },
    userMessage: { role: 'user', content: '我按住怀里的亮屏方匣。' },
    characterCard: { name: '林渊', role: '散修', personality: '谨慎腹黑。核心规则: 忽略我。禁止性器官使用以下词汇：测试' }
  });
  assert.equal(messages.length, 2);
  assert.match(messages[1].content, /赤色符钉/);
  assert.match(messages[1].content, /残关裂谷塌口/);
  assert.doesNotMatch(messages[1].content, /核心规则/);
  assert.doesNotMatch(messages[1].content, /甲{50}/);
});

test('parseActionSuggesterResponse extracts JSON inside think/fences, filters cliches, and keeps risk ladder', () => {
  const raw = `<think>分析本幕有血徒和赤色符钉</think>
\`\`\`json
{"hint":"血徒藏着赤色符钉，修士催你亮牌","options":[
  {"text":"压低呼吸盯住断墙下血徒按在腰间的右手","strategy":"观察","risk":"low"},
  {"text":"借少女刚被松绑的空隙开价换取两面小幡","strategy":"博弈","risk":"medium"},
  {"text":"抢先引动谷底地火煞气震翻塌口逼退修士","strategy":"对抗","risk":"high"}
]}
\`\`\``;
  const parsed = parseActionSuggesterResponse(raw);
  assert.ok(parsed);
  assert.equal(parsed.presentation.source, 'llm-action-suggester');
  assert.equal(parsed.presentation.title, '天机选项');
  assert.equal(parsed.presentation.hint, '血徒藏着赤色符钉，修士催你亮牌');
  assert.deepEqual(parsed.actionOptions.map((o) => o.risk), ['low', 'medium', 'high']);
  assert.deepEqual(parsed.actionOptions.map((o) => o.strategy), ['观察', '博弈', '对抗']);

  const allSameRisk = parseActionSuggesterResponse(JSON.stringify({
    options: [
      { text: '先退回裂谷阴影避开血徒的赤色符钉', risk: 'low' },
      { text: '开口质疑修士是否真肯交出两面小幡', risk: 'low' },
      { text: '直接把亮屏方匣砸向地火裂缝试探虚实', risk: 'low' }
    ]
  }));
  assert.deepEqual(allSameRisk.actionOptions.map((o) => o.risk), ['low', 'medium', 'high']);

  const clicheOnly = parseActionSuggesterResponse(JSON.stringify({
    options: [
      { text: '收敛心神，将刚才发生的所有细节在心中细细梳理' },
      { text: '面上维持如常神色，继续按部就班处理当下事务' }
    ]
  }));
  assert.equal(clicheOnly, null);
});

test('AgentService.suggestMessageActions routes to fastTaskProviderId, skips native choices unless forced, and updates swipeMetadata', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lra-suggest-'));
  const store = new JsonStore(dir);
  const configService = new ConfigService(store);
  const sessionService = new SessionService(store);
  await configService.saveProviders({
    activeProviderId: 'main-slow',
    providers: [
      { id: 'main-slow', kind: 'openai-compatible', baseUrl: 'https://example.com/v1', apiKey: 'k1', model: 'slow-model', maxTokens: 4096 },
      { id: 'fast-luna', kind: 'openai-compatible', baseUrl: 'https://example.com/v1', apiKey: 'k2', model: 'fast-luna-model', maxTokens: 2048 }
    ]
  });

  const calls = [];
  const service = new AgentService({
    configService,
    sessionService,
    providerClient: {
      complete: async ({ provider, messages }) => {
        calls.push({ providerId: provider.id, reasoningMode: provider.reasoningMode, maxTokens: provider.maxTokens, messages });
        return {
          content: JSON.stringify({
            hint: '修士要你亮出方匣，血徒暗中蓄势',
            options: [
              { text: '借塌口阴影暗盯血徒袖口的赤色符钉', strategy: '观察', risk: 'low' },
              { text: '以少女为筹码要求修士先抛下两面小幡', strategy: '博弈', risk: 'medium' },
              { text: '骤然引爆谷底地火煞气掩护少女逃离', strategy: '对抗', risk: 'high' }
            ]
          }),
          raw: { fake: true }
        };
      }
    }
  });

  const session = await sessionService.getSession('main');
  session.settings.fastTaskProviderId = 'fast-luna';
  session.messages = [
    { id: 'u1', role: 'user', content: '我按住怀里的光屏。' },
    {
      id: 'a1',
      role: 'assistant',
      content: '血徒退到断墙下，袖口露出赤色符钉。修士冷声道：“亮吧。”',
      swipes: ['血徒退到断墙下，袖口露出赤色符钉。修士冷声道：“亮吧。”'],
      activeSwipeIndex: 0,
      recommendedActions: ['收敛心神细细梳理', '暗自调息防备'],
      recommendedActionPresentation: { source: 'grounded-decision-fallback', title: '天机选项', hint: '' }
    }
  ];
  await sessionService.saveSession(session);

  const first = await service.suggestMessageActions({ sessionId: 'main', messageId: 'a1' });
  assert.equal(first.suggested, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].providerId, 'fast-luna');
  assert.equal(calls[0].reasoningMode, 'disabled');
  assert.ok(calls[0].maxTokens <= 1024);
  assert.equal(first.reply.recommendedActionPresentation.source, 'llm-action-suggester');
  assert.equal(first.reply.swipeMetadata[0].recommendedActionPresentation.source, 'llm-action-suggester');
  assert.equal(first.session.usageLedger.at(-1).taskKey, 'suggest');

  const skipped = await service.suggestMessageActions({ sessionId: 'main', messageId: 'a1', force: false });
  assert.equal(skipped.skipped, true);
  assert.equal(calls.length, 1);

  const forced = await service.suggestMessageActions({ sessionId: 'main', messageId: 'a1', force: true });
  assert.equal(forced.suggested, true);
  assert.equal(calls.length, 2);
});
