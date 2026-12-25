import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { createApp } from '../server/app.js';
import { exportCharacterCardPng } from '../server/character/characterCardExport.js';
import {
  buildSmartInboxBundles,
  extractSeriesRoot,
  hasRoleplayPngSignature
} from '../server/resources/inboxPairingEngine.js';

function createPlainPngBuffer() {
  // Minimal 1x1 PNG without chara/ccv3 tEXt chunks (normal screenshot)
  return Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
    'hex'
  );
}

function createSampleCharacterCard(overrides = {}) {
  return {
    name: '青霓',
    description: '北境雪原独自守剑的剑修。',
    personality: '冷冽克制、重诺守约',
    scenario: '风雪客栈夜宿',
    firstMessage: '风雪压檐，她把长剑横在膝上。',
    creatorNotes: '推荐模型：哈基米 3.1 或 Claude 3.7\n推荐预设：《雪夜长歌》预设',
    tags: ['仙侠', '剑修'],
    ...overrides
  };
}

function createSamplePreset(title = '雪夜长歌预设') {
  return {
    prompt_order: [
      {
        character_id: 100000,
        order: [{ identifier: 'main-system', enabled: true }]
      }
    ],
    prompts: [
      {
        identifier: 'main-system',
        name: title,
        role: 'system',
        content: '保持冷峻古风叙事语感，严禁替玩家发言。'
      }
    ]
  };
}

function createSampleWorldBook(title = '雪原剑宗录') {
  return {
    entries: {
      0: {
        uid: 0,
        key: ['雪原', '剑宗'],
        comment: title,
        content: '北境雪原常年封冻，唯有持剑印者可入内门。',
        constant: true,
        order: 10
      }
    }
  };
}

async function requestJson(app, method, url, body = null, rawHeaders = {}) {
  let payload = null;
  const headers = { host: '127.0.0.1:5178', ...rawHeaders };
  if (body !== null && !Buffer.isBuffer(body)) {
    payload = Buffer.from(JSON.stringify(body));
    headers['content-type'] = 'application/json';
    headers.origin = 'http://127.0.0.1:5178';
  } else if (Buffer.isBuffer(body)) {
    payload = body;
    headers.origin = 'http://127.0.0.1:5178';
  }

  let statusCode = 0;
  let resHeaders = {};
  const chunks = [];
  const req = {
    method,
    url,
    headers,
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() {
      if (payload) yield payload;
    }
  };
  const res = {
    writeHead(code, hdrs = {}) {
      statusCode = code;
      resHeaders = hdrs;
    },
    end(chunk) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
  };
  await app(req, res);
  const raw = Buffer.concat(chunks);
  const contentType = String(resHeaders['content-type'] || '');
  return {
    status: statusCode,
    headers: resHeaders,
    raw,
    json: contentType.includes('application/json') ? JSON.parse(raw.toString('utf8')) : null
  };
}

test('hasRoleplayPngSignature filters normal screenshots and detects chara PNGs', () => {
  const plainPng = createPlainPngBuffer();
  assert.equal(hasRoleplayPngSignature(plainPng), false);
  assert.equal(hasRoleplayPngSignature(Buffer.from('not-a-png')), false);

  const cardPng = exportCharacterCardPng(createSampleCharacterCard(), [], plainPng);
  assert.equal(hasRoleplayPngSignature(cardPng), true);
});

