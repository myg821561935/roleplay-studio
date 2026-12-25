import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

import { createApp } from '../server/app.js';
import {
  adoptWorldInfoRecommendation,
  recommendWorldInfoEntries
} from '../server/memory/worldInfoRecommender.js';
import {
  buildCoDirectorPreflightMessages,
  formatCoDirectorGuidance,
  maybeRunCoDirectorPreflight
} from '../server/agent/coDirectorPreflight.js';
import {
  GUIDED_PARTIAL_REWRITE_PRESETS,
  GUIDED_REGENERATE_PRESETS
} from '../public/modules/directorMessageTools.js';
import { openInAppPromptDialog } from '../public/modules/promptDialog.js';

function createSseMockRes() {
  const emitter = new EventEmitter();
  const chunks = [];
  let statusCode = 0;
  let ended = false;
  return {
    on: (...args) => emitter.on(...args),
    off: (...args) => emitter.off(...args),
    writeHead(code) { statusCode = code; },
    write(chunk) { chunks.push(String(chunk)); },
    end(chunk) {
      if (chunk) chunks.push(String(chunk));
      ended = true;
    },
    disconnect() { emitter.emit('close'); },
    get status() { return statusCode; },
    get ended() { return ended; },
    get text() { return chunks.join(''); }
  };
}

async function requestJson(app, method, url, body = null) {
  const headers = { origin: 'http://127.0.0.1:5178' };
  let payload = null;
  if (body !== null) {
    payload = Buffer.from(JSON.stringify(body));
    headers['content-type'] = 'application/json';
  }
  const chunks = [];
  let status = 0;
  await app({
    method,
    url,
    headers,
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() { if (payload) yield payload; }
  }, {
    writeHead(code) { status = code; },
    end(chunk) { if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); }
  });
  const raw = Buffer.concat(chunks).toString('utf8');
  return { status, json: raw ? JSON.parse(raw) : null };
}

async function saveTestProvider(app) {
  const res = await requestJson(app, 'PUT', '/api/providers', {
    activeProviderId: 'test-p',
    providers: [{
      id: 'test-p',
      name: 'Test Provider',
      kind: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:9999/v1',
      apiKey: 'sk-test-key',
      model: 'test-model'
    }]
  });
  assert.equal(res.status, 200);
}

test('background stream survives client disconnect, replays tokens on reconnect, and completes persistence', async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lingshu-bg-stream-'));
  let releaseSecondChunk;
  const secondChunkGate = new Promise((resolve) => { releaseSecondChunk = resolve; });
  let firstChunkSent;
  const firstChunkReady = new Promise((resolve) => { firstChunkSent = resolve; });

  const app = createApp({
    rootDir,
    providerClient: {
      stream: async ({ onToken, signal }) => {
        await onToken('雪夜长灯初亮');
        firstChunkSent();
        await secondChunkGate;
        if (signal?.aborted) {
          const err = new Error('This operation was aborted');
          err.name = 'AbortError';
          throw err;
        }
        await onToken('，门外传来急促的叩门声。');
        return { content: '雪夜长灯初亮，门外传来急促的叩门声。' };
      }
    }
  });

  try {
    await saveTestProvider(app);
    const res1 = createSseMockRes();
    const firstReq = app({
      method: 'POST',
      url: '/api/chat/stream',
      headers: { origin: 'http://127.0.0.1:5178', 'content-type': 'application/json' },
      socket: { remoteAddress: '127.0.0.1' },
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ sessionId: 'main', content: '推门观雪。' })); }
    }, res1);

    await firstChunkReady;
    assert.match(res1.text, /雪夜长灯初亮/);

    // 模拟刷新/切屏断开第一个 HTTP 连接
    res1.disconnect();
    await firstReq;

    // 后台任务仍然活着
    const active = await requestJson(app, 'GET', '/api/chat/active?sessionId=main');
    assert.equal(active.status, 200);
    assert.equal(active.json.active, true);
    assert.ok(active.json.contentLength >= 6);

    // 第二个客户端重连订阅，应先重放已生成分片，再接收后续分片与 done
    const res2 = createSseMockRes();
    const reconnectReq = app({
      method: 'GET',
      url: '/api/chat/active/events?sessionId=main',
      headers: { origin: 'http://127.0.0.1:5178' },
      socket: { remoteAddress: '127.0.0.1' },
      async *[Symbol.asyncIterator]() {}
    }, res2);

    await new Promise((resolve) => setTimeout(resolve, 20));
    releaseSecondChunk();
    await reconnectReq;

    assert.match(res2.text, /雪夜长灯初亮/);
    assert.match(res2.text, /门外传来急促的叩门声/);
    assert.match(res2.text, /event: done/);

    const state = await requestJson(app, 'GET', '/api/state?sessionId=main');
    assert.equal(state.json.session.messages.length, 2);
    assert.match(state.json.session.messages[1].content, /门外传来急促的叩门声/);
  } finally {
    app.close();
    await fs.rm(rootDir, { recursive: true, force: true });
  }
});

