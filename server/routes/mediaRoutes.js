import { writeJson } from '../lib/http.js';
import {
  resolveAndValidateProxyTarget,
  resolveSafeProxyImageMime
} from '../lib/networkSecurity.js';
import {
  ApiError,
  getHeader,
  isAllowedOrigin,
  readRequestJson,
  validateMutatingRequest
} from './http.js';
import { getApiSession, withApiSessionLock } from './sessionRouteHelpers.js';
import { withRuleSystem } from './contentPackRoutes.js';

export async function handleMediaRoutes({
  req,
  res,
  url,
  assetService,
  configService,
  sessionService = null,
  fetchImpl,
  dnsLookup
}) {
  if (req.method === 'GET' && url.pathname === '/api/proxy-image') {
    if (!isAllowedOrigin(req)) {
      throw new ApiError(403, 'FORBIDDEN_ORIGIN');
    }
    const targetUrl = url.searchParams.get('url');
    const parsedTarget = await resolveAndValidateProxyTarget(targetUrl, { dnsLookup });
    const proxyResponse = await fetchImpl(parsedTarget.toString(), {
      redirect: 'manual',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Referer': `${parsedTarget.protocol}//${parsedTarget.host}/`
      }
    });
    // 禁止跟随重定向，防止 302 跳转到内网地址绕过 SSRF 校验
    if (proxyResponse.status >= 300 && proxyResponse.status < 400) {
      throw new ApiError(400, 'PROXY_REDIRECT_NOT_ALLOWED');
    }
    if (!proxyResponse.ok) {
      throw new ApiError(proxyResponse.status, 'PROXY_FAILED');
    }
    const arrayBuffer = await proxyResponse.arrayBuffer();
    if (arrayBuffer.byteLength > 20 * 1024 * 1024) {
      throw new ApiError(413, 'PROXY_RESPONSE_TOO_LARGE');
    }
    const buffer = Buffer.from(arrayBuffer);
    const safeMime = resolveSafeProxyImageMime(proxyResponse.headers.get('content-type'), buffer);
    res.writeHead(200, {
      'Content-Type': safeMime,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'public, max-age=86400'
    });
    res.end(buffer);
    return true;
  }

  const characterImageRoute = url.pathname.match(/^\/api\/character-images\/([a-f0-9]{64})\.(png|jpg|webp|gif)$/);
  if (characterImageRoute && req.method === 'GET') {
    const [, assetId, ext] = characterImageRoute;
    const image = typeof assetService.readCharacterImage === 'function'
      ? await assetService.readCharacterImage(assetId, ext)
      : await assetService.readCharacterPortrait(assetId);
    if (!image) throw new ApiError(404, 'CHARACTER_IMAGE_NOT_FOUND');
    const mimeByExt = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
    res.writeHead(200, {
      'content-type': mimeByExt[ext] || 'image/png',
      'X-Content-Type-Options': 'nosniff',
      'content-length': image.length,
      'cache-control': 'public, max-age=31536000, immutable'
    });
    res.end(image);
    return true;
  }

  if (req.method === 'GET' && url.pathname === '/api/assets') {
    const assets = await assetService.listAssets();
    writeJson(res, 200, { assets });
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/image/generate') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const config = await configService.getAll();
    const providers = Array.isArray(config.providers?.providers) ? config.providers.providers : [];
    const providerId = String(body.providerId || '').trim();
    const provider = providerId
      ? providers.find((p) => p.id === providerId)
      : providers.find((p) => p.id === config.providers?.activeProviderId) || providers[0];
    if (!provider) throw new ApiError(400, 'NO_PROVIDER_AVAILABLE');
    const { generateImage } = await import('../agent/imageClient.js');
    const result = await generateImage({
      provider,
      prompt: String(body.prompt || '').trim(),
      size: String(body.size || '1024x1024'),
      fetchImpl: fetchImpl || globalThis.fetch
    });
    writeJson(res, 200, result);
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/voice/tts') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const config = await configService.getAll();
    const providers = Array.isArray(config.providers?.providers) ? config.providers.providers : [];
    const providerId = String(body.providerId || '').trim();
    const provider = providerId
      ? providers.find((p) => p.id === providerId)
      : providers.find((p) => p.id === config.providers?.activeProviderId) || providers[0];
    if (!provider) throw new ApiError(400, 'NO_PROVIDER_AVAILABLE');
    const { synthesizeSpeech } = await import('../agent/voiceClient.js');
    const result = await synthesizeSpeech({
      provider,
      text: String(body.text || ''),
      voice: String(body.voice || 'alloy'),
      format: String(body.format || 'mp3'),
      emotion: String(body.emotion || ''),
      speed: body.speed !== undefined ? Number(body.speed) : null,
      fetchImpl: fetchImpl || globalThis.fetch
    });
    const contentType = result.format === 'wav' ? 'audio/wav' : (result.format === 'opus' ? 'audio/ogg' : 'audio/mpeg');
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': result.audio.byteLength
    });
    res.end(Buffer.from(result.audio));
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/voice/stt') {
    if (!isAllowedOrigin(req)) {
      throw new ApiError(403, 'FORBIDDEN_ORIGIN');
    }
    const { audio, filename, format, language, providerId } = await readMultipartAudio(req);
    const config = await configService.getAll();
    const providers = Array.isArray(config.providers?.providers) ? config.providers.providers : [];
    const provider = providerId
      ? providers.find((p) => p.id === providerId)
      : providers.find((p) => p.id === config.providers?.activeProviderId) || providers[0];
    if (!provider) throw new ApiError(400, 'NO_PROVIDER_AVAILABLE');
    const { transcribeSpeech } = await import('../agent/voiceClient.js');
    const result = await transcribeSpeech({
      provider,
      audio,
      filename,
      format,
      language,
      fetchImpl: fetchImpl || globalThis.fetch
    });
    writeJson(res, 200, { text: result.text });
    return true;
  }

  const illustrationMatch = url.pathname.match(/^\/api\/messages\/([^/]+)\/illustration$/);
  if (illustrationMatch && sessionService && (req.method === 'POST' || req.method === 'DELETE')) {
    validateMutatingRequest(req);
    const messageId = decodeURIComponent(illustrationMatch[1]);
    const body = req.method === 'DELETE' ? {} : await readRequestJson(req);
    const sessionId = String(body.sessionId || url.searchParams.get('sessionId') || 'main').trim();

    if (req.method === 'DELETE') {
      const saved = await withApiSessionLock(sessionService, sessionId, async () => {
        const session = await getApiSession(sessionService, sessionId, { hydrateKnowledgeGraph: false });
        const target = (Array.isArray(session.messages) ? session.messages : []).find((m) => m?.id === messageId);
        if (!target) throw new ApiError(404, 'MESSAGE_NOT_FOUND');
        delete target.sceneIllustration;
        await sessionService.saveSession(session);
        return session;
      });
      writeJson(res, 200, { session: withRuleSystem(saved) });
      return true;
    }

    const [config, initialSession] = await Promise.all([
      configService.getAll(),
      getApiSession(sessionService, sessionId, { hydrateKnowledgeGraph: false })
    ]);
    const previewMsg = (Array.isArray(initialSession.messages) ? initialSession.messages : []).find((m) => m?.id === messageId);
    if (!previewMsg) throw new ApiError(404, 'MESSAGE_NOT_FOUND');
    if (previewMsg.role !== 'assistant') throw new ApiError(400, 'MESSAGE_NOT_ASSISTANT');

    const providers = Array.isArray(config.providers?.providers) ? config.providers.providers : [];
    const providerId = String(body.providerId || initialSession.settings?.providerId || '').trim();
    const provider = providerId
      ? providers.find((p) => p.id === providerId)
      : providers.find((p) => p.id === config.providers?.activeProviderId) || providers[0];
    if (!provider) throw new ApiError(400, 'NO_PROVIDER_AVAILABLE');

    const prompt = buildSceneIllustrationPrompt(previewMsg, initialSession, body.prompt);
    const { generateImage } = await import('../agent/imageClient.js');
    const generated = await generateImage({
      provider,
      prompt,
      size: String(body.size || '1024x1024'),
      fetchImpl: fetchImpl || globalThis.fetch
    });
    const localUrl = await persistGeneratedSceneImage({
      generated,
      assetService,
      fetchImpl: fetchImpl || globalThis.fetch,
      dnsLookup
    });
    if (!localUrl) throw new ApiError(502, 'IMAGE_GENERATION_EMPTY');

    const illustration = {
      url: localUrl,
      caption: buildSceneIllustrationCaption(previewMsg),
      prompt,
      createdAt: new Date().toISOString()
    };
    const saved = await withApiSessionLock(sessionService, sessionId, async () => {
      const session = await getApiSession(sessionService, sessionId, { hydrateKnowledgeGraph: false });
      const target = (Array.isArray(session.messages) ? session.messages : []).find((m) => m?.id === messageId);
      if (!target) throw new ApiError(404, 'MESSAGE_NOT_FOUND');
      target.sceneIllustration = illustration;
      await sessionService.saveSession(session);
      return session;
    });
    writeJson(res, 200, { session: withRuleSystem(saved), illustration });
    return true;
  }

  return false;
}

