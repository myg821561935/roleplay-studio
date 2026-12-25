import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  buildCognitiveTurnPlan,
  buildSubtextAndMindFrame,
  detectProseEchoAndCliches,
  estimateDramaticTension
} from '../server/agent/cognitiveTurnPlanner.js';
import { assemblePrompt } from '../server/agent/promptAssembler.js';
import { readSseResponse } from '../public/modules/streamingTransport.js';
import { markAgentPulseStreaming, renderStreamingAgentPulse } from '../public/modules/agentPulseView.js';
import { createTurnDeltaStripNode } from '../public/modules/turnDeltaStripView.js';
import { createMessagePresentationController } from '../public/modules/messagePresentation.js';
import { renderTimelineTopologyCanvas } from '../public/modules/storyTopologyCanvas.js';
import {
  INSPECTOR_GROUPS,
  createInspectorController,
  getInspectorGroupForTab
} from '../public/modules/inspector.js';

function createFakeDom() {
  const makeNode = (tagName) => {
    const node = {
      tagName: String(tagName || '').toUpperCase(),
      className: '',
      children: [],
      dataset: {},
      style: {},
      title: '',
      textContent: '',
      innerHTML: '',
      open: false,
      attributes: new Map(),
      listeners: new Map(),
      classList: {
        values: new Set(),
        add(...names) { names.forEach((n) => this.values.add(n)); },
        toggle(name, force) { if (force) this.values.add(name); else this.values.delete(name); },
        contains(name) { return this.values.has(name); }
      },
      append(...nodes) { this.children.push(...nodes); },
      appendChild(child) { this.children.push(child); return child; },
      insertBefore(child, ref) {
        const idx = this.children.indexOf(ref);
        if (idx >= 0) this.children.splice(idx, 0, child);
        else this.children.push(child);
      },
      replaceChildren(...nodes) { this.children = [...nodes]; },
      setAttribute(name, value) { this.attributes.set(name, value); },
      getAttribute(name) { return this.attributes.get(name); },
      addEventListener(type, fn) { this.listeners.set(type, fn); },
      querySelector(selector) {
        const cls = selector.startsWith('.') ? selector.slice(1) : '';
        return findFirst(this, (el) => cls && (el.className.split(/\s+/).includes(cls) || el.classList.contains(cls)));
      }
    };
    return node;
  };
  return {
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag)
  };
}

function findFirst(root, pred) {
  for (const child of root.children || []) {
    if (pred(child)) return child;
    const nested = findFirst(child, pred);
    if (nested) return nested;
  }
  return null;
}

function findAll(root, pred) {
  const list = [];
  for (const child of root.children || []) {
    if (pred(child)) list.push(child);
    list.push(...findAll(child, pred));
  }
  return list;
}

test('cognitiveTurnPlanner detects cliches, opening echoes, user echoes, dramatic tension, and Theory-of-Mind cues', () => {
  const tension = estimateDramaticTension({
    messages: [
      { role: 'assistant', content: '寒剑逼近咽喉，追兵封死退路，局势危机四伏。' }
    ],
    userMessage: '我侧身躲开暗箭并质问对方底细。'
  });
  assert.ok(['rising', 'climax'].includes(tension.phaseId));
  assert.ok(tension.score >= 55);

  const echoes = detectProseEchoAndCliches({
    messages: [
      { role: 'user', content: '我推开竹门走进院落打探昨晚的消息。' },
      { role: 'assistant', content: '你推开竹门走进院落打探昨晚的消息，他眼神微凛，嘴角勾起冷笑。你打算怎么做？' },
      { role: 'assistant', content: '你推开竹门走进院落，他再次眼神微凛，嘴角勾起几分弧度。' }
    ]
  });
  assert.ok(echoes.detectedCliches.includes('眼神微凛'));
  assert.ok(echoes.detectedCliches.includes('嘴角勾起'));
  assert.ok(echoes.echoedOpeners.length >= 1);
  assert.equal(echoes.userEchoDetected, true);
  assert.equal(echoes.formulaicEndingDetected, true);
  assert.ok(echoes.rules.length >= 3);

  const subtext = buildSubtextAndMindFrame({
    sceneContinuity: { presentActors: ['绯月'] },
    memory: {
      knowledgeGraph: {
        edges: [{ source: '绯月', target: '主角', relation: '表面合作、暗藏戒心' }]
      }
    }
  });
  assert.deepEqual(subtext.presentActors, ['绯月']);
  assert.match(subtext.cues[0], /表面合作、暗藏戒心/);

  const enhancedPlan = buildCognitiveTurnPlan({
    messages: [{ role: 'assistant', content: '她眼神微凛。' }, { role: 'assistant', content: '她又眼神微凛。' }],
    userMessage: '追问她的来历',
    memory: { episodicMemory: { commitments: [{ status: 'active' }] } },
    sceneContinuity: { presentActors: ['绯月'] },
    faithful: false
  });
  assert.match(enhancedPlan.directiveText, /灵枢认知导演/);
  assert.ok(enhancedPlan.trace.antiEchoRulesCount >= 1);

  const cleanFaithfulPlan = buildCognitiveTurnPlan({
    messages: [{ role: 'assistant', content: '夜雨落在青瓦上。' }],
    userMessage: '推门进去。',
    faithful: true
  });
  assert.equal(cleanFaithfulPlan.directiveText, '');
});

