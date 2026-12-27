import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { JsonStore } from '../server/lib/jsonStore.js';
import { ConfigService } from '../server/config/configService.js';
import { SessionService } from '../server/services/sessionService.js';
import { AgentService } from '../server/services/agentService.js';
import { SQLiteStateTimeMachine } from '../server/storage/sqliteStateTimeMachine.js';
import {
  auditDraftContinuity,
  buildDeterministicStageGuardrails,
  resolveNarrativePipelineMode
} from '../server/agent/multiAgentNarrativePipeline.js';
import { createTurnDeltaStripNode } from '../public/modules/turnDeltaStripView.js';
import { createEnsembleForeshadowingBarController } from '../public/modules/ensembleForeshadowingBar.js';
import { renderStreamingAgentPulse } from '../public/modules/agentPulseView.js';

function makeTempRoot(prefix = 'lingshu-p2-') {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

function createFakeDom() {
  const makeNode = (tag, cls = '') => {
    const classSet = new Set(String(cls || '').split(/\s+/).filter(Boolean));
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      tagName: String(tag || 'div').toUpperCase(),
      get className() { return [...classSet].join(' '); },
      set className(val) {
        classSet.clear();
        String(val || '').split(/\s+/).filter(Boolean).forEach((c) => classSet.add(c));
      },
      textContent: '',
      title: '',
      hidden: false,
      type: '',
      children: [],
      parentNode: null,
      classList: {
        add: (...names) => names.forEach((n) => classSet.add(n)),
        remove: (...names) => names.forEach((n) => classSet.delete(n)),
        contains: (n) => classSet.has(n),
        toggle: (n, force) => {
          const on = force === undefined ? !classSet.has(n) : Boolean(force);
          if (on) classSet.add(n); else classSet.delete(n);
          return on;
        }
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k),
      append: (...items) => {
        items.forEach((item) => {
          if (!item) return;
          if (item.parentNode) item.parentNode.children = item.parentNode.children.filter((c) => c !== item);
          item.parentNode = node;
          node.children.push(item);
        });
      },
      insertBefore: (item, ref) => {
        if (!item) return;
        if (item.parentNode) item.parentNode.children = item.parentNode.children.filter((c) => c !== item);
        const idx = node.children.indexOf(ref);
        item.parentNode = node;
        if (idx >= 0) node.children.splice(idx, 0, item); else node.children.push(item);
      },
      replaceChildren: (...items) => {
        node.children = [];
        node.append(...items);
      },
      addEventListener: (event, fn) => {
        if (!listeners.has(event)) listeners.set(event, []);
        listeners.get(event).push(fn);
      },
      click: () => {
        (listeners.get('click') || []).forEach((fn) => fn({ target: node, stopPropagation() {} }));
      },
      querySelector: (selector) => {
        const match = (el) => {
          if (selector.startsWith('.')) return el.classList.contains(selector.slice(1));
          const attrMatch = selector.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
          if (attrMatch) {
            const val = el.getAttribute?.(attrMatch[1]);
            return val !== undefined && (attrMatch[2] === undefined || val === attrMatch[2]);
          }
          return false;
        };
        for (const child of node.children) {
          if (match(child)) return child;
          const found = child.querySelector?.(selector);
          if (found) return found;
        }
        return null;
      }
    };
    return node;
  };
  const body = makeNode('body');
  const composer = makeNode('div', 'composer');
  const rail = makeNode('div', 'composer-command-rail');
  const stageActions = makeNode('div', 'stage-actions');
  rail.append(stageActions);
  composer.append(rail);
  body.append(composer);
  return {
    body,
    composer,
    createElement: (tag) => makeNode(tag),
    querySelector: (sel) => (sel === '.composer' ? composer : body.querySelector(sel)),
    addEventListener() {}
  };
}

