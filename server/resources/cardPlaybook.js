const BLOCKED_PLAYBOOK_PREFIX = /^(?:推荐|搭配|使用|适用|建议|配套|作者|模型|本|此|该|任意|通用|酒馆|提示词|默认|原版|附带)?预设$/u;

export function emptyCardPlaybook() {
  return {
    recommendedModel: '',
    recommendedPresetNames: [],
    preferredPromptIds: [],
    preferredWorldBookIds: [],
    discordUrl: '',
    playNotes: ''
  };
}

export function normalizeCardPlaybook(input = {}, fallback = null) {
  const base = fallback && typeof fallback === 'object' ? normalizeRawPlaybook(fallback) : emptyCardPlaybook();
  if (!input || typeof input !== 'object' || Array.isArray(input)) return base;
  const normalized = normalizeRawPlaybook(input);
  return {
    recommendedModel: input.recommendedModel !== undefined ? normalized.recommendedModel : base.recommendedModel,
    recommendedPresetNames: input.recommendedPresetNames !== undefined ? normalized.recommendedPresetNames : base.recommendedPresetNames,
    preferredPromptIds: input.preferredPromptIds !== undefined ? normalized.preferredPromptIds : base.preferredPromptIds,
    preferredWorldBookIds: input.preferredWorldBookIds !== undefined ? normalized.preferredWorldBookIds : base.preferredWorldBookIds,
    discordUrl: input.discordUrl !== undefined ? normalized.discordUrl : base.discordUrl,
    playNotes: input.playNotes !== undefined ? normalized.playNotes : base.playNotes
  };
}

function normalizeRawPlaybook(input = {}) {
  const discordRaw = String(input.discordUrl || '').trim().slice(0, 300);
  const discordUrl = /^https?:\/\//i.test(discordRaw) ? discordRaw : '';
  return {
    recommendedModel: String(input.recommendedModel || '').trim().slice(0, 80),
    recommendedPresetNames: uniqueCleanList(input.recommendedPresetNames, 12, 48),
    preferredPromptIds: uniqueCleanList(input.preferredPromptIds, 16, 120),
    preferredWorldBookIds: uniqueCleanList(input.preferredWorldBookIds, 16, 120),
    discordUrl,
    playNotes: String(input.playNotes || '').trim().slice(0, 2000)
  };
}

export function extractPlaybookFromText(rawText = '') {
  const text = String(rawText || '').replace(/\r\n?/g, '\n').trim();
  if (!text) return emptyCardPlaybook();

  const recommendedModel = extractModelRecommendation(text);
  const recommendedPresetNames = extractPresetRecommendations(text);
  const urlMatch = text.match(/https?:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/channels\/[^\s)）>]+/i);
  return normalizeRawPlaybook({
    recommendedModel,
    recommendedPresetNames,
    discordUrl: urlMatch ? urlMatch[0] : '',
    playNotes: text
  });
}

export function mergeCardPlaybooks(existing = {}, incoming = {}) {
  const left = normalizeRawPlaybook(existing);
  const right = normalizeRawPlaybook(incoming);
  return {
    recommendedModel: left.recommendedModel || right.recommendedModel,
    recommendedPresetNames: uniqueCleanList([...left.recommendedPresetNames, ...right.recommendedPresetNames], 12, 48),
    preferredPromptIds: uniqueCleanList([...left.preferredPromptIds, ...right.preferredPromptIds], 16, 120),
    preferredWorldBookIds: uniqueCleanList([...left.preferredWorldBookIds, ...right.preferredWorldBookIds], 16, 120),
    discordUrl: left.discordUrl || right.discordUrl,
    playNotes: left.playNotes || right.playNotes
  };
}

export function extractCharacterCreatorNotes(payload = {}) {
  if (!payload || typeof payload !== 'object') return '';
  return String(
    payload.creatorNotes
    || payload.creator_notes
    || payload.creatorcomment
    || payload.data?.creator_notes
    || ''
  ).trim();
}

export function resolveEffectivePlaybook(resource = {}) {
  const stored = resource?.playbook && typeof resource.playbook === 'object'
    ? normalizeRawPlaybook(resource.playbook)
    : null;
  if (stored && hasPlaybookContent(stored)) return stored;
  const notes = extractCharacterCreatorNotes(resource?.payload);
  return notes ? extractPlaybookFromText(notes) : (stored || emptyCardPlaybook());
}

export function hasPlaybookContent(playbook = {}) {
  return Boolean(
    playbook.recommendedModel
    || playbook.recommendedPresetNames?.length
    || playbook.preferredPromptIds?.length
    || playbook.preferredWorldBookIds?.length
    || playbook.discordUrl
    || playbook.playNotes
  );
}

