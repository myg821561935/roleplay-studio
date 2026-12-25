import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { scoreCard, splitKeywordTerms } from '../server/agent/memoryRetriever.js';
import { importWorldBookFromPayload } from '../server/character/worldBookImport.js';
import { exportCharacterCardPng } from '../server/character/characterCardExport.js';
import { InboxRadarService } from '../server/services/inboxRadarService.js';
import { buildSmartInboxBundles } from '../server/resources/inboxPairingEngine.js';
import { createSessionFromContentPack } from '../server/routes/contentPackRoutes.js';
import { chooseRecommendedActionPresentation } from '../public/modules/recommendedActionPresentation.js';
import { createEnsembleForeshadowingBarController } from '../public/modules/ensembleForeshadowingBar.js';
import { narrativeGreeting } from '../public/modules/journeyText.js';

function createPlainPngBuffer() {
  return Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
    'hex'
  );
}

test('splitKeywordTerms splits CJK delimiters without breaking sentences or regex literals', () => {
  assert.deepEqual(splitKeywordTerms(['坟场，乱葬岗，停尸房']), ['坟场', '乱葬岗', '停尸房']);
  assert.deepEqual(splitKeywordTerms(['厌祝鬼，厌祝、厌祷鬼；厌祷']), ['厌祝鬼', '厌祝', '厌祷鬼', '厌祷']);
  assert.deepEqual(splitKeywordTerms(['/foo,bar/i']), ['/foo,bar/i']);
  assert.deepEqual(splitKeywordTerms(['【入冥游历】\n触发条件：暴病，昏厥']), ['【入冥游历】\n触发条件：暴病，昏厥']);

  const qishiScore = scoreCard({
    keywords: ['起尸鬼'],
    secondaryKeywords: ['坟场，乱葬岗，停尸房'],
    matchMode: 'selective',
    logic: 'and_any',
    priority: 100
  }, '停尸房里莫非真有起尸鬼？');
  assert.ok(qishiScore > 0, 'selective entry with CJK comma secondaryKeywords should match');

  const yanzhuScore = scoreCard({
    keywords: ['厌祝鬼，厌祝，厌祷鬼，厌祷'],
    matchMode: 'keyword',
    priority: 50
  }, '这是厌祝鬼的术法');
  assert.ok(yanzhuScore > 0, 'keyword entry with CJK comma keywords should match');
});

test('importWorldBookFromPayload splits CJK delimiter keywords on ingest', () => {
  const entries = importWorldBookFromPayload({
    data: JSON.stringify({
      entries: {
        0: { uid: 0, comment: '夜叉鬼', key: ['夜叉，夜叉鬼'], keysecondary: ['坟场，停尸房'], selective: true, content: '夜叉鬼设定' }
      }
    })
  });
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0].keywords, ['夜叉', '夜叉鬼']);
  assert.deepEqual(entries[0].secondaryKeywords, ['坟场', '停尸房']);
});

test('chooseRecommendedActionPresentation keeps swipe actions when presentation is absent', () => {
  const result = chooseRecommendedActionPresentation({
    swipes: ['分支一', '分支二'],
    decisionNode: { focus: '门外叩门' },
    recommendedActions: ['撒香灰封门', '压低声音试探', '拉开铁皮盒']
  }, {});
  assert.deepEqual(result.actions, ['撒香灰封门', '压低声音试探', '拉开铁皮盒']);
});