test('Stage 1 deterministic guardrails detect departed actors, secret boundaries, and restricted items with zero LLM calls', () => {
  assert.equal(resolveNarrativePipelineMode({}), 'standard');
  assert.equal(resolveNarrativePipelineMode({ coDirectorPreflight: true }), 'dual');
  assert.equal(resolveNarrativePipelineMode({ narrativePipelineMode: 'self-heal' }), 'self-heal');
  assert.equal(resolveNarrativePipelineMode({ narrativePipelineMode: 'standard', coDirectorPreflight: true }), 'standard');

  const session = {
    settings: { roleplayMode: 'dm' },
    memory: {
      worldState: {
        currentLocation: '青石镇客栈',
        protagonist: { name: '陈舟' },
        characters: [
          { name: '沈秋白', location: '北境关外', status: 'absent' },
          { name: '林晚', location: '青石镇客栈', status: 'calm' }
        ],
        characterKnowledge: {
          林晚: { secretBoundaries: ['密诏藏于牌匾后'] }
        },
        resourceLedger: [
          { item: '玄铁令', holder: '沈秋白', restrictions: '未经掌门允许不得出示' }
        ]
      },
      sceneContinuity: {
        presentActors: ['林晚'],
        actors: [{ actor: '赵横', status: 'departed' }]
      }
    }
  };
  const result = buildDeterministicStageGuardrails({
    session,
    activeConfig: { persona: { name: '陈舟' } },
    userMessage: '我打听玄铁令的下落。',
    resolvedSpeaker: '林晚'
  });

  assert.ok(result.departedActors.includes('沈秋白'));
  assert.ok(result.departedActors.includes('赵横'));
  assert.ok(!result.departedActors.includes('林晚'));
  assert.match(result.formattedBrief, /沈秋白/);
  assert.match(result.formattedBrief, /密诏藏于牌匾后/);
  assert.match(result.formattedBrief, /玄铁令/);
  assert.match(result.formattedBrief, /主角主权边界/);
  assert.ok(result.guardrailCount >= 4);
});

test('auditDraftContinuity catches departed-actor ghost speech, secret leaks, and player-speech hijacking', () => {
  const memory = {
    worldState: {
      characterKnowledge: {
        林晚: { secretBoundaries: ['暗道入口在枯井'] }
      }
    }
  };

  const dirty = auditDraftContinuity({
    rawContent: '夜色正浓。沈秋白冷笑道：“你逃不掉了！” 陈舟沉声道：“我早就料到你会追来！” 林晚低声提起暗道入口在枯井。',
    memory,
    userMessage: '我静静喝茶。',
    playerName: '陈舟',
    departedActors: ['沈秋白'],
    checkAgency: true
  });
  assert.equal(dirty.passed, false);
  assert.ok(dirty.violations.some((v) => v.kind === 'secret-boundary'));
  assert.ok(dirty.violations.some((v) => v.kind === 'departed-actor-speech'));
  assert.ok(dirty.violations.some((v) => v.kind === 'player-agency-hijack'));

  // 若正文明确交代角色赶到现场，则不算离场幽灵穿帮
  const arriving = auditDraftContinuity({
    rawContent: '门帘一掀，沈秋白冒雨赶到客栈，沉声道：“我来迟了。”',
    memory: {},
    userMessage: '我继续等消息。',
    playerName: '陈舟',
    departedActors: ['沈秋白'],
    checkAgency: true
  });
  assert.equal(arriving.passed, true);
});

