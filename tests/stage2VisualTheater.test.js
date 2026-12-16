import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/app.js';
import { detectAmbientWeatherPreset, resolveStageActorFocus } from '../public/modules/vnStageOverlay.js';
import { canSwitchOpeningGreeting, collectCharacterGreetings } from '../public/modules/sceneIllustrationAndGreetings.js';

async function createTestRoot() {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), 'stage2-theater-'));
  await mkdir(path.join(rootDir, 'public'), { recursive: true });
  await writeFile(path.join(rootDir, 'public', 'index.html'), '<!doctype html><html><body></body></html>', 'utf8');
  return rootDir;
}

async function request(app, { method = 'GET', url = '/', body, headers = {} } = {}) {
  const rawBody = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body));
  const req = Readable.from(rawBody.length ? [rawBody] : []);
  req.method = method;
  req.url = url;
  req.headers = headers;

  const chunks = [];
  let statusCode = 200;
  let resolveEnd;
  const ended = new Promise((resolve) => { resolveEnd = resolve; });
  const res = {
    writeHead(code) { statusCode = code; },
    write(chunk) { if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); },
    end(chunk) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      resolveEnd();
    }
  };
  await app(req, res);
  await ended;
  const text = Buffer.concat(chunks).toString('utf8');
  return { status: statusCode, json: () => JSON.parse(text), text };
}

test('vnStageOverlay classifies ambient weather presets and resolves speaker expression portraits', () => {
  assert.equal(detectAmbientWeatherPreset('南离火洲上空厚重的劫灰与赤虹', 'eye-care'), 'embers');
  assert.equal(detectAmbientWeatherPreset('江南细雨绵绵，雨水打湿屋檐', 'eye-care'), 'rain');
  assert.equal(detectAmbientWeatherPreset('北冥雪原寒霜漫天，风雪大作', 'soft'), 'snow');
  assert.equal(detectAmbientWeatherPreset('普通书房交谈', 'cyber'), 'cyber');
  assert.equal(detectAmbientWeatherPreset('竹林静夜', 'eye-care'), 'fireflies');

  const joyUrl = `/api/character-images/${'a'.repeat(64)}.png`;
  const neutralUrl = `/api/character-images/${'b'.repeat(64)}.png`;
  const focus = resolveStageActorFocus({
    state: {
      config: {
        characterCard: { name: '主角', portrait: { url: neutralUrl } },
        groupMembers: [{
          name: '绯月',
          role: '血神宫执事',
          enabled: true,
          portrait: { url: neutralUrl },
          expressions: { joy: { url: joyUrl } }
        }]
      }
    },
    latestMessage: {
      role: 'assistant',
      emotion: 'happy',
      content: '绯月：“道友慧眼如炬！”'
    }
  });

  assert.equal(focus.name, '绯月');
  assert.equal(focus.portraitUrl, joyUrl);
  assert.equal(focus.emotionLabel, '含笑');
});

test('collectCharacterGreetings and canSwitchOpeningGreeting detect multi-greeting first turn', () => {
  const state = {
    config: {
      characterCard: {
        name: '绯月',
        firstMessage: '开场一：血玉广场初逢。',
        alternateGreetings: ['开场二：北境灵舟同行。', '开场三：荒山古庙避雨。']
      }
    }
  };
  assert.equal(collectCharacterGreetings(state).length, 3);
  assert.equal(canSwitchOpeningGreeting({
    messages: [{ id: 'a1', role: 'assistant', content: '开场一：血玉广场初逢。' }]
  }, state), true);
  assert.equal(canSwitchOpeningGreeting({
    messages: [
      { id: 'a1', role: 'assistant', content: '开场一' },
      { id: 'u1', role: 'user', content: '你好' }
    ]
  }, state), false);
});

test('POST /api/sessions/:id/opening-greeting expands macros and switches first assistant greeting', async () => {
  const rootDir = await createTestRoot();
  const app = createApp({ rootDir });

  await request(app, {
    method: 'PUT',
    url: '/api/character-card',
    headers: { 'content-type': 'application/json' },
    body: {
      sessionId: 'main',
      characterCard: {
        name: '绯月',
        firstMessage: '卷一：{{user}}与{{char}}在广场相遇。',
        alternateGreetings: ['卷二：{{user}}随{{char}}乘舟北上。']
      }
    }
  });

  const switched = await request(app, {
    method: 'POST',
    url: '/api/sessions/main/opening-greeting',
    headers: { 'content-type': 'application/json' },
    body: { greetingIndex: 1 }
  });

  assert.equal(switched.status, 200);
  const assistant = switched.json().session.messages.find((m) => m.role === 'assistant');
  assert.equal(assistant.activeSwipeIndex, 1);
  assert.equal(assistant.swipes.length, 2);
  assert.match(assistant.content, /随绯月乘舟北上/);
  app.close?.();
});

test('POST and DELETE /api/messages/:id/illustration generate, store local image asset, and clean up', async () => {
  const rootDir = await createTestRoot();
  const pngStubBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]).toString('base64');
  const app = createApp({
    rootDir,
    fetchImpl: async () => new Response(JSON.stringify({ data: [{ b64_json: pngStubBase64 }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    }),
    providerClient: {
      complete: async ({ messages = [] } = {}) => {
        const isChatTurn = messages.some((m) => String(m?.content || '').includes('御舟前进'));
        return {
          content: isChatTurn
            ? '# 故事时间｜所在地点\n\n**未时**\n**南离火洲·葬仙坡外围**\n\n赤虹掠过天际。'
            : '{}'
        };
      },
      stream: async ({ onToken }) => {
        await onToken('# 故事时间｜所在地点\n\n**未时**\n**南离火洲·葬仙坡外围**\n\n赤虹掠过天际。');
        return { content: '# 故事时间｜所在地点\n\n**未时**\n**南离火洲·葬仙坡外围**\n\n赤虹掠过天际。' };
      }
    }
  });

  await request(app, {
    method: 'PUT',
    url: '/api/providers',
    headers: { 'content-type': 'application/json' },
    body: {
      activeProviderId: 'local-img',
      providers: [{
        id: 'local-img',
        kind: 'openai-compatible',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'secret',
        model: 'gpt-4o-mini',
        imageModel: 'gpt-image-1',
        headers: {}
      }]
    }
  });

  const chatRes = await request(app, {
    method: 'POST',
    url: '/api/chat',
    headers: { 'content-type': 'application/json' },
    body: { sessionId: 'main', content: '御舟前进。' }
  });
  const assistantId = chatRes.json().session.messages.find((m) => m.role === 'assistant').id;

  const genRes = await request(app, {
    method: 'POST',
    url: `/api/messages/${encodeURIComponent(assistantId)}/illustration`,
    headers: { 'content-type': 'application/json' },
    body: { sessionId: 'main' }
  });
  assert.equal(genRes.status, 200);
  const url = genRes.json().illustration.url;
  assert.match(url, /^\/api\/character-images\/[a-f0-9]{64}\.png$/);
  assert.equal(genRes.json().illustration.caption, '南离火洲·葬仙坡外围');

  const delRes = await request(app, {
    method: 'DELETE',
    url: `/api/messages/${encodeURIComponent(assistantId)}/illustration`,
    headers: { 'content-type': 'application/json' },
    body: { sessionId: 'main' }
  });
  assert.equal(delRes.status, 200);
  const afterDel = delRes.json().session.messages.find((m) => m.id === assistantId);
  assert.equal(afterDel.sceneIllustration, undefined);
  app.close?.();
});
