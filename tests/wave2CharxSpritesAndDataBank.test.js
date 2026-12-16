import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp } from 'node:fs/promises';
import { deflateRawSync } from 'node:zlib';
import { createApp } from '../server/app.js';
import { JsonStore } from '../server/lib/jsonStore.js';
import { ConfigService } from '../server/config/configService.js';
import { AssetService } from '../server/services/assetService.js';
import { extractCharacterCardAssets } from '../server/character/characterCardImport.js';
import { inferSpeakerEmotion, resolveMatchingExpressionKey } from '../server/agent/emotionClassifier.js';
import { resolveCharacterExpressionUrl, syncStageExpressionPortrait } from '../public/modules/emotionSprites.js';
import { SQLiteRagRepository } from '../server/memory/sqliteRagRepository.js';
import { DataBankService, chunkDocumentText } from '../server/services/dataBankService.js';
import { VectorMemoryService } from '../server/agent/vectorMemory.js';
import { MemoryService } from '../server/memory/memoryService.js';
import { assemblePrompt } from '../server/agent/promptAssembler.js';

function makeMinimalPng() {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write('IHDR', 4, 'ascii');
  ihdr.writeUInt32BE(2, 8);
  ihdr.writeUInt32BE(2, 12);
  ihdr[16] = 8;
  ihdr[17] = 2;
  const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return Buffer.concat([sig, ihdr, iend]);
}

function makeMinimalWebp() {
  const buf = Buffer.alloc(20);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(12, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8 ', 12, 'ascii');
  return buf;
}

function makeMinimalJpeg() {
  return Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x09, 0x08, 0x00, 0x10, 0x00, 0x20, 0xff, 0xd9]);
}