test('dual-brain pipeline routes preflight & settlement to fast provider, self-heals writer draft, and saves WAL checkpoint', async () => {
  const rootDir = await makeTempRoot('lingshu-dual-brain-');
  const tm = new SQLiteStateTimeMachine({ filePath: path.join(rootDir, 'data', 'state-timemachine.sqlite') });
  const calls = [];
  let writerCallCount = 0;

  try {
    const store = new JsonStore(path.join(rootDir, 'data'));
    const configService = new ConfigService(store);
    await store.write('config/providers.local.json', {
      activeProviderId: 'main-brain',
      providers: [
        { id: 'main-brain', name: '主脑', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:9999/v1', model: 'writer-pro' },
        { id: 'fast-brain', name: '快脑', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:9999/v1', model: 'helper-mini' }
      ]
    });

    const providerClient = {
      async complete({ provider, messages }) {
        const joined = messages.map((m) => String(m.content || '')).join('\n');
        calls.push({ providerId: provider.id, joined });

        // Stage 1: 快脑场记预审
        if (joined.includes('幕前副导演')) {
          return {
            content: '动机：林晚谨慎试探你的底牌\n节拍：茶馆风声渐紧\n禁忌：严禁让离场的沈秋白开口',
            usage: { promptTokens: 20, completionTokens: 25, totalTokens: 45 }
          };
        }
        // Stage 3: 快脑后台状态与伏笔结算
        if (joined.includes('后台状态结算员')) {
          return {
            content: '```json\n{"mvuOperations":[{"op":"set","path":"silver","value":320}],"promiseUpdates":[{"id":"p-jade","status":"fulfilled"}]}\n```',
            usage: { promptTokens: 30, completionTokens: 30, totalTokens: 60 }
          };
        }
        // Stage 2b: 自愈校对总编
        if (joined.includes('终审校对总编')) {
          return {
            content: '林晚轻抿一口凉茶，将半枚玉符推到桌案中央，低声道：“银子已付清一百八十两，当年玉符之约今日算正式了结。”',
            usage: { promptTokens: 40, completionTokens: 35, totalTokens: 75 }
          };
        }
        // Stage 2a: 主脑纯文学初稿（故意塞入离场角色幽灵说话，验证自动自愈）
        writerCallCount += 1;
        return {
          content: '窗外雨声细密。沈秋白冷笑道：“把玉符交出来！”林晚把茶盏按住。',
          usage: { promptTokens: 60, completionTokens: 30, totalTokens: 90 }
        };
      }
    };

    const sessionService = new SessionService(store, { stateTimeMachine: tm });
    const agentService = new AgentService({
      configService,
      sessionService,
      providerClient,
      stateTimeMachine: tm
    });

    const session = await sessionService.createSessionWithConfig({
      id: 'dual-demo',
      title: '双脑管线测试',
      config: {
        characterCard: { name: '林晚', description: '茶楼东家' },
        persona: { name: '陈舟' }
      }
    });
    session.settings = {
      ...session.settings,
      narrativePipelineMode: 'dual',
      fastTaskProviderId: 'fast-brain',
      roleplayMode: 'dm'
    };
    session.memory.worldState = {
      currentLocation: '青石镇茶楼',
      characters: [{ name: '沈秋白', location: '北境关外', status: 'absent' }]
    };
    session.memory.lightFrontendState = {
      enabled: true,
      revision: 0,
      values: { chat: { silver: 500 }, global: {} }
    };
    session.authoring = {
      promises: [{ id: 'p-jade', title: '半枚玉符之约', status: 'open' }],
      decisions: []
    };
    await sessionService.saveSession(session);
    tm.recordCheckpoint({ session, messageId: '__baseline__', swipeIndex: 0, triggerKind: 'session-init' });

    const outcome = await agentService.sendMessage({
      sessionId: 'dual-demo',
      content: '我将一百八十两银票放在桌上，示意林晚查验玉符。'
    });

    // 验证快慢双脑路由分离
    const preflightCall = calls.find((c) => c.joined.includes('幕前副导演'));
    const settlementCall = calls.find((c) => c.joined.includes('后台状态结算员'));
    assert.equal(preflightCall?.providerId, 'fast-brain');
    assert.equal(settlementCall?.providerId, 'fast-brain');
    assert.equal(writerCallCount, 1);

    // 验证主笔处于纯文学减负模式（无繁重 mvuPatchPrompt），且收到了场记红线与分镜
    const writerCall = calls.find((c) => c.providerId === 'main-brain' && !c.joined.includes('终审校对总编'));
    assert.ok(writerCall);
    assert.match(writerCall.joined, /场记连续性预审与幕前分镜/);
    assert.doesNotMatch(writerCall.joined, /# 轻前端 MVU 状态协议/);

    // 验证硬穿帮已被自动自愈，离场沈秋白的幽灵发言被清除
    assert.doesNotMatch(outcome.reply.content, /沈秋白/);
    assert.equal(outcome.reply.pipelineReport.mode, 'dual');
    assert.equal(outcome.reply.pipelineReport.pureProseWriter, true);
    assert.equal(outcome.reply.pipelineReport.selfHealed, true);
    assert.equal(outcome.reply.pipelineReport.settledMvuCount, 1);
    assert.equal(outcome.reply.pipelineReport.settledPromiseCount, 1);

    // 验证快脑结算后的 MVU 变量与伏笔账本已经写入会话及基石一 SQLite WAL 检查点
    assert.equal(outcome.session.memory.lightFrontendState.values.chat.silver, 320);
    assert.equal(outcome.session.authoring.promises[0].status, 'fulfilled');

    const { checkpoints } = await agentService.listStateCheckpoints({ sessionId: 'dual-demo' });
    const latestCp = checkpoints.find((c) => c.messageId === outcome.reply.id);
    assert.ok(latestCp, 'dual-brain turn must persist WAL checkpoint');
    const fullCp = tm.getCheckpoint('dual-demo', latestCp.checkpointId);
    assert.equal(fullCp.state.memory.lightFrontendState.values.chat.silver, 320);
    assert.equal(fullCp.state.authoring.promises[0].status, 'fulfilled');

    // 验证时光机 diff 能精确识别 lightFrontendState.values.chat.silver 变化
    const baselineCp = checkpoints.find((c) => c.messageId === '__baseline__');
    if (baselineCp) {
      const { diff } = await agentService.diffStateCheckpoint({ sessionId: 'dual-demo', checkpointId: baselineCp.checkpointId });
      assert.ok(diff.mvuDiffs.some((d) => d.key === 'chat.silver' && d.currentValue === '320' && d.targetValue === '500'));
    }
  } finally {
    tm.close();
    await rm(rootDir, { recursive: true, force: true });
  }
});

test('UI components display 3-mode pipeline pill, agent pulse badges, and turn-delta self-heal/settlement chips', async () => {
  const doc = createFakeDom();
  const savedModes = [];
  const state = {
    session: {
      id: 'ui-1',
      messages: [{ id: 'a1', role: 'assistant', content: '测试' }],
      settings: { narrativePipelineMode: 'standard', coDirectorPreflight: false },
      authoring: {}
    },
    config: { characterCard: { name: '林晚' }, groupMembers: [] }
  };
  const bar = createEnsembleForeshadowingBarController({
    state,
    els: { sessionStatus: {} },
    documentObject: doc,
    apiRequest: async (url, opts) => {
      if (url === '/api/session/settings') savedModes.push(opts.body.settings.narrativePipelineMode);
      return {};
    }
  });
  bar.bind();
  const btn = doc.querySelector('[data-co-director-toggle]');
  assert.equal(btn.textContent, '🎬 副导演');
  btn.click();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(state.session.settings.narrativePipelineMode, 'self-heal');
  assert.equal(doc.querySelector('[data-co-director-toggle]').textContent, '🛡️ 穿帮自愈');
  doc.querySelector('[data-co-director-toggle]').click();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(state.session.settings.narrativePipelineMode, 'dual');
  assert.equal(doc.querySelector('[data-co-director-toggle]').textContent, '🧠 快慢双脑');
  assert.deepEqual(savedModes, ['self-heal', 'dual']);

  // 流式思维脉搏条显示双脑与纯文学主笔徽标
  const preview = { node: doc.createElement('article'), contentNode: doc.createElement('div') };
  preview.node.append(preview.contentNode);
  const pulse = renderStreamingAgentPulse(preview, {
    pipelineMode: 'dual',
    pureProseWriter: true,
    stageGuardrailCount: 3,
    phaseLabel: '锋芒逼近',
    tensionScore: 72
  }, doc);
  assert.ok(pulse.children.some((n) => n.textContent === '🧠 双脑 · 纯文学主笔'));
  assert.ok(pulse.children.some((n) => n.textContent === '场记红线 ×3'));

  // 本轮变化条显示自愈与伏笔推进徽标
  const delta = createTurnDeltaStripNode({
    pipelineReport: {
      selfHealed: true,
      resolvedViolations: [{ summary: '已移除离场角色幽灵台词' }],
      settledPromiseCount: 2
    }
  }, doc);
  assert.ok(delta);
  assert.ok(delta.children.some((n) => n.textContent === '🛡️ 穿帮已自愈'));
  assert.ok(delta.children.some((n) => n.textContent === '🔮 伏笔推进 ×2'));
});

test('PUT /api/session/settings persists narrativePipelineMode and coDirectorPreflight end-to-end', async () => {
  const rootDir = await makeTempRoot('lingshu-pipeline-http-');
  const app = createApp({ rootDir });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const res = await fetch(`${baseUrl}/api/session/settings`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        origin: baseUrl,
        host: `127.0.0.1:${port}`
      },
      body: JSON.stringify({
        sessionId: 'main',
        settings: { narrativePipelineMode: 'dual', coDirectorPreflight: true }
      })
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.session.settings.narrativePipelineMode, 'dual');
    assert.equal(data.session.settings.coDirectorPreflight, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    app.close();
    await rm(rootDir, { recursive: true, force: true });
  }
});
