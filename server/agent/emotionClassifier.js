/**
 * 轻量化回合情绪分类与角色差分立绘键名映射器（零额外 LLM 调用）。
 */
export const EMOTION_ALIASES = Object.freeze({
  joy: ['joy', 'happy', 'smile', 'laugh', 'delighted', 'cheerful', 'grin', '喜', '笑', '微笑', '开心', '欣喜', '愉悦', '轻笑'],
  anger: ['anger', 'angry', 'mad', 'furious', 'annoyed', 'glare', '怒', '恼', '愤怒', '冷笑', '怒意', '愠怒', '厉声'],
  sadness: ['sadness', 'sad', 'cry', 'tears', 'grief', 'sorrow', 'depressed', '哀', '悲', '哭', '落泪', '黯然', '悲伤', '哽咽'],
  shy: ['shy', 'blush', 'embarrassed', 'flustered', 'bashful', '羞', '脸红', '害羞', '绯红', '耳根微红', '羞涩'],
  surprise: ['surprise', 'surprised', 'shock', 'shocked', 'astonished', 'amazed', '惊', '震惊', '愕然', '吃惊', '瞳孔微缩', '一怔'],
  fear: ['fear', 'scared', 'afraid', 'panic', 'terrified', 'nervous', '惧', '怕', '害怕', '惊恐', '颤抖', '战栗'],
  serious: ['serious', 'calm', 'cold', 'stern', 'focused', 'think', '严肃', '凝重', '冷静', '沉声', '冷峻', '沉思'],
  neutral: ['neutral', 'default', 'normal', 'idle', '平常', '平静', '淡然', '常态']
});

const EMOTION_PATTERNS = [
  ['shy', /脸颊泛红|耳根微红|脸一红|羞涩|羞赧|害羞|羞怯|不好意思/u],
  ['anger', /怒声|厉声|冷哼|咬牙切齿|拍案|怒火|愠怒|怒目|烦躁|斥道/u],
  ['sadness', /眼眶泛红|泪水|落泪|泣声|黯然|悲伤|凄然|哽咽|叹息|垂眸低落/u],
  ['surprise', /瞳孔微缩|愕然|一怔|惊呼|吃惊|震惊|倒吸一口凉气|不敢置信/u],
  ['fear', /浑身一颤|颤抖|脸色苍白|惊慌|恐惧|胆寒|发抖/u],
  ['joy', /眉眼弯弯|展颜一笑|忍俊不禁|笑出声|开怀|欢喜|欣喜|嘴角微扬|笑意/u],
  ['serious', /神色凝重|沉声|严肃|冷峻|皱紧眉头|正色道|目光一沉/u]
];

export function normalizeEmotionKey(value) {
  return String(value || '').trim().toLowerCase();
}

export function resolveEmotionFamily(rawEmotion) {
  const key = normalizeEmotionKey(rawEmotion);
  if (!key) return '';
  for (const [family, aliases] of Object.entries(EMOTION_ALIASES)) {
    if (family === key || aliases.some((alias) => key === alias || key.includes(alias))) {
      return family;
    }
  }
  return key;
}

export function resolveMatchingExpressionKey(rawEmotion, availableExpressions = {}) {
  const keys = Object.keys(availableExpressions || {});
  if (!keys.length) return '';
  const target = normalizeEmotionKey(rawEmotion);
  if (!target) return '';
  const direct = keys.find((k) => normalizeEmotionKey(k) === target);
  if (direct) return direct;

  const targetFamily = resolveEmotionFamily(target);
  if (!targetFamily) return '';
  const familyAliases = EMOTION_ALIASES[targetFamily] || [targetFamily];
  return keys.find((k) => {
    const normalized = normalizeEmotionKey(k);
    return normalized === targetFamily || familyAliases.some((alias) => normalized === alias || normalized.includes(alias));
  }) || '';
}

export function inferSpeakerEmotion({ content = '', speaker = '', availableExpressions = {} } = {}) {
  const source = String(content || '').trim();
  if (!source) return '';
  const tail = source.slice(-800);
  const focus = speaker && tail.includes(speaker)
    ? tail.slice(Math.max(0, tail.lastIndexOf(speaker) - 80))
    : tail;

  const expressionKeys = Object.keys(availableExpressions || {});
  let detected = '';
  for (const [family, pattern] of EMOTION_PATTERNS) {
    if (pattern.test(focus) || pattern.test(tail)) {
      detected = family;
      break;
    }
  }
  if (!detected && expressionKeys.length) {
    for (const key of expressionKeys) {
      if (key.length >= 2 && focus.toLowerCase().includes(key.toLowerCase())) {
        return key;
      }
    }
  }
  if (!detected) return '';
  if (expressionKeys.length) {
    return resolveMatchingExpressionKey(detected, availableExpressions) || detected;
  }
  return detected;
}