function buildZipWithCentralDirectory(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const { name, data, deflate = true } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const compData = deflate ? deflateRawSync(data) : Buffer.from(data);
    const method = deflate ? 8 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    // Simulate streaming zip writer leaving sizes as 0 in local header when CD carries truth
    local.writeUInt32LE(0, 18);
    local.writeUInt32LE(0, 22);
    local.writeUInt16LE(nameBuf.length, 26);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(compData.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);

    localParts.push(local, nameBuf, compData);
    cdParts.push(cd, nameBuf);
    offset += local.length + nameBuf.length + compData.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

test('CharX Central Directory unpacker extracts portrait, WebP expressions, and JPEG backgrounds', async () => {
  const card = {
    spec: 'chara_card_v3',
    data: {
      name: '青梧',
      description: '测试角色',
      assets: [
        { type: 'icon', name: 'main', uri: 'embeded://assets/avatar.png', ext: 'png' },
        { type: 'emotion', name: 'smile', uri: 'embeded://assets/emotions/smile.webp', ext: 'webp' },
        { type: 'background', name: '夜雨庭院', uri: 'embeded://assets/backgrounds/courtyard.jpg', ext: 'jpg' }
      ]
    }
  };
  const zipBytes = buildZipWithCentralDirectory([
    { name: 'card.json', data: Buffer.from(JSON.stringify(card), 'utf8') },
    { name: 'assets/avatar.png', data: makeMinimalPng() },
    { name: 'assets/emotions/smile.webp', data: makeMinimalWebp(), deflate: false },
    { name: 'assets/backgrounds/courtyard.jpg', data: makeMinimalJpeg() },
    { name: 'assets/emotions/angry.png', data: makeMinimalPng() }
  ]);

  const extracted = extractCharacterCardAssets({ data: zipBytes });
  assert.equal(extracted.portrait.ext, 'png');
  assert.equal(extracted.expressions.smile.ext, 'webp');
  assert.equal(extracted.expressions.angry.ext, 'png');
  assert.equal(extracted.backgrounds.length, 1);
  assert.equal(extracted.backgrounds[0].ext, 'jpg');

  const root = await mkdtemp(path.join(os.tmpdir(), 'wave2-assets-'));
  const assetService = new AssetService(new JsonStore(root));
  const saved = await assetService.saveCharacterAssets({ data: zipBytes });
  assert.match(saved.portrait.url, /^\/api\/character-images\/[a-f0-9]{64}\.png$/);
  assert.match(saved.expressions.smile.url, /^\/api\/character-images\/[a-f0-9]{64}\.webp$/);
  assert.match(saved.backgrounds[0].url, /^\/api\/character-images\/[a-f0-9]{64}\.jpg$/);

  const webpBytes = await assetService.readCharacterImage(saved.expressions.smile.assetId, 'webp');
  assert.equal(webpBytes.subarray(8, 12).toString('ascii'), 'WEBP');
});

test('Emotion classifier maps turn cues to synonym expression sprites and updates portrait stage', () => {
  const expressions = {
    smile: { assetId: 'a'.repeat(64), url: `/api/character-images/${'a'.repeat(64)}.webp`, mimeType: 'image/webp' },
    angry: { assetId: 'b'.repeat(64), url: `/api/character-images/${'b'.repeat(64)}.png`, mimeType: 'image/png' }
  };
  const inferred = inferSpeakerEmotion({
    content: '青梧眉眼弯弯，展颜一笑道：“原来如此。”',
    speaker: '青梧',
    availableExpressions: expressions
  });
  assert.equal(inferred, 'smile');
  assert.equal(resolveMatchingExpressionKey('joy', expressions), 'smile');
  assert.equal(resolveCharacterExpressionUrl({ expressions }, '喜'), expressions.smile.url);

  let applied = null;
  const url = syncStageExpressionPortrait({
    state: {
      session: {
        settings: { backgroundFit: 'portrait', backgroundSource: 'character-portrait' },
        messages: [{ role: 'assistant', emotion: 'joy' }]
      },
      config: { characterCard: { name: '青梧', expressions } }
    },
    applyBackgroundImage: (u, fit) => { applied = { u, fit }; }
  });
  assert.equal(url, expressions.smile.url);
  assert.deepEqual(applied, { u: expressions.smile.url, fit: 'portrait' });
});

test('SQLiteRagRepository persists session message + summary vectors across restarts', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wave2-vec-'));
  const store = new JsonStore(root);
  const configService = new ConfigService(store);
  await configService.saveProviders({
    activeProviderId: 'emb',
    providers: [{ id: 'emb', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:99/v1', apiKey: 'k', model: 'm' }]
  });
  await configService.saveVectorMemory({ enabled: true, providerId: 'emb', topK: 4 });

  let embedCallCount = 0;
  const mockEmbedFetch = async (_url, init) => {
    embedCallCount += 1;
    const req = JSON.parse(init.body);
    const inputs = Array.isArray(req.input) ? req.input : [req.input];
    const data = inputs.map((txt, index) => ({
      index,
      embedding: txt.includes('青冥剑') ? [0.99, 0.05] : [0.05, 0.99]
    }));
    return new Response(JSON.stringify({ data }), { status: 200 });
  };

  const dbPath = path.join(root, 'rag-memory.sqlite');
  const repo1 = new SQLiteRagRepository({ filePath: dbPath });
  const vec1 = new VectorMemoryService({ configService, fetchImpl: mockEmbedFetch, ragRepository: repo1 });
  await vec1.indexMessages({
    sessionId: 's1',
    messages: [{ id: 'm1', role: 'user', content: '寻找遗失的青冥剑' }]
  });
  await vec1.indexSummaries({
    sessionId: 's1',
    summaries: [{ id: 'scene-1', title: '夜探藏剑阁', summary: '得知青冥剑落在城西旧窑。', status: 'confirmed' }]
  });
  assert.equal(embedCallCount, 2);
  repo1.close();

  // New process / repository instance hydrates without re-embedding m1 or scene-1
  const repo2 = new SQLiteRagRepository({ filePath: dbPath });
  const vec2 = new VectorMemoryService({ configService, fetchImpl: mockEmbedFetch, ragRepository: repo2 });
  await vec2.indexMessages({
    sessionId: 's1',
    messages: [{ id: 'm1', role: 'user', content: '寻找遗失的青冥剑' }]
  });
  await vec2.indexSummaries({
    sessionId: 's1',
    summaries: [{ id: 'scene-1', title: '夜探藏剑阁', summary: '得知青冥剑落在城西旧窑。', status: 'confirmed' }]
  });
  assert.equal(embedCallCount, 2, 'must hydrate persisted vectors without redundant embedding API calls');
  const hits = await vec2.search({ sessionId: 's1', query: '青冥剑在哪里', topK: 5 });
  assert.equal(hits.some((h) => h.messageId === 'sum-scene-1'), true);
  assert.equal(hits.some((h) => h.messageId === 'm1'), true);
  repo2.close();
});

test('DataBankService chunks markdown, runs BM25 + Hybrid RRF search, and injects into MemoryService + PromptAssembler', async () => {
  const chunks = chunkDocumentText('# 北境风土志\n\n落雁城外风雪连天，守备府设于玄武街尽头。\n\n# 兵器谱\n\n天霜剑出鞘寒光三尺。');
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].heading, '北境风土志');

  const root = await mkdtemp(path.join(os.tmpdir(), 'wave2-db-'));
  const store = new JsonStore(root);
  const configService = new ConfigService(store);
  const repo = new SQLiteRagRepository({ filePath: path.join(root, 'rag.sqlite') });
  const dataBankService = new DataBankService({ repository: repo, configService });

  await dataBankService.addDocument({
    scopeType: 'story',
    scopeId: 'mingmo',
    title: '京师暗桩名录',
    content: '# 东城联络点\n\n鼓楼巷茶寮掌柜代号「寒鸦」，掌管城北密信传递。'
  });
  await dataBankService.addDocument({
    scopeType: 'global',
    title: '通货换算规范',
    content: '一两纹银约合制钱一千文。'
  });

  const searchRes = await dataBankService.search({ query: '鼓楼巷 寒鸦 密信', storyId: 'mingmo', sessionId: 'sess-1' });
  assert.equal(searchRes.mode, 'bm25');
  assert.equal(searchRes.hits[0].title, '京师暗桩名录');

  const memoryService = new MemoryService({ dataBankService });
  const memCtx = await memoryService.retrieveContext({
    session: { id: 'sess-1', settings: { contentPack: 'mingmo' }, messages: [] },
    userMessage: '去鼓楼巷茶寮找寒鸦'
  });
  assert.equal(memCtx.audit.dataBankCount, 1);

  const assembled = assemblePrompt({
    characterCard: { name: '陈舟', description: '锦衣卫探事' },
    messages: [],
    userMessage: '打探寒鸦下落',
    memory: { episodicMemory: { episodes: [], summaries: { scenes: [], chapters: [], arcs: [] }, decisions: [] } },
    memoryContext: memCtx
  });
  assert.equal(
    assembled.messages.some((m) => m.content.includes('资料库检索片段 (Data Bank)') && m.content.includes('寒鸦')),
    true
  );
  repo.close();
});