test('assemblePrompt attaches cognitivePlan trace and injects cognitive-turn-director in enhanced mode', () => {
  const assembled = assemblePrompt({
    promptModules: [],
    characterCard: { name: '沈清秋', description: '竹舍谋士', scenario: '夜雨茶叙' },
    worldBook: [],
    memory: {
      memoryCards: [],
      knowledgeGraph: { edges: [{ source: '沈清秋', target: '主角', relation: '试探结盟' }] }
    },
    messages: [
      { role: 'user', content: '我递上一封密信试探她的立场。' },
      { role: 'assistant', content: '她接过密信，眼神微凛，空气仿佛凝固。' },
      { role: 'assistant', content: '烛火晃动，她眼神微凛，却未拆信。' }
    ],
    userMessage: '继续追问密信背后的宗门交易。',
    options: { promptExecutionMode: 'enhanced', maxPromptTokens: 16000 }
  });

  assert.ok(assembled.sections.cognitivePlan);
  assert.ok(assembled.sections.cognitivePlan.phaseLabel);
  assert.ok(assembled.sections.cognitivePlan.antiEchoRulesCount >= 1);
  assert.ok(assembled.messages.some((m) => m.content.includes('灵枢认知导演')));
});

test('SSE trace event renders live Agent Cognitive Pulse banner and historical turnDelta chip', async () => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('event: trace\ndata: {"phaseId":"intrigue","phaseLabel":"暗流试探","tensionScore":52,"triggeredLoreCount":4,"dietSavedTokens":620,"recalledMemoryCount":2,"antiEchoRulesCount":1,"presentActors":["绯月"]}\n\n'));
      controller.enqueue(encoder.encode('event: done\ndata: {"ok":true}\n\n'));
      controller.close();
    }
  });
  const traces = [];
  await readSseResponse(new Response(stream, { status: 200 }), {
    onTrace: (trace) => traces.push(trace)
  });
  assert.equal(traces.length, 1);
  assert.equal(traces[0].phaseLabel, '暗流试探');

  const doc = createFakeDom();
  const node = doc.createElement('article');
  const contentNode = doc.createElement('div');
  node.append(contentNode);
  const preview = { node, contentNode };

  const pulse = renderStreamingAgentPulse(preview, traces[0], doc);
  assert.ok(pulse);
  assert.match(findAll(pulse, (n) => n.className === 'agent-pulse-pill').map((n) => n.textContent).join(' '), /暗流试探 52%.*世界法则 ×4.*省流 -620 tok.*记忆召回 ×2.*反套话护盾/);
  markAgentPulseStreaming(preview);
  assert.ok(pulse.classList.contains('is-streaming-tokens'));

  const delta = createTurnDeltaStripNode({ agentTrace: traces[0] }, doc);
  assert.ok(delta);
  const cognitiveChip = findFirst(delta, (n) => n.className.includes('tone-cognitive'));
  assert.equal(cognitiveChip.textContent, '✦ 暗流试探');
});

test('message tools collapse secondary controls inside .message-tools-more while preserving button order', () => {
  const doc = createFakeDom();
  const controller = createMessagePresentationController({
    documentObject: doc,
    formatTime: () => '23:50'
  });
  const article = controller.createMessageNode({
    id: 'msg-1',
    role: 'assistant',
    content: '风雪吹过廊檐。'
  });
  const tools = findFirst(article, (n) => n.className === 'message-tools');
  const more = findFirst(tools, (n) => n.className === 'message-tools-more');
  assert.ok(more, 'secondary buttons should live inside .message-tools-more');
  const directButtons = tools.children.filter((n) => String(n.className).includes('tool-button')).map((n) => n.textContent);
  const allButtons = findAll(tools, (n) => String(n.className).includes('tool-button')).map((n) => n.textContent);
  assert.deepEqual(directButtons, ['编辑', '重生成', '微调重掷']);
  assert.deepEqual(allButtons, ['编辑', '重生成', '微调重掷', '局部改写', '⏪ 时光机', '排除', '加书签', '分支']);
});