test('POST /api/chat/abort explicitly cancels an active background stream', async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lingshu-bg-abort-'));
  let firstChunkSent;
  const firstChunkReady = new Promise((resolve) => { firstChunkSent = resolve; });

  const app = createApp({
    rootDir,
    providerClient: {
      stream: async ({ onToken, signal }) => {
        await onToken('第一段已经落笔的正文内容足够保留下来。');
        firstChunkSent();
        await new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => {
            const err = new Error('This operation was aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      }
    }
  });

  try {
    await saveTestProvider(app);
    const res = createSseMockRes();
    const reqPromise = app({
      method: 'POST',
      url: '/api/chat/stream',
      headers: { origin: 'http://127.0.0.1:5178', 'content-type': 'application/json' },
      socket: { remoteAddress: '127.0.0.1' },
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ sessionId: 'main', content: '继续追查。' })); }
    }, res);

    await firstChunkReady;
    const aborted = await requestJson(app, 'POST', '/api/chat/abort', { sessionId: 'main' });
    assert.equal(aborted.status, 200);
    assert.equal(aborted.json.aborted, true);
    await reqPromise;

    const state = await requestJson(app, 'GET', '/api/state?sessionId=main');
    assert.equal(state.json.session.messages.length, 2);
    assert.equal(state.json.session.messages[1].aborted, true);
  } finally {
    app.close();
    await fs.rm(rootDir, { recursive: true, force: true });
  }
});

test('worldInfoRecommender extracts deduplicated lore recommendations and HTTP adopt persists to worldBook', async () => {
  const session = {
    id: 'main',
    config: {
      characterCard: { name: '青霓' },
      worldBook: [{ title: '北境雪原', keywords: ['雪原'], content: '既有条目。', enabled: true }]
    },
    memory: {
      worldState: {
        characters: [
          { name: '沈秋白', role: '剑宗执事', status: '受伤', encountered: true },
          { name: '未登场路人', role: '商贩', encountered: false }
        ],
        relationships: [{ from: '青霓', to: '沈秋白', type: '同门', details: '相互戒备' }],
        resourceLedger: [{ item: '玄铁令', holder: '沈秋白', origin: '掌门密库', restrictions: '不得私自出示' }],
        factions: [{ name: '北境暗卫', stance: '中立观望', description: '效忠镇北王府的秘密耳目' }]
      },
      memoryCards: [{ title: '北境雪原', content: '应去重忽略的旧条目。' }, { title: '霜华契约', content: '每逢月圆须以灵血温养剑脊，否则旧伤复发。' }]
    }
  };
  const recs = recommendWorldInfoEntries(session, session.config);
  assert.ok(recs.some((r) => r.title === '沈秋白' && r.category === 'character'));
  assert.ok(recs.some((r) => r.title === '玄铁令' && r.category === 'item'));
  assert.ok(recs.some((r) => r.title === '北境暗卫' && r.category === 'faction'));
  assert.ok(recs.some((r) => r.title === '霜华契约'));
  assert.ok(!recs.some((r) => r.title === '北境雪原'));
  assert.ok(!recs.some((r) => r.title === '未登场路人'));

  const adopted = adoptWorldInfoRecommendation(session.config.worldBook, recs[0]);
  assert.equal(adopted.worldBook.length, 2);
  assert.equal(adopted.entry.extensions.origin, 'worldinfo-recommender');

  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lingshu-wi-rec-'));
  const app = createApp({ rootDir });
  try {
    const initial = await requestJson(app, 'GET', '/api/sessions/main/worldbook/recommendations');
    assert.equal(initial.status, 200);
    assert.ok(Array.isArray(initial.json.recommendations));

    const adoptRes = await requestJson(app, 'POST', '/api/sessions/main/worldbook/recommendations/adopt', {
      candidate: recs[0]
    });
    assert.equal(adoptRes.status, 200);
    assert.equal(adoptRes.json.adoptedEntry.title, recs[0].title);
    assert.ok(adoptRes.json.session.config.worldBook.some((e) => e.title === recs[0].title));

    const dismissRes = await requestJson(app, 'POST', '/api/sessions/main/worldbook/recommendations/adopt', {
      dismissKey: recs[1].dismissKey
    });
    assert.equal(dismissRes.status, 200);
    assert.equal(dismissRes.json.dismissed, true);
  } finally {
    app.close();
    await fs.rm(rootDir, { recursive: true, force: true });
  }
});