test('HTTP API /api/databank/documents & /api/databank/search lifecycle', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wave2-http-'));
  const app = createApp({ rootDir: root });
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
    const created = await callApi('POST', '/api/databank/documents', {
      scopeType: 'global',
      title: '太虚丹药谱',
      content: '# 筑基丹\n\n服用筑基丹可提升突破筑基期三成把握。'
    });
    assert.equal(created.statusCode, 201);
    const docId = created.data.document.id;

    const listed = await callApi('GET', '/api/databank/documents');
    assert.equal(listed.data.documents.length, 1);

    const searched = await callApi('POST', '/api/databank/search', { query: '筑基丹 突破' });
    assert.equal(searched.statusCode, 200);
    assert.match(searched.data.hits[0].content, /筑基期/);

    const patched = await callApi('PATCH', `/api/databank/documents/${encodeURIComponent(docId)}`, { enabled: false });
    assert.equal(patched.data.document.enabled, false);

    const searchedDisabled = await callApi('POST', '/api/databank/search', { query: '筑基丹' });
    assert.equal(searchedDisabled.data.hits.length, 0);

    const deleted = await callApi('DELETE', `/api/databank/documents/${encodeURIComponent(docId)}`, {});
    assert.equal(deleted.data.deleted, true);
  } finally {
    app.close();
  }
});