test('theme stylesheets avoid legacy pitch-dark hardcoded surfaces on light themes', async () => {
  const [resourcesCss, dialogsCss, inspectorCss, messagesCss] = await Promise.all([
    readFile('public/styles/workbench-resources.css', 'utf8'),
    readFile('public/styles/workbench-dialogs.css', 'utf8'),
    readFile('public/styles/workbench-inspector.css', 'utf8'),
    readFile('public/styles/workbench-messages.css', 'utf8')
  ]);
  assert.doesNotMatch(resourcesCss, /background:\s*#171a1d/);
  assert.doesNotMatch(resourcesCss, /background:\s*#1a1f2c/);
  assert.doesNotMatch(resourcesCss, /background:\s*rgba\(7,\s*12,\s*15,\s*0\.5\)/);
  assert.doesNotMatch(dialogsCss, /background:\s*rgba\(16,\s*22,\s*25,\s*0\.94\)/);
  assert.doesNotMatch(dialogsCss, /background:\s*rgba\(9,\s*14,\s*17,\s*0\.96\)/);
  assert.doesNotMatch(inspectorCss, /background:\s*#(121719|15191b|0f1416|17191b|1e2224)/);
  assert.doesNotMatch(inspectorCss, /background:\s*rgba\(15,\s*22,\s*28,\s*0\.35\)/);
  assert.doesNotMatch(messagesCss, /background:\s*rgba\(8,\s*11,\s*13,\s*0\.(42|56)\)/);
});

test('timeline topology SVG emits explicit natural dimensions and clean header', () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  const svg = renderTimelineTopologyCanvas({
    container,
    branches: [{ id: 'root', label: '主线', messageCount: 6, isActive: true }],
    activeBranchId: 'root',
    documentObject: doc
  });
  assert.ok(svg);
  assert.ok(Number(svg.getAttribute('width')) >= 340);
  assert.ok(Number(svg.getAttribute('height')) >= 82);
  const header = findFirst(container, (n) => n.className === 'timeline-topology-header');
  assert.ok(header);
  assert.equal(header.children[0].textContent, '剧情分支拓扑');
});

test('Plan A inspector IA isolates settings tabs from debug tabs without cross-mode leaks', () => {
  assert.equal(INSPECTOR_GROUPS.core.mode, 'settings');
  assert.equal(INSPECTOR_GROUPS.advanced.mode, 'settings');
  assert.equal(INSPECTOR_GROUPS.debug.mode, 'debug');
  assert.equal(getInspectorGroupForTab('engine'), 'advanced');
  assert.equal(getInspectorGroupForTab('status'), 'debug');
  assert.equal(getInspectorGroupForTab('timeline'), 'debug');

  const tabButtons = [
    ...INSPECTOR_GROUPS.core.tabs,
    ...INSPECTOR_GROUPS.advanced.tabs,
    ...INSPECTOR_GROUPS.debug.tabs
  ].map((tab) => ({
    dataset: { tab },
    hidden: false,
    classList: { toggle() {}, contains() { return false; } },
    setAttribute() {}
  }));
  const panel = {
    dataset: { inspectorGroup: 'core' },
    classList: { toggle() {} },
    querySelectorAll(selector) {
      if (selector === '.tab-button[data-tab]') return tabButtons;
      return [];
    },
    querySelector() { return null; }
  };
  const controller = createInspectorController({ panel });

  controller.activateGroup('core', { activateDefault: false });
  assert.equal(tabButtons.find((b) => b.dataset.tab === 'worldbook').hidden, false);
  assert.equal(tabButtons.find((b) => b.dataset.tab === 'engine').hidden, false);
  assert.equal(tabButtons.find((b) => b.dataset.tab === 'usage').hidden, true);
  assert.equal(tabButtons.find((b) => b.dataset.tab === 'timeline').hidden, true);

  controller.activateGroup('debug', { activateDefault: false });
  assert.equal(tabButtons.find((b) => b.dataset.tab === 'usage').hidden, false);
  assert.equal(tabButtons.find((b) => b.dataset.tab === 'timeline').hidden, false);
  assert.equal(tabButtons.find((b) => b.dataset.tab === 'worldbook').hidden, true);
  assert.equal(tabButtons.find((b) => b.dataset.tab === 'engine').hidden, true);
});

test('LingShu Studio in-shell navigation docks shelf and asset hub under shared topbar', async () => {
  const html = await readFile('public/index.html', 'utf8');
  const bookshelfCss = await readFile('public/styles/bookshelf.css', 'utf8');
  const assetCenterCss = await readFile('public/styles/asset-center.css', 'utf8');

  assert.match(html, /<title>灵枢 · LingShu Studio<\/title>/);
  assert.match(html, /class="topbar-primary-nav"/);
  assert.match(html, /data-asset-hub-view="catalog"/);
  assert.match(html, /data-asset-hub-view="online"/);
  assert.match(html, /data-asset-hub-view="composer"/);
  assert.match(html, /data-asset-hub-view="extensions"/);
  assert.match(bookshelfCss, /\.story-launcher\s*\{[\s\S]*inset:\s*48px 0 0 0;/);
  assert.match(assetCenterCss, /\.asset-center\s*\{[\s\S]*inset:\s*48px 0 0 0;/);
});