test('buildSmartInboxBundles pairs cards with presets and worldbooks by playbook, series root and time window', () => {
  assert.equal(extractSeriesRoot('青霓_v1.2_角色卡.png', '青霓_v1.2_角色卡.png'), '青霓');
  assert.equal(extractSeriesRoot('青霓_世界书.json', '青霓_世界书.json'), '青霓');

  const baseTime = Date.now();
  const candidates = [
    {
      key: 'qingni.png',
      fileName: 'qingni.png',
      kind: 'character-card',
      title: '青霓',
      status: 'new',
      mtimeMs: baseTime,
      extractedPlaybook: { recommendedPresetNames: ['雪夜长歌预设'] }
    },
    {
      key: 'snow-preset.json',
      fileName: 'snow-preset.json',
      kind: 'prompt-preset',
      title: '雪夜长歌',
      status: 'new',
      mtimeMs: baseTime + 1200 * 1000
    },
    {
      key: 'qingni-lore.json',
      fileName: 'qingni-lore.json',
      kind: 'world-book',
      title: '青霓设定集',
      status: 'new',
      mtimeMs: baseTime + 2 * 60 * 1000
    },
    {
      key: 'unrelated.json',
      fileName: 'unrelated.json',
      kind: 'prompt-preset',
      title: '机甲战斗预设',
      status: 'new',
      mtimeMs: baseTime + 3600 * 1000
    }
  ];

  const { bundles, unbundledItems } = buildSmartInboxBundles(candidates, []);
  assert.equal(bundles.length, 1);
  assert.deepEqual(bundles[0].companions.map((c) => c.fileName), ['snow-preset.json', 'qingni-lore.json']);
  assert.ok(bundles[0].reasons.includes('卡内推荐预设命中'));
  assert.ok(bundles[0].reasons.includes('同批连下时间窗'));
  assert.deepEqual(unbundledItems.map((u) => u.fileName), ['unrelated.json']);
});

test('InboxRadarService scans temp watch dir, pairs Discord bundles, binds playbooks on ingest, and detects upgrades', async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lingshu-inbox-app-'));
  const watchDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lingshu-inbox-watch-'));
  const app = createApp({ rootDir });

  try {
    // 1. 禁止设置系统/凭据目录
    const forbidden = await requestJson(app, 'PUT', '/api/inbox/config', { watchDir: '/etc' });
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.json.error, 'INBOX_WATCH_DIR_FORBIDDEN');

    // 2. 设置受控临时收件箱目录
    const configured = await requestJson(app, 'PUT', '/api/inbox/config', { watchDir });
    assert.equal(configured.status, 200);
    assert.equal(configured.json.available, true);

    // 3. 在临时目录放入普通截图 PNG + 角色卡 PNG + 推荐预设 JSON + 伴生世界书 JSON
    const plainPng = createPlainPngBuffer();
    const cardPng = exportCharacterCardPng(createSampleCharacterCard(), [], plainPng);
    await fs.writeFile(path.join(watchDir, 'screenshot_001.png'), plainPng);
    await fs.writeFile(path.join(watchDir, 'qingni_v1.png'), cardPng);
    await fs.writeFile(path.join(watchDir, 'xueye_preset.json'), JSON.stringify(createSamplePreset('雪夜长歌')));
    await fs.writeFile(path.join(watchDir, 'qingni_worldbook.json'), JSON.stringify(createSampleWorldBook()));

    const scanned = await requestJson(app, 'GET', '/api/inbox/scan');
    assert.equal(scanned.status, 200);
    assert.equal(scanned.json.summary.actionableCount, 3);
    assert.equal(scanned.json.bundles.length, 1);
    assert.equal(scanned.json.bundles[0].character.fileName, 'qingni_v1.png');
    assert.equal(scanned.json.bundles[0].character.recommendedModel, 'Gemini 3.1');
    assert.equal(scanned.json.bundles[0].companions.length, 2);

    // 仅允许读取真实角色卡 PNG 缩略图，普通截图与越权路径应被拒绝
    const thumbOk = await requestJson(app, 'GET', '/api/inbox/thumbnail?fileName=qingni_v1.png');
    assert.equal(thumbOk.status, 200);
    assert.equal(thumbOk.headers['content-type'], 'image/png');
    const thumbPlain = await requestJson(app, 'GET', '/api/inbox/thumbnail?fileName=screenshot_001.png');
    assert.equal(thumbPlain.status, 403);
    const thumbTraversal = await requestJson(app, 'GET', '/api/inbox/thumbnail?fileName=../secret.png');
    assert.equal(thumbTraversal.status, 400);

    // 4. 一键成套入库并自动绑定游玩配方
    const ingested = await requestJson(app, 'POST', '/api/inbox/ingest', {
      fileNames: ['qingni_v1.png', 'xueye_preset.json', 'qingni_worldbook.json'],
      autoBindPlaybook: true
    });
    assert.equal(ingested.status, 200);
    assert.equal(ingested.json.summary.boundCharacterIds.length, 1);
    const charResourceId = ingested.json.summary.primaryCharacterResourceId;

    const libraryRes = await requestJson(app, 'GET', '/api/resource-library/resources');
    const charRecord = libraryRes.json.resources.find((r) => r.id === charResourceId);
    assert.ok(charRecord);
    assert.equal(charRecord.playbook.recommendedModel, 'Gemini 3.1');
    assert.ok(charRecord.playbook.preferredPromptIds.length >= 1, 'should bind ingested prompt into character playbook');
    assert.ok(charRecord.playbook.preferredWorldBookIds.length >= 1, 'should bind ingested worldbook into character playbook');

    // 5. 再次扫描：全部变为已入库，actionableCount 归零
    const rescan = await requestJson(app, 'GET', '/api/inbox/scan');
    assert.equal(rescan.json.summary.actionableCount, 0);
    assert.equal(rescan.json.summary.importedCount, 3);

    // 6. 放入同系列新版角色卡 v2：自动识别为可升级版本
    const v2CardPng = exportCharacterCardPng(
      createSampleCharacterCard({ scenario: '风雪客栈夜宿 · 二周目扩展剧情' }),
      [],
      plainPng
    );
    await fs.writeFile(path.join(watchDir, 'qingni_v2.png'), v2CardPng);
    const upgradeScan = await requestJson(app, 'GET', '/api/inbox/scan');
    assert.equal(upgradeScan.json.summary.upgradeCount, 1);
    assert.equal(upgradeScan.json.bundles[0].isUpgrade, true);

    // 7. 测试忽略与恢复
    const dismissKey = upgradeScan.json.bundles[0].character.dismissKey;
    const dismissed = await requestJson(app, 'POST', '/api/inbox/dismiss', { keys: [dismissKey] });
    assert.equal(dismissed.json.summary.actionableCount, 0);
    assert.equal(dismissed.json.summary.dismissedCount, 1);
    const restored = await requestJson(app, 'POST', '/api/inbox/dismiss', { clearAll: true });
    assert.equal(restored.json.summary.actionableCount, 1);
  } finally {
    app.close();
    await fs.rm(rootDir, { recursive: true, force: true });
    await fs.rm(watchDir, { recursive: true, force: true });
  }
});

