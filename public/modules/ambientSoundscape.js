const STORAGE_KEY = 'lra-pref-soundscape-mode';

export const SPEAKER_VOICE_POOL = Object.freeze(['nova', 'shimmer', 'echo', 'fable', 'onyx', 'alloy']);

export function pickVoiceForSpeaker(speaker = '', fallback = 'alloy') {
  const clean = String(speaker || '').trim();
  if (!clean) return fallback;
  let hash = 0;
  for (const ch of clean) {
    hash = ((hash * 31) + Number(ch.codePointAt(0) || 0)) >>> 0;
  }
  return SPEAKER_VOICE_POOL[hash % SPEAKER_VOICE_POOL.length] || fallback;
}

export function resolveAmbientSoundscapeMood({ mode = 'auto', sceneText = '', theme = '' } = {}) {
  const explicit = String(mode || 'auto').trim();
  if (explicit !== 'auto' && ['rain', 'hearth', 'wind', 'zen'].includes(explicit)) {
    return explicit;
  }
  const text = String(sceneText || '');
  if (/(?:雨|暴雨|细雨|雨夜|雨幕|烟雨)/u.test(text)) return 'rain';
  if (/(?:火|焰|炉|烛|篝火|熔岩|暖阁|客栈|火洲)/u.test(text)) return 'hearth';
  if (/(?:风|雪|山|关隘|北冥|荒漠|孤峰|灵舟)/u.test(text)) return 'wind';
  if (String(theme || '') === 'soft' || String(theme || '') === 'eye-care') return 'zen';
  return 'zen';
}

export function createAmbientSoundscapeController({
  state = {},
  documentObject = globalThis.document,
  windowObject = globalThis.window,
  storage = globalThis.localStorage
} = {}) {
  let active = false;
  let mode = readPref(storage, STORAGE_KEY, 'auto');
  let audioCtx = null;
  let masterGain = null;
  let activeSources = [];
  let bound = false;

  function resolveCurrentMood() {
    const messages = Array.isArray(state.session?.messages) ? state.session.messages : [];
    const sceneText = messages.slice(-3).map((m) => m?.content || '').join('\n');
    const theme = documentObject.documentElement?.getAttribute?.('data-theme') || '';
    return resolveAmbientSoundscapeMood({ mode, sceneText, theme });
  }

  function stopNodes() {
    activeSources.forEach((node) => {
      try { node.stop?.(); } catch {}
      try { node.disconnect?.(); } catch {}
    });
    activeSources = [];
  }

  function startAudioGraph(mood) {
    const AudioCtor = windowObject?.AudioContext || windowObject?.webkitAudioContext;
    if (typeof AudioCtor !== 'function') return false;
    if (!audioCtx) {
      audioCtx = new AudioCtor();
      masterGain = audioCtx.createGain();
      masterGain.gain.value = 0.0001;
      masterGain.connect(audioCtx.destination);
    }
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume?.();
    }

    stopNodes();
    const bufferSize = audioCtx.sampleRate * 2;
    const noiseBuffer = audioCtx.createBuffer(1, bufferSize, audioCtx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    let lastOut = 0;
    for (let i = 0; i < bufferSize; i += 1) {
      const white = Math.random() * 2 - 1;
      lastOut = (lastOut + (0.02 * white)) / 1.02;
      data[i] = mood === 'rain' ? white * 0.35 : lastOut * 2.2;
    }

    const noise = audioCtx.createBufferSource();
    noise.buffer = noiseBuffer;
    noise.loop = true;

    const filter = audioCtx.createBiquadFilter();
    if (mood === 'rain') {
      filter.type = 'bandpass';
      filter.frequency.value = 1150;
      filter.Q.value = 0.65;
    } else if (mood === 'hearth') {
      filter.type = 'lowpass';
      filter.frequency.value = 340;
    } else if (mood === 'wind') {
      filter.type = 'bandpass';
      filter.frequency.value = 520;
      filter.Q.value = 1.6;
      const lfo = audioCtx.createOscillator();
      const lfoGain = audioCtx.createGain();
      lfo.frequency.value = 0.14;
      lfoGain.gain.value = 180;
      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);
      lfo.start();
      activeSources.push(lfo, lfoGain);
    } else {
      filter.type = 'lowpass';
      filter.frequency.value = 260;
    }

    const bedGain = audioCtx.createGain();
    bedGain.gain.value = mood === 'zen' ? 0.16 : 0.45;
    noise.connect(filter);
    filter.connect(bedGain);
    bedGain.connect(masterGain);
    noise.start();
    activeSources.push(noise, filter, bedGain);

    if (mood === 'zen') {
      const oscA = audioCtx.createOscillator();
      const oscB = audioCtx.createOscillator();
      const droneGain = audioCtx.createGain();
      oscA.type = 'sine';
      oscB.type = 'sine';
      oscA.frequency.value = 196;
      oscB.frequency.value = 293.66;
      droneGain.gain.value = 0.06;
      oscA.connect(droneGain);
      oscB.connect(droneGain);
      droneGain.connect(masterGain);
      oscA.start();
      oscB.start();
      activeSources.push(oscA, oscB, droneGain);
    }

    const now = audioCtx.currentTime;
    masterGain.gain.cancelScheduledValues(now);
    masterGain.gain.setValueAtTime(Math.max(0.0001, masterGain.gain.value), now);
    masterGain.gain.linearRampToValueAtTime(0.045, now + 0.6);
    return true;
  }

  function setEnabled(nextActive) {
    active = Boolean(nextActive);
    if (active) {
      const started = startAudioGraph(resolveCurrentMood());
      if (!started) active = false;
    } else if (masterGain && audioCtx) {
      const now = audioCtx.currentTime;
      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.linearRampToValueAtTime(0.0001, now + 0.35);
      globalThis.setTimeout?.(() => {
        if (!active) stopNodes();
      }, 400);
    }
    syncUi();
  }

  function syncUi() {
    const toggleBtn = documentObject.getElementById?.('ambient-sound-toggle');
    const selectEl = documentObject.getElementById?.('ambient-sound-select');
    if (toggleBtn) {
      toggleBtn.classList?.toggle?.('active', active);
      toggleBtn.setAttribute?.('aria-pressed', String(active));
      toggleBtn.textContent = active ? '🔊 音景中' : '🎵 音景';
    }
    if (selectEl && selectEl.value !== mode) selectEl.value = mode;
  }

  function bind() {
    if (bound) return;
    bound = true;
    syncUi();
    documentObject.getElementById?.('ambient-sound-toggle')?.addEventListener?.('click', () => {
      setEnabled(!active);
    });
    documentObject.getElementById?.('ambient-sound-select')?.addEventListener?.('change', (event) => {
      mode = String(event?.target?.value || 'auto');
      try { storage?.setItem?.(STORAGE_KEY, mode); } catch {}
      if (active) startAudioGraph(resolveCurrentMood());
    });
  }

  function sync() {
    syncUi();
    if (active) startAudioGraph(resolveCurrentMood());
  }

  return { bind, sync, setEnabled, isActive: () => active, resolveCurrentMood };
}

function readPref(storage, key, fallback) {
  try { return String(storage?.getItem?.(key) || fallback); }
  catch { return fallback; }
}