function buildSceneIllustrationPrompt(message, session, customPrompt = '') {
  const custom = String(customPrompt || '').trim();
  if (custom) return custom.slice(0, 1500);
  const card = session?.config?.characterCard || {};
  const visible = String(message?.content || '')
    .replace(/<[^>]+>/gu, ' ')
    .replace(/[#*`>]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 380);
  const cast = String(message?.speaker || card.name || '').trim();
  return `Atmospheric light-novel scene illustration, detailed lighting and composition, no text, no watermark. ${cast ? `Subject: ${cast}. ` : ''}Scene: ${visible}`.slice(0, 1500);
}

function buildSceneIllustrationCaption(message) {
  const content = String(message?.content || '');
  const sceneMatch = content.match(/#\s*(?:故事时间|所在地点)[^\n]*\n+(?:\*\*[^*\n]+\*\*\s*\n+)?\*\*([^*\n]+)\*\*/u);
  if (sceneMatch?.[1]) return sceneMatch[1].trim().slice(0, 48);
  const speaker = String(message?.speaker || '').trim();
  return speaker ? `${speaker} · 本幕绘卷` : '本幕场景绘卷';
}

async function persistGeneratedSceneImage({ generated, assetService, fetchImpl, dnsLookup }) {
  const b64 = String(generated?.b64?.[0] || '').trim();
  if (b64) {
    const saved = await assetService.saveCharacterImageBytes({
      bytes: Buffer.from(b64, 'base64'),
      mimeType: 'image/png',
      ext: 'png'
    }, 'scene-illustration');
    return saved?.url || '';
  }
  const remoteUrl = String(generated?.urls?.[0] || '').trim();
  if (!remoteUrl) return '';
  if (/^\/api\/character-images\/[a-f0-9]{64}\.(?:png|jpg|webp|gif)$/u.test(remoteUrl)) {
    return remoteUrl;
  }
  const parsedTarget = await resolveAndValidateProxyTarget(remoteUrl, { dnsLookup });
  const response = await fetchImpl(parsedTarget.toString(), { redirect: 'manual' });
  if (!response.ok || (response.status >= 300 && response.status < 400)) return '';
  const buffer = Buffer.from(await response.arrayBuffer());
  const mimeType = resolveSafeProxyImageMime(response.headers?.get?.('content-type'), buffer);
  const extMap = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
  const saved = await assetService.saveCharacterImageBytes({
    bytes: buffer,
    mimeType,
    ext: extMap[mimeType] || 'png'
  }, 'scene-illustration');
  return saved?.url || '';
}

async function readMultipartAudio(req) {
  const contentType = getHeader(req, 'content-type');
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  if (!boundaryMatch) {
    throw new ApiError(400, 'INVALID_MULTIPART');
  }
  const boundary = boundaryMatch[1] || boundaryMatch[2];
  const maxBytes = 50 * 1024 * 1024;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      throw new ApiError(413, 'AUDIO_FILE_TOO_LARGE');
    }
    chunks.push(chunk);
  }
  const bodyBuffer = Buffer.concat(chunks);
  const fields = parseMultipart(bodyBuffer, boundary);
  const audioField = fields.find((f) => f.isFile);
  if (!audioField) {
    throw new ApiError(400, 'AUDIO_FILE_MISSING');
  }
  const textField = (name) => fields.find((f) => !f.isFile && f.name === name)?.value || '';
  return {
    audio: audioField.buffer,
    filename: audioField.filename || 'audio.wav',
    format: String(textField('format') || inferAudioFormat(audioField.filename)),
    language: String(textField('language') || ''),
    providerId: String(textField('providerId') || '').trim()
  };
}

function parseMultipart(buffer, boundary) {
  const fields = [];
  const delimiter = Buffer.from(`--${boundary}`);
  let start = 0;
  while (true) {
    const idx = buffer.indexOf(delimiter, start);
    if (idx === -1) break;
    const headerEnd = buffer.indexOf(Buffer.from('\r\n\r\n'), idx + delimiter.length);
    if (headerEnd === -1) break;
    const headersBuf = buffer.slice(idx + delimiter.length + 2, headerEnd).toString('utf8');
    const nextDelimiter = buffer.indexOf(Buffer.from(`\r\n--${boundary}`), headerEnd + 4);
    if (nextDelimiter === -1) break;
    const bodyBuf = buffer.slice(headerEnd + 4, nextDelimiter);
    const isFile = /content-type:/i.test(headersBuf) && /filename=/i.test(headersBuf);
    const nameMatch = /name="([^"]+)"/.exec(headersBuf);
    const filenameMatch = /filename="([^"]+)"/.exec(headersBuf);
    const name = nameMatch ? nameMatch[1] : '';
    if (isFile) {
      fields.push({
        isFile: true,
        name,
        filename: filenameMatch ? filenameMatch[1] : 'audio',
        buffer: bodyBuf
      });
    } else {
      fields.push({
        isFile: false,
        name,
        value: bodyBuf.toString('utf8')
      });
    }
    start = nextDelimiter + 2;
  }
  return fields;
}

function inferAudioFormat(filename) {
  const ext = String(filename || '').toLowerCase().split('.').pop();
  if (ext === 'mp3') return 'mp3';
  if (ext === 'webm') return 'webm';
  if (ext === 'm4a') return 'm4a';
  if (ext === 'ogg') return 'ogg';
  return 'wav';
}
