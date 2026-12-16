import { getCharacterPortraitUrl, getEnabledSpeakerCharacters, resolveSpeakerCharacter } from './characterPresentation.js';
import { resolveCharacterExpressionUrl } from './emotionSprites.js';
import { isSceneBannerSpeakerLabel } from './roleplayResponse.js';

const STORAGE_STAGE_KEY = 'lra-pref-vn-stage';
const STORAGE_PARTICLES_KEY = 'lra-pref-ambient-particles';

const WEATHER_LABELS = Object.freeze({
  embers: '焚天余烬',
  rain: '潇潇夜雨',
  snow: '北冥飞雪',
  cyber: '霓虹星尘',
  fireflies: '古卷流萤'
});

const EMOTION_LABELS = Object.freeze({
  joy: '欣喜',
  happy: '含笑',
  anger: '冷厉',
  angry: '动怒',
  sadness: '黯然',
  sad: '忧伤',
  shy: '微赧',
  surprise: '微惊',
  fear: '警觉',
  serious: '凝重',
  neutral: '平静'
});

export function detectAmbientWeatherPreset(sceneText = '', theme = '') {
  if (String(theme || '') === 'cyber') return 'cyber';
  const text = String(sceneText || '');
  if (/(?:火洲|火山|劫灰|熔岩|赤虹|血海|烈焰|篝火|火星|焦土)/u.test(text)) return 'embers';
  if (/(?:暴雨|细雨|雨夜|雨幕|落雨|雨水|烟雨|湿漉)/u.test(text)) return 'rain';
  if (/(?:风雪|北冥|寒霜|冰原|飞雪|雪夜|大雪|飘雪)/u.test(text)) return 'snow';
  return 'fireflies';
}

export function resolveStageActorFocus({ state = {}, latestMessage = null } = {}) {
  const sessionConfig = state.session?.config || {};
  const mergedConfig = {
    characterCard: sessionConfig.characterCard?.name ? sessionConfig.characterCard : state.config?.characterCard,
    groupMembers: Array.isArray(sessionConfig.groupMembers) && sessionConfig.groupMembers.length
      ? sessionConfig.groupMembers
      : state.config?.groupMembers
  };
  const emotion = String(latestMessage?.emotion || '').trim().toLowerCase();
  const content = String(latestMessage?.content || '');
  const candidateNames = [];

  const msgSpeaker = String(latestMessage?.speaker || '').trim();
  if (msgSpeaker && !isSceneBannerSpeakerLabel(msgSpeaker)) candidateNames.push(msgSpeaker);

  const dialogueMatches = [...content.matchAll(/(?:^|\n)(?:【([^】\n]{1,16})】|([\p{L}\p{N}_·]{1,12})(?:[（(][^）)\n]{1,12}[）)])?[：:])\s*[“「『]/gu)];
  for (let i = dialogueMatches.length - 1; i >= 0; i -= 1) {
    const name = String(dialogueMatches[i][1] || dialogueMatches[i][2] || '').trim();
    if (name && !isSceneBannerSpeakerLabel(name)) candidateNames.push(name);
  }
  const allCharacters = getEnabledSpeakerCharacters(mergedConfig);
  for (const ch of allCharacters) {
    if (ch?.name && content.includes(ch.name)) candidateNames.push(ch.name);
  }
  if (mergedConfig.characterCard?.name) candidateNames.push(mergedConfig.characterCard.name);

  for (const name of [...new Set(candidateNames)]) {
    const character = resolveSpeakerCharacter(mergedConfig, name) || (
      mergedConfig.characterCard?.name === name ? mergedConfig.characterCard : null
    );
    if (!character) continue;
    const exprUrl = resolveCharacterExpressionUrl(character, emotion);
    const portraitUrl = exprUrl || getCharacterPortraitUrl(character, emotion);
    if (!portraitUrl) continue;
    return {
      name: String(character.name || name).trim(),
      roleTitle: String(character.role || '').trim(),
      portraitUrl,
      emotionLabel: EMOTION_LABELS[emotion] || (emotion ? emotion.slice(0, 6) : '')
    };
  }

  for (const ch of allCharacters) {
    const portraitUrl = getCharacterPortraitUrl(ch, emotion);
    if (portraitUrl) {
      return {
        name: String(ch.name || '角色').trim(),
        roleTitle: String(ch.role || '').trim(),
        portraitUrl,
        emotionLabel: EMOTION_LABELS[emotion] || ''
      };
    }
  }
  return null;
}

