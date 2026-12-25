import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/app.js';
import {
  applyPromiseQuickAction,
  buildSessionDirectorRadarSnapshot,
  detectTriggeredPromises,
  extractCandidatePromisesFromSession
} from '../server/memory/foreshadowingRadar.js';
import { renderAuthoringLedgerPrompt } from '../server/authoring/authoringLedger.js';
import { assemblePrompt } from '../server/agent/promptAssembler.js';
import {
  compareMatchedResources,
  evaluatePromptGroupMatch,
  evaluateResourceMatch
} from '../public/modules/resourceMatching.js';
import {
  collectCardGreetingsForBuilder,
  isModelAlignedWithRecommendation,
  renderCustomStoryPlaybookBanner
} from '../public/modules/customStoryPlaybookBanner.js';
import { createEnsembleForeshadowingBarController } from '../public/modules/ensembleForeshadowingBar.js';
import {
  extractGreetingMeta,
  extractStoryLoreHighlights,
  renderStoryCoverFolio,
  sanitizeDoubleGuillemets,
  stripBookGuillemets
} from '../public/modules/storyCoverFolio.js';

function createMockElement(tag = 'div') {
  const listeners = new Map();
  const children = [];
  const attrs = new Map();
  const classSet = new Set();
  const el = {
    tagName: String(tag).toUpperCase(),
    className: '',
    textContent: '',
    value: '',
    type: '',
    title: '',
    placeholder: '',
    hidden: false,
    disabled: false,
    selected: false,
    maxLength: 0,
    dataset: {},
    childNodes: children,
    parentNode: null,
    classList: {
      add(...cls) { cls.forEach((c) => classSet.add(c)); el.className = [...classSet].join(' '); },
      remove(...cls) { cls.forEach((c) => classSet.delete(c)); el.className = [...classSet].join(' '); },
      contains(c) { return classSet.has(c) || el.className.split(/\s+/).includes(c); },
      toggle(c, force) {
        const next = force === undefined ? !classSet.has(c) : Boolean(force);
        if (next) classSet.add(c); else classSet.delete(c);
        el.className = [...classSet].join(' ');
        return next;
      }
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    append(...nodes) {
      nodes.forEach((node) => {
        if (!node) return;
        node.parentNode = el;
        children.push(node);
      });
    },
    insertBefore(node, ref) {
      node.parentNode = el;
      const idx = ref ? children.indexOf(ref) : -1;
      if (idx >= 0) children.splice(idx, 0, node);
      else children.push(node);
    },
    replaceChildren(...nodes) {
      children.length = 0;
      el.append(...nodes);
    },
    remove() {
      if (!el.parentNode) return;
      const idx = el.parentNode.childNodes.indexOf(el);
      if (idx >= 0) el.parentNode.childNodes.splice(idx, 1);
      el.parentNode = null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      const ev = { preventDefault() {}, ...event, target: el };
      (listeners.get(event.type) || []).forEach((fn) => fn(ev));
    },
    focus() {},
    querySelectorAll(selector) {
      const out = [];
      const attrMatch = selector.match(/^\[([a-z-]+)(?:="([^"]*)")?\]$/i);
      const classMatch = selector.match(/^\.([a-z0-9_-]+)$/i);
      const visit = (node) => {
        for (const child of node.childNodes || []) {
          const hit = (attrMatch && child.getAttribute(attrMatch[1]) !== null && (attrMatch[2] === undefined || child.getAttribute(attrMatch[1]) === attrMatch[2]))
            || (classMatch && child.className.split(/\s+/).includes(classMatch[1]));
          if (hit) out.push(child);
          visit(child);
        }
      };
      visit(el);
      return out;
    },
    querySelector(selector) {
      return el.querySelectorAll(selector)[0] || null;
    }
  };
  return el;
}

function createMockDocument(rootNodes = {}) {
  const listeners = new Map();
  return {
    createElement: (tag) => createMockElement(tag),
    querySelector: (selector) => rootNodes[selector] || null,
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchKey(key) {
      (listeners.get('keydown') || []).forEach((fn) => fn({ key }));
    }
  };
}

async function requestJson(app, method, url, body = null) {
  const headers = { origin: 'http://127.0.0.1:5178' };
  let payload = null;
  if (body !== null) {
    payload = Buffer.from(JSON.stringify(body));
    headers['content-type'] = 'application/json';
  }
  let status = 0;
  const chunks = [];
  await app({
    method,
    url,
    headers,
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() { if (payload) yield payload; }
  }, {
    writeHead(c) { status = c; },
    end(k) { if (k) chunks.push(Buffer.isBuffer(k) ? k : Buffer.from(k)); }
  });
  const raw = Buffer.concat(chunks).toString('utf8');
  return { status, json: raw ? JSON.parse(raw) : null };
}

test('resourceMatching boosts playbook-bound worldbooks/prompts and recommended presets to the top', () => {
  const character = {
    id: 'char-1',
    kind: 'character',
    title: '青霓',
    playbook: {
      recommendedModel: 'Gemini 3.1 Pro',
      recommendedPresetNames: ['雪夜长歌预设'],
      preferredPromptIds: ['prompt-bound'],
      preferredWorldBookIds: ['wb-bound']
    },
    payload: { name: '青霓', tags: ['仙侠'] }
  };
  const boundWb = { id: 'wb-bound', kind: 'worldbook', title: '青霄剑宗录', payload: { entries: [] } };
  const otherWb = { id: 'wb-other', kind: 'worldbook', title: '现代职场百科', payload: { entries: [] } };
  const boundPrompt = { id: 'prompt-bound', kind: 'prompt', title: '专属叙事预设', payload: { content: 'test' } };
  const recPrompt = { id: 'prompt-rec', kind: 'prompt', title: '雪夜长歌', payload: { content: 'test' } };
  const plainPrompt = { id: 'prompt-plain', kind: 'prompt', title: '普通通用', payload: { content: 'test' } };

  const wbMatch = evaluateResourceMatch(character, boundWb, { kind: 'worldbook' });
  assert.equal(wbMatch.score, 100);
  assert.equal(wbMatch.playbookBound, true);
  assert.equal(wbMatch.label, '配方绑定');

  const boundPromptMatch = evaluateResourceMatch(character, boundPrompt, { kind: 'prompt' });
  const recPromptMatch = evaluateResourceMatch(character, recPrompt, { kind: 'prompt' });
  const plainPromptMatch = evaluateResourceMatch(character, plainPrompt, { kind: 'prompt' });

  assert.equal(boundPromptMatch.playbookBound, true);
  assert.equal(recPromptMatch.playbookRecommended, true);
  assert.ok(recPromptMatch.score >= 96);

  const sorted = [
    { title: plainPrompt.title, match: plainPromptMatch },
    { title: recPrompt.title, match: recPromptMatch },
    { title: boundPrompt.title, match: boundPromptMatch }
  ].sort(compareMatchedResources);
  assert.deepEqual(sorted.map((item) => item.title), ['专属叙事预设', '雪夜长歌', '普通通用']);

  const groupBound = evaluatePromptGroupMatch(character, {
    key: 'grp-1',
    title: '专属预设组',
    resourceIds: ['prompt-bound'],
    resources: [boundPrompt]
  });
  assert.equal(groupBound.playbookBound, true);

  const groupRec = evaluatePromptGroupMatch(character, {
    key: 'grp-2',
    title: '雪夜长歌预设',
    resourceIds: ['prompt-rec'],
    resources: [recPrompt]
  });
  assert.equal(groupRec.playbookRecommended, true);
  assert.ok(groupRec.score >= 96);
  assert.ok(evaluateResourceMatch(character, otherWb, { kind: 'worldbook' }).score < wbMatch.score);
});

test('customStoryPlaybookBanner checks model alignment, applies recommended IDs, and pre-selects alternate greetings', () => {
  assert.equal(isModelAlignedWithRecommendation('Gemini 3.1 Pro', 'gemini-3.1-pro-preview'), true);
  assert.equal(isModelAlignedWithRecommendation('Claude 3.7 Sonnet', 'deepseek-chat'), false);

  const character = {
    id: 'char-1',
    kind: 'character',
    title: '青霓',
    playbook: {
      recommendedModel: 'Gemini 3.1',
      recommendedPresetNames: ['雪夜长歌预设'],
      preferredPromptIds: ['prompt-1'],
      preferredWorldBookIds: ['wb-1']
    },
    payload: {
      name: '青霓',
      firstMessage: '风雪压檐，第一幕在客栈开启。',
      alternateGreetings: [
        '山门大雪纷飞，第二幕在试剑台开启。',
        '灯火通明，第三幕在东市茶楼开启。'
      ]
    }
  };
  assert.equal(collectCardGreetingsForBuilder(character).length, 3);

  const resources = [
    { id: 'prompt-1', kind: 'prompt', title: '雪夜长歌' },
    { id: 'wb-1', kind: 'worldbook', title: '北境剑宗录' }
  ];
  const container = createMockElement('section');
  const doc = createMockDocument();
  let applied = null;
  let pickedGreeting = null;

  const banner = renderCustomStoryPlaybookBanner({
    container,
    character,
    resources,
    draft: { promptResourceIds: [], worldBookResourceIds: [], initialGreetingIndex: 0 },
    activeProviderModel: 'gemini-3.1-pro',
    onApplyPlaybook: (selection) => { applied = selection; },
    onSelectGreetingIndex: (idx) => { pickedGreeting = idx; },
    documentObject: doc
  });

  assert.ok(banner);
  const applyBtn = banner.querySelector('[data-apply-playbook]');
  assert.ok(applyBtn);
  applyBtn.dispatchEvent({ type: 'click' });
  assert.deepEqual(applied, { promptIds: ['prompt-1'], worldBookIds: ['wb-1'] });

  const select = banner.querySelector('[data-playbook-greeting-select]');
  assert.ok(select);
  select.value = '2';
  select.dispatchEvent({ type: 'change' });
  assert.equal(pickedGreeting, 2);
});

test('foreshadowingRadar detects actor/location/keyword hits, mines candidates, and injects into assembled prompt', () => {
  const authoring = {
    promises: [
      { id: 'p-1', title: '沈秋白袖中玉简的真正主人', status: 'open', importance: 'core', note: '北境客栈线索' },
      { id: 'p-2', title: '南方盐商账本缺页', status: 'open', importance: 'minor', note: '尚未涉及' }
    ]
  };
  const memory = {
    worldState: { location: '北境客栈', openThreads: ['三日后内门考核暗藏杀机'] },
    sceneContinuity: { presentActors: ['沈秋白'] }
  };
  const detection = detectTriggeredPromises({
    authoring,
    memory,
    userMessage: '我追问玉简的来历。',
    recentMessages: []
  });
  assert.equal(detection.triggeredPromises.length, 1);
  assert.equal(detection.triggeredPromises[0].id, 'p-1');
  assert.ok(detection.triggeredPromises[0].matchReasons.some((r) => r.includes('沈秋白')));
  assert.ok(detection.triggeredPromises[0].matchReasons.some((r) => r.includes('北境客栈')));

  const ledgerText = renderAuthoringLedgerPrompt(authoring, { triggeredPromises: detection.triggeredPromises });
  assert.match(ledgerText, /本幕触达的重点伏笔/);
  assert.match(ledgerText, /沈秋白袖中玉简的真正主人/);

  const assembled = assemblePrompt({
    promptModules: [],
    characterCard: { name: '青霓', description: '剑修' },
    worldBook: [],
    memory,
    authoring,
    messages: [],
    userMessage: '我追问玉简的来历。'
  });
  assert.equal(assembled.sections.foreshadowingRadar.triggeredPromises.length, 1);
  const fullText = assembled.messages.map((m) => m.content).join('\n');
  assert.match(fullText, /本幕触达的重点伏笔/);

  const candidates = extractCandidatePromisesFromSession({
    authoring,
    memory,
    messages: [
      { role: 'assistant', content: '临走前他压低声音说，这枚玄铁令背后藏着掌门失踪的秘密。' }
    ]
  });
  assert.ok(candidates.length >= 2);
  assert.ok(candidates.some((c) => c.title.includes('内门考核')));
  assert.ok(candidates.some((c) => c.title.includes('掌门失踪')));

  const adopted = applyPromiseQuickAction(authoring, {
    action: 'adopt',
    candidate: candidates[0]
  });
  assert.equal(adopted.ledger.promises.length, 3);
  const advanced = applyPromiseQuickAction(adopted.ledger, { action: 'advance', promiseId: adopted.affectedId });
  assert.equal(advanced.ledger.promises.find((p) => p.id === adopted.affectedId).status, 'advanced');
  const fulfilled = applyPromiseQuickAction(advanced.ledger, { action: 'fulfill', promiseId: adopted.affectedId });
  assert.equal(fulfilled.ledger.promises.find((p) => p.id === adopted.affectedId).status, 'fulfilled');

  const snapshot = buildSessionDirectorRadarSnapshot({
    authoring,
    memory,
    messages: [{ role: 'assistant', speaker: '沈秋白', content: '窗外雪停了。' }],
    config: {
      characterCard: { name: '青霓' },
      groupMembers: [{ id: 'm1', name: '沈秋白', role: '剑宗执事', talkativeness: 0.8, enabled: true }]
    }
  });
  assert.equal(snapshot.ensembleStatus.members.length, 1);
  assert.equal(snapshot.ensembleStatus.members[0].present, true);
});

test('HTTP routes GET authoring/radar and POST authoring/promises/quick-action persist promise lifecycle', async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lingshu-radar-'));
  const app = createApp({ rootDir });
  try {
    const initial = await requestJson(app, 'GET', '/api/sessions/main/authoring/radar');
    assert.equal(initial.status, 200);
    assert.ok(initial.json.radar);
    assert.ok(Array.isArray(initial.json.radar.activePromises));

    const adopted = await requestJson(app, 'POST', '/api/sessions/main/authoring/promises/quick-action', {
      action: 'adopt',
      candidate: { title: '玉佩背面的残缺阵纹', importance: 'core', sourceLabel: '测试埋设' }
    });
    assert.equal(adopted.status, 200);
    const id = adopted.json.affectedId;
    assert.ok(id);
    assert.equal(adopted.json.radar.activePromises.length, 1);

    const advanced = await requestJson(app, 'POST', '/api/sessions/main/authoring/promises/quick-action', {
      action: 'advance',
      promiseId: id
    });
    assert.equal(advanced.status, 200);
    assert.equal(advanced.json.radar.activePromises[0].status, 'advanced');

    const fulfilled = await requestJson(app, 'POST', '/api/sessions/main/authoring/promises/quick-action', {
      action: 'fulfill',
      promiseId: id
    });
    assert.equal(fulfilled.status, 200);
    assert.equal(fulfilled.json.radar.activePromises.length, 0);

    const invalid = await requestJson(app, 'POST', '/api/sessions/main/authoring/promises/quick-action', {
      action: 'unknown'
    });
    assert.equal(invalid.status, 400);
  } finally {
    app.close();
    await fs.rm(rootDir, { recursive: true, force: true });
  }
});

test('ensembleForeshadowingBar renders speaker pills, toggles targetSpeaker, and opens popover', async () => {
  const composer = createMockElement('div');
  const rail = createMockElement('div');
  composer.append(rail);
  const doc = createMockDocument({ '.composer': composer });
  const state = {
    targetSpeaker: '',
    session: {
      id: 'main',
      messages: [{ role: 'assistant', content: '雪落满阶。' }],
      authoring: { promises: [{ id: 'p-1', title: '寒玉盒之谜', status: 'open', importance: 'core' }] },
      memory: { sceneContinuity: { presentActors: ['沈秋白'] } }
    },
    config: {
      characterCard: { name: '青霓' },
      groupMembers: [{ id: 'm1', name: '沈秋白', role: '执事', enabled: true, talkativeness: 0.7 }],
      settings: { groupSpeakerStrategy: 'natural' }
    }
  };
  let targetNotified = '';
  const controller = createEnsembleForeshadowingBarController({
    state,
    els: { chatInput: createMockElement('textarea'), sessionStatus: createMockElement('span') },
    apiRequest: async () => ({
      radar: {
        activePromises: [{ id: 'p-1', title: '寒玉盒之谜', status: 'open', importance: 'core' }],
        triggeredPromises: [{ id: 'p-1', title: '寒玉盒之谜', status: 'open', importance: 'core', score: 65, matchReasons: ['在场人物关联：沈秋白'] }],
        candidatePromises: [],
        ensembleStatus: {
          mainCharacter: '青霓',
          strategy: 'natural',
          members: [{ id: 'm1', name: '沈秋白', role: '执事', present: true }]
        }
      }
    }),
    onTargetSpeakerChanged: (name) => { targetNotified = name; },
    documentObject: doc
  });

  controller.bind();
  await controller.refreshRadar({ force: true });

  const speakerBtn = composer.querySelector('[data-director-speaker="沈秋白"]');
  assert.ok(speakerBtn);
  speakerBtn.dispatchEvent({ type: 'click' });
  assert.equal(state.targetSpeaker, '沈秋白');
  assert.equal(targetNotified, '沈秋白');

  const toggleBtn = composer.querySelector('[data-foreshadowing-toggle]');
  assert.ok(toggleBtn);
  assert.match(toggleBtn.textContent, /伏笔触达/);
  toggleBtn.dispatchEvent({ type: 'click' });
  assert.ok(composer.querySelector('[data-foreshadowing-popover]'));

  doc.dispatchKey('Escape');
  assert.equal(composer.querySelector('[data-foreshadowing-popover]'), null);
});

test('storyCoverFolio extracts greeting metadata, filters lore entries, sanitizes guillemets, and renders interactive branch preview', () => {
  assert.equal(stripBookGuillemets('《大乾风华录》'), '大乾风华录');
  assert.equal(sanitizeDoubleGuillemets('原创世界《《大乾风华录》[重卡组装实测]》，由本地素材组装生成。'), '原创世界《大乾风华录》[重卡组装实测]，由本地素材组装生成。');

  const g1 = extractGreetingMeta('[重塑仙缘] 灵舟穿过劫灰，停在葬仙坡外围。', 0);
  assert.equal(g1.badgeLabel, '首幕');
  assert.equal(g1.sceneTag, '重塑仙缘');
  assert.equal(g1.fullLabel, '首幕 · 重塑仙缘');

  const g2 = extractGreetingMeta('嘉宁十六年 京城内廷值房\n案前站着小承奉李四。', 1);
  assert.equal(g2.badgeLabel, '卷2');
  assert.ok(g2.sceneTag.includes('嘉宁十六年'));

  const highlights = extractStoryLoreHighlights({
    state: {
      config: {
        worldBook: [
          { title: '状态栏输出规则', content: '必须输出 MVU JSON 格式状态栏和数值变量，禁止遗漏。', enabled: true },
          { title: '乾朝世界背景', content: '东周三百年后天下大乱，最终由裴家建立乾朝，实行世袭与科举并行之制。', enabled: true, constant: true },
          { title: '京城内廷格局', content: '皇帝坐镇紫宸殿，司礼监与内阁互相牵制，暗流汹涌。', enabled: true }
        ]
      }
    },
    tpl: {},
    maxItems: 3
  });
  assert.equal(highlights.length, 2);
  assert.equal(highlights[0].title, '乾朝世界背景');

  const container = createMockElement('div');
  const workflowNode = createMockElement('div');
  const actionsNode = createMockElement('div');
  const doc = createMockDocument();
  const state = {
    config: {
      characterCard: {
        name: '大乾风华录',
        portrait: { url: '/api/character-images/demo.png' },
        tags: ['架空历史', '权谋'],
        firstMessage: '[朝堂初入] 晨钟响彻紫宸殿，文武百官列班而立。',
        alternateGreetings: ['[微服私访] 夜市灯笼高挂，西市茶楼传出琴声。']
      },
      worldBook: [
        { title: '乾朝世界背景', content: '东周三百年后天下大乱，最终由裴家建立乾朝，实行世袭与科举并行之制。', enabled: true, constant: true }
      ]
    },
    preferredOpeningGreetingIndex: 0
  };
  const folio = renderStoryCoverFolio({
    container,
    state,
    genre: 'mingmo',
    tpl: {
      title: '《大乾风华录》',
      subtitle: '独立角色剧本',
      genreLabel: '角色卡原生剧本',
      tagline: '原创世界《《大乾风华录》》，由本地素材组装生成。'
    },
    workflowNode,
    actionsNode,
    documentObject: doc
  });
  assert.ok(folio);
  assert.ok(container.querySelector('.epic-cover-backdrop'));
  assert.ok(container.querySelector('.epic-cover-poster-frame'));
  assert.ok(container.querySelector('.epic-cover-lore-card'));
  const pill2 = container.querySelector('[data-cover-greeting-index="1"]');
  assert.ok(pill2);
  pill2.dispatchEvent({ type: 'click' });
  assert.equal(state.preferredOpeningGreetingIndex, 1);
  assert.match(container.querySelector('.epic-cover-greeting-excerpt').textContent, /夜市灯笼高挂/);
});

test('customStoryPlaybookBanner exposes copy-missing-presets checklist button', () => {
  const container = createMockElement('section');
  const doc = createMockDocument();
  let copiedText = '';
  const banner = renderCustomStoryPlaybookBanner({
    container,
    character: {
      id: 'c1',
      kind: 'character',
      title: '测试角色',
      playbook: {
        recommendedPresetNames: ['梦鲸思客预设', '纯白破限预设'],
        discordUrl: 'https://discord.com/channels/1/2/3'
      },
      payload: { name: '测试角色' }
    },
    resources: [],
    onCopyMissingPresets: (text) => { copiedText = text; },
    documentObject: doc
  });
  const copyBtn = banner.querySelector('[data-copy-missing-presets]');
  assert.ok(copyBtn);
  copyBtn.dispatchEvent({ type: 'click' });
  assert.match(copiedText, /梦鲸思客预设/);
  assert.match(copiedText, /纯白破限预设/);
  assert.match(copiedText, /discord\.com/);
});
