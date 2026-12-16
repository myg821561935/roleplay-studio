/**
 * 动态表情立绘匹配与舞台背景交叉切换辅助。
 */
const EXPRESSION_ALIAS_GROUPS = [
  ['joy', 'happy', 'smile', 'laugh', 'delighted', 'cheerful', '喜', '笑', '微笑', '开心', '欣喜'],
  ['anger', 'angry', 'mad', 'furious', '怒', '恼', '冷笑', '愤怒'],
  ['sadness', 'sad', 'cry', 'tears', 'grief', '哀', '悲', '哭', '落泪', '黯然'],
  ['shy', 'blush', 'embarrassed', 'flustered', '羞', '脸红', '害羞'],
  ['surprise', 'surprised', 'shock', 'astonished', '惊', '震惊', '愕然'],
  ['fear', 'scared', 'afraid', 'panic', '惧', '怕', '害怕', '惊恐'],
  ['serious', 'calm', 'cold', 'stern', '严肃', '凝重', '沉声'],
  ['neutral', 'default', 'normal', 'idle', '平静', '淡然']
];

export function resolveCharacterExpressionUrl(character, emotion = '', urlPattern = /^\/api\/character-images\/[a-f0-9]{64}\.(png|jpg|webp|gif)$/) {
  const expressions = character?.expressions;
  if (!expressions || typeof expressions !== 'object' || !emotion) return '';
  const target = String(emotion).trim().toLowerCase();
  if (!target) return '';

  const readSafeUrl = (entry) => {
    const url = String(entry?.url || '').trim();
    return urlPattern.test(url) ? url : '';
  };

  if (expressions[target]) {
    const direct = readSafeUrl(expressions[target]);
    if (direct) return direct;
  }

  const group = EXPRESSION_ALIAS_GROUPS.find((aliases) => aliases.some((alias) => target === alias || target.includes(alias)));
  const candidates = group || [target];
  for (const [key, entry] of Object.entries(expressions)) {
    const normalizedKey = String(key || '').trim().toLowerCase();
    if (candidates.some((alias) => normalizedKey === alias || normalizedKey.includes(alias))) {
      const matched = readSafeUrl(entry);
      if (matched) return matched;
    }
  }
  return '';
}

export function collectCardStagePresets(characterCard = {}) {
  const presets = [];
  const backgrounds = Array.isArray(characterCard?.extensions?.stageBackgrounds)
    ? characterCard.extensions.stageBackgrounds
    : [];
  backgrounds.forEach((bg) => {
    if (bg?.url) {
      presets.push({
        label: `场景 · ${bg.name || '舞台'}`,
        url: bg.url,
        fit: 'cover',
        source: 'character-stage'
      });
    }
  });
  const expressions = characterCard?.expressions && typeof characterCard.expressions === 'object'
    ? Object.entries(characterCard.expressions).slice(0, 12)
    : [];
  expressions.forEach(([emotion, img]) => {
    if (img?.url) {
      presets.push({
        label: `表情 · ${emotion}`,
        url: img.url,
        fit: 'portrait',
        source: 'character-portrait'
      });
    }
  });
  return presets;
}

export function syncStageExpressionPortrait({ state = {}, applyBackgroundImage = () => {} } = {}) {
  const settings = state.session?.settings || {};
  const fit = settings.backgroundFit || 'cover';
  const source = settings.backgroundSource || '';
  if (fit !== 'portrait' && source !== 'character-portrait') return '';

  const messages = Array.isArray(state.session?.messages) ? state.session.messages : [];
  const latestAssistant = [...messages].reverse().find((m) => m?.role === 'assistant' && !m.excluded);
  const emotion = String(latestAssistant?.emotion || '').trim();
  const card = state.session?.config?.characterCard || state.config?.characterCard || {};
  if (!emotion) return '';

  const targetUrl = resolveCharacterExpressionUrl(card, emotion);
  if (!targetUrl) return '';
  applyBackgroundImage(targetUrl, 'portrait');
  return targetUrl;
}
