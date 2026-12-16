import test from 'node:test';
import assert from 'node:assert/strict';

import { parseStatusHudSections, renderStatusHudBody } from '../public/modules/statusHudView.js';
import { createTurnDeltaStripNode, extractCommunitySceneSnapshot } from '../public/modules/turnDeltaStripView.js';
import { createRecommendedActionsViewNode } from '../public/modules/recommendedActionsView.js';
import {
  consumePendingFateCheckPrefix,
  evaluateFateRoll,
  renderFateCheckCard,
  rollFateCheck
} from '../public/modules/fateCheckRoller.js';

function createFakeDocument() {
  function makeEl(tagName) {
    return {
      tagName: String(tagName || '').toUpperCase(),
      className: '',
      children: [],
      dataset: {},
      style: {},
      title: '',
      textContent: '',
      innerHTML: '',
      attributes: new Map(),
      classList: {
        values: new Set(),
        add(...items) { items.forEach((x) => this.values.add(x)); },
        toggle(x, force) { if (force) this.values.add(x); else this.values.delete(x); },
        contains(x) { return this.values.has(x); }
      },
      append(...nodes) { this.children.push(...nodes); },
      setAttribute(k, v) { this.attributes.set(k, v); },
      querySelector(sel) {
        const cls = sel.startsWith('.') ? sel.slice(1) : '';
        return findFirst(this, (el) => cls && el.className.split(/\s+/).includes(cls));
      }
    };
  }
  return { createElement: (tag) => makeEl(tag) };
}

function findFirst(root, pred) {
  for (const child of root.children || []) {
    if (pred(child)) return child;
    const nested = findFirst(child, pred);
    if (nested) return nested;
  }
  return null;
}

function collectByClass(root, className) {
  const list = [];
  for (const child of root.children || []) {
    if (String(child.className || '').split(/\s+/).includes(className)) list.push(child);
    list.push(...collectByClass(child, className));
  }
  return list;
}

test('statusHudView parses ratio meters, chip inventories and kv grids while preserving FakeElement textContent', () => {
  const raw = [
    '『绯月状态』',
    '气血：85/100',
    '好感度：72%',
    '持有物品：血玉令牌、赤虹灵舟、避瘴丹',
    '境界：金丹中期'
  ].join('\n');

  const sections = parseStatusHudSections(raw);
  assert.equal(sections[0].title, '绯月状态');
  assert.equal(sections[0].items.filter((i) => i.kind === 'meter').length, 2);
  assert.equal(sections[0].items.find((i) => i.key === '持有物品').kind, 'chips');

  const doc = createFakeDocument();
  const body = doc.createElement('div');
  renderStatusHudBody(body, raw, doc);
  assert.equal(collectByClass(body, 'hud-meter-item').length, 2);
  assert.equal(collectByClass(body, 'hud-chip-item').length, 3);
  assert.equal(collectByClass(body, 'hud-kv-cell').length, 1);
  assert.equal(body.textContent, raw);
});

test('turnDeltaStripView renders mvu patch badges, adjudication, and worldBookActivation details', () => {
  const doc = createFakeDocument();
  const strip = createTurnDeltaStripNode({
    mvuPatches: [
      { operations: [{ op: 'add', path: 'player.灵力', delta: -15 }, { op: 'add', path: 'npcs.绯月.好感', delta: 5 }] }
    ],
    adjudication: { accepted: [{ type: 'move' }] },
    worldBookActivation: {
      activatedEntries: [
        { title: '南离火洲·葬仙坡', matchedKeys: ['葬仙坡', '古战场'] }
      ]
    }
  }, doc);

  assert.ok(strip);
  const chips = collectByClass(strip, 'turn-delta-chip');
  assert.equal(chips.length, 3);
  assert.match(chips[0].textContent, /灵力 -15/);
  assert.match(chips[1].textContent, /好感 \+5/);
  assert.match(chips[2].textContent, /因果裁定 ×1/);
  assert.equal(collectByClass(strip, 'turn-delta-lore-item')[0].textContent, '南离火洲·葬仙坡');
});

test('extractCommunitySceneSnapshot recovers time, location, and active dialogue speakers for community cards', () => {
  const snapshot = extractCommunitySceneSnapshot([
    { role: 'user', content: '前往葬仙坡。' },
    {
      role: 'assistant',
      content: '# 故事时间｜所在地点\n\n**元会历 3726 年·腊月二十三·未时初刻**\n**南离火洲·北境边缘·古战场·葬仙坡外围**\n\n绯月：“道友请随我来。”'
    }
  ]);

  assert.equal(snapshot.time, '元会历 3726 年·腊月二十三·未时初刻');
  assert.equal(snapshot.location, '南离火洲·北境边缘·古战场·葬仙坡外围');
  assert.deepEqual(snapshot.speakers, ['绯月']);
});

test('recommendedActionsView displays risk and main-plot badges from actionOptions plus fate check button', () => {
  const doc = createFakeDocument();
  const node = createRecommendedActionsViewNode({
    actions: ['探查古战场遗迹', '强行破开魔阵'],
    actionOptions: [
      { text: '探查古战场遗迹', risk: 'low', resolvesNode: true },
      { text: '强行破开魔阵', risk: 'high', resolvesNode: false }
    ],
    documentObject: doc
  });

  assert.ok(findFirst(node, (el) => el.dataset.fateCheckRoll === 'true'));
  const risks = collectByClass(node, 'recommendation-risk-badge');
  assert.deepEqual(risks.map((r) => r.textContent), ['稳健', '高危']);
  assert.equal(collectByClass(node, 'recommendation-advance-badge').length, 1);
});

test('fateCheckRoller evaluates D20 tiers and consumes pending prefix once on send', () => {
  assert.equal(evaluateFateRoll(20).tier, 'crit-success');
  assert.equal(evaluateFateRoll(16).tier, 'success');
  assert.equal(evaluateFateRoll(10).tier, 'neutral');
  assert.equal(evaluateFateRoll(4).tier, 'fail');
  assert.equal(evaluateFateRoll(1).tier, 'crit-fail');

  const doc = createFakeDocument();
  const state = {};
  const container = doc.createElement('div');
  const rolled = rollFateCheck(() => 0.99);
  assert.equal(rolled.roll, 20);
  renderFateCheckCard({ container, state, rollResult: rolled, documentObject: doc });
  assert.equal(state.pendingFateCheck.enabled, true);

  const prefix = consumePendingFateCheckPrefix(state);
  assert.match(prefix, /^【命运检定：D20=20 · 天命大吉 · 大成功】\n$/);
  assert.equal(consumePendingFateCheckPrefix(state), '');
});
