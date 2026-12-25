import { matchPlaybookPresets } from './cardPlaybook.js';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TEXT_CHUNKS = new Set(['tEXt', 'zTXt', 'iTXt']);

/**
 * 毫秒级预筛 PNG 是否内嵌角色卡元数据块（chara / ccv3），
 * 仅遍历 chunk 头部字节，不解压图片像素，快速过滤普通截图。
 */
export function hasRoleplayPngSignature(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return false;
  }

  let offset = 8;
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const chunkType = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const nextOffset = dataStart + length + 4;
    if (nextOffset > buf.length) break;

    if (TEXT_CHUNKS.has(chunkType) && length >= 5) {
      const head = buf.subarray(dataStart, Math.min(dataStart + 16, dataStart + length));
      const nullIdx = head.indexOf(0);
      if (nullIdx > 0) {
        const keyword = head.subarray(0, nullIdx).toString('latin1').trim().toLowerCase();
        if (keyword === 'chara' || keyword === 'ccv3') return true;
      }
    }
    if (chunkType === 'IEND') break;
    offset = nextOffset;
  }
  return false;
}

function isCharacterCandidate(item) {
  const kind = String(item?.kind || '');
  return kind === 'character-card' || kind === 'character';
}

function isCompanionCandidate(item) {
  const kind = String(item?.kind || '');
  return ['prompt-preset', 'regex-preset', 'prompt-module', 'prompt', 'prompt-bundle', 'world-book', 'worldbook'].includes(kind);
}

function isPromptKind(kind) {
  return ['prompt-preset', 'regex-preset', 'prompt-module', 'prompt', 'prompt-bundle'].includes(String(kind || ''));
}

function isWorldBookKind(kind) {
  return ['world-book', 'worldbook'].includes(String(kind || ''));
}

/**
 * 归一化提取核心系列名，剥离扩展名、版本号后缀与常见角色/预设/世界书尾缀，
 * 用于无显式推荐声明时的同名系列配套识别。
 */
export function extractSeriesRoot(rawTitle = '', fileName = '') {
  const source = String(rawTitle || fileName || '').trim();
  const core = source
    .replace(/\.(?:png|charx|json|ya?ml|txt)$/iu, '')
    .replace(/(?:[_.\s-]+(?:角色卡|人设卡|人物卡|预设|破限|世界书|设定集|配套|正则|card|preset|lorebook|worldbook|mvu)|(?:[_.\s-]*v(?:er)?\s*\d+(?:\.\d+)*|[_\s-]\d+(?:\.\d+)*))+$/giu, '')
    .replace(/[\s_·・:：\-—()（）【】[\]《》]+/g, '')
    .toLowerCase();
  return core;
}

function seriesRootsMatch(left, right) {
  if (!left || !right) return false;
  const hasCjk = /[\u4e00-\u9fff]/.test(left) && /[\u4e00-\u9fff]/.test(right);
  const minLen = hasCjk ? 2 : 4;
  if (left.length < minLen || right.length < minLen) return false;
  return left === right || left.includes(right) || right.includes(left);
}

function evaluateCompanionMatch(character, companion, { timeWindowMs }) {
  const reasons = [];
  const charPlaybook = character.extractedPlaybook || {};

  if (isPromptKind(companion.kind) && Array.isArray(charPlaybook.recommendedPresetNames) && charPlaybook.recommendedPresetNames.length) {
    const fakePrompt = { id: companion.key, kind: 'prompt-bundle', title: companion.title || companion.fileName || '' };
    const matched = matchPlaybookPresets(charPlaybook, [fakePrompt]);
    if (matched.matchedPrompts.length) {
      reasons.push('卡内推荐预设命中');
    }
  }

  const charRoot = extractSeriesRoot(character.title, character.fileName);
  const compRoot = extractSeriesRoot(companion.title, companion.fileName);
  if (seriesRootsMatch(charRoot, compRoot)) {
    reasons.push('同名系列配套');
  }

  const charTime = Number(character.mtimeMs || 0);
  const compTime = Number(companion.mtimeMs || 0);
  if (charTime > 0 && compTime > 0 && Math.abs(charTime - compTime) <= timeWindowMs) {
    reasons.push('同批连下时间窗');
  }

  return reasons;
}

/**
 * 将待入库候选资产智能聚合成「角色卡 + 配套预设/世界书」组合包，
 * 同时保留未能/未归属组合包的独立候选资产列表。
 */
export function buildSmartInboxBundles(candidates = [], libraryResources = [], { timeWindowMs = 10 * 60 * 1000 } = {}) {
  const items = Array.isArray(candidates) ? candidates : [];
  const actionable = items.filter((item) => item && (item.status === 'new' || item.status === 'upgrade'));
  const characters = actionable.filter(isCharacterCandidate);
  const companions = actionable.filter(isCompanionCandidate);
  const pairedCompanionKeys = new Set();
  const bundles = [];

  characters.forEach((character, index) => {
    const matchedCompanions = [];
    const reasonSet = new Set();

    companions.forEach((companion) => {
      const reasons = evaluateCompanionMatch(character, companion, { timeWindowMs });
      if (!reasons.length) return;
      reasons.forEach((r) => reasonSet.add(r));
      pairedCompanionKeys.add(companion.key);
      const strongMatch = reasons.some((r) => r === '卡内推荐预设命中' || r === '同名系列配套');
      matchedCompanions.push({
        ...companion,
        autoSelect: strongMatch,
        matchReason: reasons.join(' · ')
      });
    });

    const libraryPresetHit = character.extractedPlaybook
      ? matchPlaybookPresets(character.extractedPlaybook, libraryResources)
      : { boundPrompts: [], matchedPrompts: [], missingPresetNames: [] };
    const matchedLibraryPrompts = [...libraryPresetHit.boundPrompts, ...libraryPresetHit.matchedPrompts]
      .map((item) => ({ id: item.id, title: item.title }));

    if (matchedLibraryPrompts.length) {
      reasonSet.add('馆藏预设已命中');
    }

    if (matchedCompanions.length || matchedLibraryPrompts.length || character.status === 'upgrade' || isCharacterCandidate(character)) {
      bundles.push({
        bundleId: `bundle-${index + 1}-${character.key}`,
        character,
        companions: matchedCompanions,
        matchedLibraryPrompts,
        missingPresetNames: libraryPresetHit.missingPresetNames || [],
        reasons: [...reasonSet],
        isUpgrade: character.status === 'upgrade',
        promptCompanionCount: matchedCompanions.filter((c) => isPromptKind(c.kind)).length,
        worldBookCompanionCount: matchedCompanions.filter((c) => isWorldBookKind(c.kind)).length
      });
    }
  });

  const bundledCharKeys = new Set(bundles.map((b) => b.character.key));
  const unbundledItems = actionable.filter((item) => (
    !bundledCharKeys.has(item.key) && !pairedCompanionKeys.has(item.key)
  ));

  return { bundles, unbundledItems };
}