test('coDirectorPreflight routes cleanly when enabled, degrades silently on failure, and promptDialog renders Guided presets', async () => {
  assert.ok(GUIDED_REGENERATE_PRESETS.length >= 6);
  assert.ok(GUIDED_PARTIAL_REWRITE_PRESETS.length >= 4);

  const msgs = buildCoDirectorPreflightMessages({
    characterCard: { name: '青霓' },
    recentMessages: [{ role: 'assistant', speaker: '青霓', content: '窗外雪落无声。' }],
    userMessage: '我亮出半枚玉佩。',
    authoring: { promises: [{ title: '玉佩来历', status: 'open' }] },
    pacingBeat: 'tension'
  });
  assert.equal(msgs.length, 2);
  assert.match(formatCoDirectorGuidance('<think>内部</think>动机：试探\n节拍：压迫\n禁忌：勿越权'), /副导演幕前推演/);

  const skipped = await maybeRunCoDirectorPreflight({
    enabled: false,
    provider: { id: 'fast' },
    completeFn: async () => { throw new Error('should not be called'); }
  });
  assert.equal(skipped, '');

  const okOutline = await maybeRunCoDirectorPreflight({
    enabled: true,
    provider: { id: 'fast' },
    completeFn: async () => ({ content: '动机：克制试探\n节拍：留下悬念\n禁忌：禁替玩家说话' })
  });
  assert.match(okOutline, /动机：克制试探/);

  const fallback = await maybeRunCoDirectorPreflight({
    enabled: true,
    provider: { id: 'fast' },
    completeFn: async () => { throw new Error('timeout'); }
  });
  assert.equal(fallback, '');

  // Verify openInAppPromptDialog preset chips append to textarea
  const listeners = new Map();
  const makeEl = (tag) => {
    const elListeners = new Map();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      value: '',
      placeholder: '',
      type: '',
      rows: 0,
      children,
      setAttribute() {},
      append(...nodes) { children.push(...nodes); },
      addEventListener(t, fn) {
        if (!elListeners.has(t)) elListeners.set(t, []);
        elListeners.get(t).push(fn);
      },
      click() { (elListeners.get('click') || []).forEach((fn) => fn({ target: el })); },
      focus() {},
      select() {},
      remove() {}
    };
    return el;
  };
  const body = makeEl('body');
  const mockDoc = {
    body,
    createElement: makeEl,
    addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t).push(fn); },
    removeEventListener() {}
  };
  const promise = openInAppPromptDialog({
    title: '微调重掷',
    presets: GUIDED_REGENERATE_PRESETS.slice(0, 2),
    documentObject: mockDoc
  });
  const card = body.children[0].children[0];
  const presetWrap = card.children[1];
  const input = card.children[2];
  const actions = card.children[3];
  assert.equal(presetWrap.children.length, 2);
  presetWrap.children[0].click();
  assert.match(input.value, /校准/);
  actions.children[1].click();
  const value = await promise;
  assert.match(value, /校准/);
});