test('batch drag-and-drop stage-batch-preview and ingest handles multi-file uploads cleanly', async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lingshu-batch-drop-'));
  const app = createApp({ rootDir });

  try {
    const plainPng = createPlainPngBuffer();
    const cardPng = exportCharacterCardPng(createSampleCharacterCard({ name: '沈听澜', creatorNotes: '' }), [], plainPng);
    const presetBuf = Buffer.from(JSON.stringify(createSamplePreset('墨染山河预设')));

    const up1 = await requestJson(app, 'POST', '/api/import/upload?fileName=shen.png&mimeType=image%2Fpng', cardPng, {
      'content-type': 'image/png'
    });
    const up2 = await requestJson(app, 'POST', '/api/import/upload?fileName=moran_preset.json&mimeType=application%2Fjson', presetBuf, {
      'content-type': 'application/json'
    });
    assert.equal(up1.status, 200);
    assert.equal(up2.status, 200);

    const previewRes = await requestJson(app, 'POST', '/api/inbox/stage-batch-preview', {
      uploadIds: [up1.json.upload.uploadId, up2.json.upload.uploadId],
      playbookNote: '推荐预设：《墨染山河》预设，推荐模型 Claude 3.7'
    });
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.json.items.length, 2);
    assert.equal(previewRes.json.bundles.length, 1);

    const ingestRes = await requestJson(app, 'POST', '/api/inbox/ingest', {
      uploadIds: [up1.json.upload.uploadId, up2.json.upload.uploadId],
      playbookNote: '推荐预设：《墨染山河》预设，推荐模型 Claude 3.7',
      autoBindPlaybook: true
    });
    assert.equal(ingestRes.status, 200);
    assert.equal(ingestRes.json.summary.boundCharacterIds.length, 1);
  } finally {
    app.close();
    await fs.rm(rootDir, { recursive: true, force: true });
  }
});

test('frontend exposes inbox radar tab and global drag-and-drop overlay cleanly', async () => {
  const html = await readFile('public/index.html', 'utf8');
  assert.match(html, /data-asset-hub-view="inbox"/);
  assert.match(html, /data-inbox-workspace/);
  assert.match(html, /data-global-drop-overlay/);
  assert.match(html, /data-batch-drop-dialog/);
});