export function matchPlaybookPresets(playbook = {}, resources = []) {
  const normalized = normalizeRawPlaybook(playbook);
  const promptResources = (Array.isArray(resources) ? resources : []).filter((item) => (
    item && (item.kind === 'prompt' || item.kind === 'prompt-bundle' || item.resourceKind === 'prompt-bundle')
  ));
  const promptById = new Map(promptResources.map((item) => [String(item.id || ''), item]));
  const boundIds = new Set(normalized.preferredPromptIds);
  const boundPrompts = normalized.preferredPromptIds
    .map((id) => promptById.get(id))
    .filter(Boolean);

  const matchedById = new Map();
  const missingPresetNames = [];
  for (const name of normalized.recommendedPresetNames) {
    const core = normalizePresetMatchKey(name);
    if (!core || core.length < 2) continue;
    const hit = promptResources.find((item) => presetTitleMatches(item?.title || item?.name || '', core));
    if (hit) {
      if (!boundIds.has(hit.id)) matchedById.set(hit.id, hit);
    } else {
      missingPresetNames.push(name);
    }
  }

  return {
    boundPrompts,
    matchedPrompts: [...matchedById.values()],
    missingPresetNames
  };
}

function extractModelRecommendation(text) {
  const hakimi = text.match(/哈基米\s*(\d+(?:\.\d+)*)?/iu);
  if (hakimi) return `Gemini${hakimi[1] ? ` ${hakimi[1]}` : ''}`;

  const claudeZh = text.match(/克劳德\s*(\d+(?:\.\d+)*[A-Za-z-]*)?/iu);
  if (claudeZh) return `Claude${claudeZh[1] ? ` ${claudeZh[1]}` : ''}`;

  const explicit = text.match(/\b(Gemini(?:\s*\d+(?:\.\d+)*)?(?:\s*(?:Pro|Flash))?|Claude(?:\s*\d+(?:\.\d+)*)?(?:\s*(?:Sonnet|Opus|Haiku))?|DeepSeek(?:[\s-]*[VR]?\d+(?:\.\d+)*)?|GPT-[\w.-]+|GLM-[\w.-]+|Grok[\s-]*[\d.]*)\b/i);
  if (explicit) return explicit[1].replace(/\s+/g, ' ').trim();
  return '';
}

function extractPresetRecommendations(text) {
  const found = [];
  const pushCandidate = (raw) => {
    const clean = String(raw || '')
      .replace(/^[\s《「【("']+|[\s》」】)"'模型]+$/gu, '')
      .replace(/^.*?(?:推荐(?:搭配|使用|用)?|建议(?:搭配|使用|用)?|搭配(?:使用)?|适用(?:于)?|配套|首选|绑定|挂载|可用|自用|改用|使用|或者|以及)\s*/u, '')
      .replace(/^(?:或|和|与|及|并|再)+\s*/u, '')
      .trim();
    if (!clean || clean.length < 2 || clean.length > 36) return;
    if (BLOCKED_PLAYBOOK_PREFIX.test(clean)) return;
    if (/(?:模型|API|温度|temperature|top_?p|禁二传|禁止商用|跑图)/iu.test(clean)) return;
    const normalizedName = /预设$/u.test(clean) ? clean : `${clean}预设`;
    if (BLOCKED_PLAYBOOK_PREFIX.test(normalizedName)) return;
    if (!found.includes(normalizedName)) found.push(normalizedName);
  };

  for (const match of text.matchAll(/《([^》\n]{2,28})》\s*(?:预设|破限)/gu)) {
    pushCandidate(`${match[1]}预设`);
  }
  for (const match of text.matchAll(/([A-Za-z0-9\u4e00-\u9fff×._-]{1,24}?预设)/gu)) {
    pushCandidate(match[1]);
  }
  for (const match of text.matchAll(/(?:(?:推荐|搭配|适用|建议(?:使用)?|配套)\s*预设|预设\s*(?:推荐|搭配|建议)?)\s*[：:]\s*([^\n。；;!！]+)/gu)) {
    const pieces = String(match[1] || '').split(/[、,，\/｜|]+|(?:或者|以及)|(?<=预设)\s*(?:或|和|与|及)\s*|\s+(?:和|或|与|及)\s+/u);
    pieces.forEach(pushCandidate);
  }
  return found.slice(0, 12);
}

function normalizePresetMatchKey(name) {
  return String(name || '')
    .replace(/(?:推荐|配套|作者)?预设$/u, '')
    .replace(/(?:[_\s.-]*(?:v(?:er)?\s*\d+(?:\.\d+)*|V\d+[^\s]*))$/iu, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

function presetTitleMatches(title, needleCore) {
  const hay = String(title || '').replace(/\s+/g, '').toLowerCase();
  if (!hay || !needleCore) return false;
  return hay.includes(needleCore) || (hay.length >= 2 && needleCore.includes(hay));
}

function uniqueCleanList(values, maxItems, maxLength) {
  const list = Array.isArray(values) ? values : (values === undefined || values === null ? [] : [values]);
  const out = [];
  for (const item of list) {
    const clean = String(item || '').trim().slice(0, maxLength);
    if (clean && !out.includes(clean)) out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}