test('narrativeGreeting strips MVU and placeholder tags while keeping readable time text', () => {
  const raw = [
    '停尸房里烛火变绿。',
    '<horror_time>\n新时辰：子时·一刻\n温度变化：18℃→12℃\n</horror_time>',
    '<UpdateVariable>\n<initvar>\n主角:\n  阳火: 100\n</initvar>\n</UpdateVariable>',
    '<sns_gallery></sns_gallery>',
    '<StatusPlaceHolderImpl/>'
  ].join('\n');
  const cleaned = narrativeGreeting(raw + '\n```yaml\nstate:\n  hp: 10\n```');
  assert.match(cleaned, /停尸房里烛火变绿/);
  assert.match(cleaned, /子时·一刻/);
  assert.doesNotMatch(cleaned, /<UpdateVariable|<initvar|<horror_time|<sns_gallery|<StatusPlaceHolderImpl|阳火|```yaml|hp: 10/);
});

test('buildSmartInboxBundles only auto-selects playbook or series matches, not time-window guesses', () => {
  const now = Date.now();
  const { bundles } = buildSmartInboxBundles([
    { key: 'a.png', fileName: 'a.png', kind: 'character-card', title: '无眠宾馆', status: 'new', mtimeMs: now, extractedPlaybook: { recommendedPresetNames: ['宾馆专用预设'] } },
    { key: 'p1.json', fileName: 'p1.json', kind: 'prompt-preset', title: '宾馆专用预设', status: 'new', mtimeMs: now + 60_000 },
    { key: 'p2.json', fileName: 'p2.json', kind: 'prompt-preset', title: '无关修仙预设', status: 'new', mtimeMs: now + 60_000 }
  ], []);
  const byFile = new Map(bundles[0].companions.map((c) => [c.fileName, c]));
  assert.equal(byFile.get('p1.json').autoSelect, true);
  assert.equal(byFile.get('p2.json').autoSelect, false);
});

test('createSessionFromContentPack overrides default 8000 runtimePolicy budget while preserving explicit values', async () => {
  const makeSessionService = () => ({
    saved: null,
    async createSessionWithConfig({ config }) { return { id: 's1', config, settings: { maxPromptTokens: 8000 }, messages: [] }; },
    async saveSession(session) { this.saved = session; }
  });
  const worldSim = { prepareSession() {} };
  const heavyPack = { id: 'p', title: '重卡', worldBook: [], promptModules: [{ enabled: true, content: '规'.repeat(10000) }], characterCard: { name: '主角' } };

  const ssDefault = makeSessionService();
  const s1 = await createSessionFromContentPack({ sessionService: ssDefault, worldSimulationService: worldSim, pack: heavyPack, project: { id: 'pr', runtimePolicy: { maxPromptTokens: 8000 } } });
  assert.ok(s1.settings.maxPromptTokens >= 48000);

  const ssExplicit = makeSessionService();
  const s2 = await createSessionFromContentPack({ sessionService: ssExplicit, worldSimulationService: worldSim, pack: heavyPack, project: { id: 'pr', runtimePolicy: { maxPromptTokens: 12000 } } });
  assert.equal(s2.settings.maxPromptTokens, 12000);
});

test('InboxRadarService scans one-level subdirectories, serves thumbnails, and ingests safely', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lingshu-inbox-sub-'));
  try {
    await fs.mkdir(path.join(tempRoot, '角色卡'), { recursive: true });
    await fs.mkdir(path.join(tempRoot, '世界书'), { recursive: true });
    await fs.mkdir(path.join(tempRoot, '页面_files'), { recursive: true });

    const cardPng = exportCharacterCardPng({
      name: '子目录测试卡',
      description: '现代悬疑主角',
      firstMessage: '夜色已深。'
    }, [], createPlainPngBuffer());
    await fs.writeFile(path.join(tempRoot, '角色卡', 'sub_card.png'), cardPng);
    await fs.writeFile(path.join(tempRoot, '世界书', '百鬼录 (3).json'), JSON.stringify({
      entries: { 0: { uid: 0, comment: '何为鬼', key: ['鬼'], content: '鬼者归也。', constant: true } }
    }));
    await fs.writeFile(path.join(tempRoot, '页面_files', 'skip.json'), '{"entries":{}}');

    const stored = { watchDir: tempRoot, autoScanOnLaunch: true, maxScanFiles: 50, dismissedKeys: [] };
    const committed = [];
    const radar = new InboxRadarService({
      store: { read: async () => stored, write: async (_k, v) => Object.assign(stored, v) },
      assetService: {},
      configService: {},
      sessionService: {},
      resourceLibraryService: {
        listResources: async () => [],
        inspectPreview: async (preview) => ({ verdict: 'ready', updateCount: 0, resources: [{ kind: preview.kind, fingerprint: preview.title || 'fp' }] })
      },
      previewImport: (payload) => {
        if (payload.fileName.endsWith('.png')) return { kind: 'character-card', summary: { characterName: '子目录测试卡' }, importData: { characterCard: { name: '子目录测试卡' } } };
        return { kind: 'world-book', summary: { worldBookCount: 1 }, importData: { worldBook: [{ title: '何为鬼' }] } };
      },
      commitImport: async ({ body }) => {
        committed.push({ fileName: body.payload.fileName, inboxKey: body.source.inboxKey });
        return { applyMode: 'library-only', libraryResources: [] };
      }
    });

    const scan = await radar.scanInbox();
    assert.equal(scan.items.length, 2);
    assert.ok(scan.items.some((item) => item.key === '角色卡/sub_card.png'));
    assert.ok(scan.items.some((item) => item.key === '世界书/百鬼录 (3).json'));

    const thumb = await radar.readThumbnail('角色卡/sub_card.png');
    assert.ok(thumb.length > 24);

    await assert.rejects(() => radar.readThumbnail('../secret.png'), /INBOX_FILE_NAME_INVALID/);
    await assert.rejects(() => radar.readThumbnail('a/b/c.png'), /INBOX_FILE_NAME_INVALID/);

    const ingest = await radar.ingestBatch({ fileNames: ['角色卡/sub_card.png', '世界书/百鬼录 (3).json'] });
    assert.equal(ingest.summary.total, 2);
    assert.ok(committed.some((c) => c.fileName === '百鬼录 (3).json' && c.inboxKey === '世界书/百鬼录 (3).json'));
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test('ensembleForeshadowingBar mounts inline in composer-command-rail for solo stories and promotes to own row for group cast', () => {
  const makeNode = (tag, cls = '') => {
    const classSet = new Set(cls.split(/\s+/).filter(Boolean));
    const node = {
      tagName: tag.toUpperCase(),
      className: cls,
      children: [],
      parentNode: null,
      attributes: new Map(),
      hidden: false,
      textContent: '',
      classList: {
        add: (...names) => names.forEach((n) => classSet.add(n)),
        remove: (...names) => names.forEach((n) => classSet.delete(n)),
        contains: (n) => classSet.has(n),
        toggle: (n, force) => { const on = force === undefined ? !classSet.has(n) : Boolean(force); if (on) classSet.add(n); else classSet.delete(n); return on; }
      },
      setAttribute(k, v) { this.attributes.set(k, String(v)); },
      getAttribute(k) { return this.attributes.get(k); },
      addEventListener() {},
      append(...nodes) {
        nodes.forEach((n) => {
          if (n.parentNode) n.parentNode.children = n.parentNode.children.filter((c) => c !== n);
          n.parentNode = this;
          this.children.push(n);
        });
      },
      insertBefore(n, ref) {
        if (n.parentNode) n.parentNode.children = n.parentNode.children.filter((c) => c !== n);
        const idx = this.children.indexOf(ref);
        n.parentNode = this;
        if (idx >= 0) this.children.splice(idx, 0, n); else this.children.push(n);
      },
      replaceChildren(...nodes) { this.children = []; this.append(...nodes); },
      querySelector(sel) {
        const match = (el) => (sel.startsWith('.') && el.classList.contains(sel.slice(1)))
          || (sel === '[data-ensemble-radar-bar]' && el.attributes.has('data-ensemble-radar-bar'));
        for (const child of this.children) {
          if (match(child)) return child;
          const found = child.querySelector?.(sel);
          if (found) return found;
        }
        return null;
      }
    };
    return node;
  };
  const composer = makeNode('div', 'composer');
  const rail = makeNode('div', 'composer-command-rail');
  const stageActions = makeNode('div', 'stage-actions');
  rail.append(stageActions);
  composer.append(rail);
  const doc = {
    createElement: (t) => makeNode(t),
    querySelector: (sel) => (sel === '.composer' ? composer : composer.querySelector(sel))
  };
  const state = { session: { id: 'solo', messages: [{ role: 'assistant', content: 'hi' }], authoring: {} }, config: { characterCard: { name: '主角' }, groupMembers: [] } };

  const ctrl = createEnsembleForeshadowingBarController({ state, els: {}, apiRequest: async () => ({}), documentObject: doc });
  ctrl.bind();
  const bar = doc.querySelector('[data-ensemble-radar-bar]');
  assert.ok(bar);
  assert.equal(bar.parentNode, rail);
  assert.equal(bar.classList.contains('is-inline-solo'), true);
  assert.equal(rail.children.indexOf(bar), 0);

  state.config.groupMembers = [{ id: 'g1', name: '沈秋白', enabled: true }];
  ctrl.sync();
  assert.equal(bar.parentNode, composer);
  assert.equal(bar.classList.contains('is-inline-solo'), false);
});