export function createVnStageOverlayController({
  state = {},
  els = {},
  onInspectCharacters = () => {},
  documentObject = globalThis.document,
  windowObject = globalThis.window,
  storage = globalThis.localStorage
} = {}) {
  let stageEnabled = readBoolPref(storage, STORAGE_STAGE_KEY, true);
  let particlesEnabled = readBoolPref(storage, STORAGE_PARTICLES_KEY, true);
  let stageEl = null;
  let canvasEl = null;
  let animFrameId = 0;
  let currentWeather = 'fireflies';
  let particles = [];
  let bound = false;

  function ensureNodes() {
    const workspace = els.workspace || documentObject.querySelector?.('.workspace');
    if (!workspace || typeof documentObject?.createElement !== 'function') return false;
    if (!canvasEl) {
      canvasEl = documentObject.createElement('canvas');
      canvasEl.className = 'ambient-weather-canvas';
      canvasEl.setAttribute?.('aria-hidden', 'true');
      workspace.prepend?.(canvasEl);
    }
    if (!stageEl) {
      stageEl = documentObject.createElement('aside');
      stageEl.className = 'vn-character-stage';
      stageEl.setAttribute?.('aria-label', '角色立绘舞台');
      stageEl.hidden = true;
      stageEl.addEventListener?.('click', () => onInspectCharacters());
      workspace.append?.(stageEl);
    }
    return true;
  }

  function syncStageCharacter() {
    if (!ensureNodes() || !stageEl) return;
    if (!stageEnabled) {
      stageEl.hidden = true;
      return;
    }
    const messages = Array.isArray(state.session?.messages) ? state.session.messages : [];
    const latestAssistant = [...messages].reverse().find((m) => m?.role === 'assistant' && !m.excluded) || null;
    const focus = resolveStageActorFocus({ state, latestMessage: latestAssistant });
    if (!focus?.portraitUrl) {
      stageEl.hidden = true;
      return;
    }
    stageEl.hidden = false;
    stageEl.dataset.actorName = focus.name;
    stageEl.innerHTML = '';

    const frame = documentObject.createElement('div');
    frame.className = 'vn-stage-frame';
    const img = documentObject.createElement('img');
    img.className = 'vn-stage-portrait';
    img.src = focus.portraitUrl;
    img.alt = `${focus.name}立绘`;
    img.loading = 'lazy';
    img.decoding = 'async';

    const caption = documentObject.createElement('div');
    caption.className = 'vn-stage-caption';
    const nameEl = documentObject.createElement('strong');
    nameEl.textContent = focus.name;
    caption.append(nameEl);
    if (focus.emotionLabel || focus.roleTitle) {
      const sub = documentObject.createElement('span');
      sub.textContent = focus.emotionLabel || focus.roleTitle;
      caption.append(sub);
    }

    frame.append(img, caption);
    stageEl.append(frame);
  }

  function syncParticles() {
    if (!ensureNodes() || !canvasEl) return;
    const messages = Array.isArray(state.session?.messages) ? state.session.messages : [];
    const recentText = messages.slice(-3).map((m) => m?.content || '').join('\n');
    const theme = documentObject.documentElement?.getAttribute?.('data-theme') || '';
    const nextWeather = detectAmbientWeatherPreset(recentText, theme);
    if (nextWeather !== currentWeather || !particles.length) {
      currentWeather = nextWeather;
      particles = buildParticles(nextWeather);
    }
    canvasEl.dataset.weather = currentWeather;
    canvasEl.dataset.weatherLabel = WEATHER_LABELS[currentWeather] || '';
    const reduced = Boolean(windowObject?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    const shouldAnimate = particlesEnabled && !reduced && !documentObject.hidden;
    canvasEl.hidden = !particlesEnabled;
    if (shouldAnimate) startAnimation();
    else stopAnimation();
  }

  function startAnimation() {
    if (animFrameId || typeof windowObject?.requestAnimationFrame !== 'function') return;
    const step = () => {
      animFrameId = 0;
      if (!particlesEnabled || documentObject.hidden || !canvasEl) return;
      renderParticleFrame(canvasEl, particles, currentWeather);
      animFrameId = windowObject.requestAnimationFrame(step);
    };
    animFrameId = windowObject.requestAnimationFrame(step);
  }

  function stopAnimation() {
    if (animFrameId && typeof windowObject?.cancelAnimationFrame === 'function') {
      windowObject.cancelAnimationFrame(animFrameId);
    }
    animFrameId = 0;
  }

  function syncToggleButtons() {
    const stageBtn = documentObject.getElementById?.('toggle-vn-stage');
    if (stageBtn) {
      stageBtn.classList?.toggle?.('active', stageEnabled);
      stageBtn.setAttribute?.('aria-pressed', String(stageEnabled));
    }
    const particleBtn = documentObject.getElementById?.('toggle-ambient-particles');
    if (particleBtn) {
      particleBtn.classList?.toggle?.('active', particlesEnabled);
      particleBtn.setAttribute?.('aria-pressed', String(particlesEnabled));
    }
  }

  function bind() {
    if (bound) return;
    bound = true;
    ensureNodes();
    syncToggleButtons();

    documentObject.getElementById?.('toggle-vn-stage')?.addEventListener?.('click', () => {
      stageEnabled = !stageEnabled;
      writeBoolPref(storage, STORAGE_STAGE_KEY, stageEnabled);
      syncToggleButtons();
      syncStageCharacter();
    });

    documentObject.getElementById?.('toggle-ambient-particles')?.addEventListener?.('click', () => {
      particlesEnabled = !particlesEnabled;
      writeBoolPref(storage, STORAGE_PARTICLES_KEY, particlesEnabled);
      syncToggleButtons();
      syncParticles();
    });

    documentObject.addEventListener?.('visibilitychange', syncParticles);
    windowObject?.addEventListener?.('resize', () => {
      if (canvasEl && canvasEl.width !== undefined) {
        canvasEl.width = canvasEl.clientWidth || windowObject.innerWidth || 1280;
        canvasEl.height = canvasEl.clientHeight || windowObject.innerHeight || 800;
      }
    });
  }

  function sync() {
    syncToggleButtons();
    syncStageCharacter();
    syncParticles();
  }

  return { bind, sync, syncStageCharacter, syncParticles };
}

function buildParticles(weather) {
  const count = weather === 'rain' ? 36 : 26;
  return Array.from({ length: count }, () => ({
    x: Math.random(),
    y: Math.random(),
    size: weather === 'rain' ? 1.2 : (1.4 + Math.random() * 2.2),
    speed: 0.4 + Math.random() * 0.8,
    drift: (Math.random() - 0.5) * 0.6,
    phase: Math.random() * Math.PI * 2
  }));
}

function renderParticleFrame(canvas, particles, weather) {
  const width = canvas.clientWidth || 1280;
  const height = canvas.clientHeight || 800;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext?.('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, width, height);

  const colorMap = {
    embers: 'rgba(232, 120, 62, 0.55)',
    rain: 'rgba(182, 206, 224, 0.34)',
    snow: 'rgba(236, 242, 250, 0.52)',
    cyber: 'rgba(92, 212, 255, 0.5)',
    fireflies: 'rgba(222, 182, 98, 0.5)'
  };
  ctx.fillStyle = colorMap[weather] || colorMap.fireflies;
  ctx.strokeStyle = colorMap[weather] || colorMap.fireflies;

  for (const p of particles) {
    p.phase += 0.025;
    if (weather === 'embers') {
      p.y -= 0.0014 * p.speed;
      p.x += Math.sin(p.phase) * 0.0007;
      if (p.y < -0.04) { p.y = 1.04; p.x = Math.random(); }
    } else if (weather === 'rain') {
      p.y += 0.011 * p.speed;
      p.x += 0.0018;
      if (p.y > 1.04) { p.y = -0.04; p.x = Math.random(); }
    } else if (weather === 'snow') {
      p.y += 0.0016 * p.speed;
      p.x += Math.sin(p.phase) * 0.0008;
      if (p.y > 1.04) { p.y = -0.04; p.x = Math.random(); }
    } else {
      p.y += Math.sin(p.phase) * 0.00045;
      p.x += Math.cos(p.phase * 0.8) * 0.00045 + p.drift * 0.0002;
      if (p.x < 0) p.x = 1;
      if (p.x > 1) p.x = 0;
    }

    const px = p.x * width;
    const py = p.y * height;
    if (weather === 'rain') {
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + 2.5, py + 12 * p.speed);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(px, py, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function readBoolPref(storage, key, fallback) {
  try {
    const raw = storage?.getItem?.(key);
    if (raw === null || raw === undefined) return fallback;
    return raw !== 'false';
  } catch {
    return fallback;
  }
}

function writeBoolPref(storage, key, value) {
  try { storage?.setItem?.(key, String(Boolean(value))); } catch {}
}
