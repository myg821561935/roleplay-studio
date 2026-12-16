import { estimateTokens } from './token.js';

const CORE_ANCHOR_PATTERN = /规则|法则|世界观|设定|主角|视角|人设|核心|输出|格式|状态栏|天机|变量|境界|体系|premise|rule|core|status|protagonist|mvu/iu;
const PRESET_STYLE_PATTERN = /<%|@@(?:if|set|var)/u;

/**
 * 为重度社区角色卡（如百条级世界书且大量常驻百科全开）执行智能上下文瘦身：
 * - 中小型世界书（低于触发阈值）原样直通，不做任何改动；
 * - 关键词/递归主动触发、核心规则/格式/状态锚点与当前对话高相关条目完整保留原文；
 * - 低相关的大段远景百科自动提炼首段核心+要点摘要，在未损失设定检索锚点的前提下显著降低单轮 Token 消耗。
 */
export function applySmartWorldBookDiet(entries = [], {
  mode = 'auto',
  triggerTokens = 12000,
  targetTokens = 10500,
  userMessage = '',
  recentMessages = [],
  characterCard = null
} = {}) {
  const source = Array.isArray(entries) ? entries : [];
  if (!source.length || mode === 'off' || mode === false) {
    const tokens = sumEntryTokens(source);
    return {
      entries: source,
      report: { active: false, mode: 'off', beforeTokens: tokens, afterTokens: tokens, savedTokens: 0, fullCount: source.length, compactedCount: 0, deferredCount: 0 }
    };
  }

  const effectiveTrigger = mode === 'aggressive' ? Math.min(triggerTokens, 7000) : triggerTokens;
  const effectiveTarget = mode === 'aggressive' ? Math.min(targetTokens, 6200) : targetTokens;
  const beforeTokens = sumEntryTokens(source);
  if (beforeTokens <= effectiveTrigger) {
    return {
      entries: source,
      report: { active: false, mode: String(mode), beforeTokens, afterTokens: beforeTokens, savedTokens: 0, fullCount: source.length, compactedCount: 0, deferredCount: 0 }
    };
  }

  const sceneQuery = buildSceneRelevanceText({ userMessage, recentMessages, characterCard });
  const sceneTerms = extractSceneTerms(sceneQuery);

  const analyzed = source.map((entry, index) => {
    const content = String(entry?.content || '');
    const tokens = estimateTokens(content);
    const isConstant = entry?.constant === true;
    const isCore = !isConstant
      || entry?.type === 'world-premise'
      || Number(entry?.order || 0) >= 90
      || PRESET_STYLE_PATTERN.test(content)
      || CORE_ANCHOR_PATTERN.test(`${entry?.title || ''}\n${entry?.comment || ''}`);
    const relevance = scoreEntryRelevance(entry, sceneQuery, sceneTerms);
    return { entry, index, tokens, isConstant, isCore, relevance };
  });

  const keepFull = new Set();
  let usedTokens = 0;

  for (const item of analyzed) {
    if (!item.isConstant || item.isCore || item.tokens <= 220) {
      keepFull.add(item.index);
      usedTokens += item.tokens;
    }
  }

  const optionalConstants = analyzed
    .filter((item) => !keepFull.has(item.index))
    .sort((left, right) => right.relevance - left.relevance || left.tokens - right.tokens || left.index - right.index);

  for (const item of optionalConstants) {
    if (item.relevance > 0 && usedTokens + item.tokens <= effectiveTarget) {
      keepFull.add(item.index);
      usedTokens += item.tokens;
    }
  }

  const compactedEntries = [];
  let compactedCount = 0;
  let deferredCount = 0;
  const hardCeiling = Math.max(effectiveTarget, Math.floor(effectiveTarget * 1.25));

  for (const item of analyzed) {
    if (keepFull.has(item.index)) {
      compactedEntries.push(item.entry);
      continue;
    }
    const summaryText = compactLoreEntryText(item.entry, 150);
    const summaryTokens = estimateTokens(summaryText);
    if (summaryText && (item.relevance > 0 || usedTokens + summaryTokens <= hardCeiling)) {
      compactedEntries.push({
        ...item.entry,
        content: summaryText,
        extensions: {
          ...(item.entry?.extensions && typeof item.entry.extensions === 'object' ? item.entry.extensions : {}),
          smartLoreCompacted: true,
          originalTokens: item.tokens
        }
      });
      usedTokens += summaryTokens;
      compactedCount += 1;
    } else {
      deferredCount += 1;
    }
  }

  const afterTokens = sumEntryTokens(compactedEntries);
  const savedTokens = Math.max(0, beforeTokens - afterTokens);
  return {
    entries: compactedEntries,
    report: {
      active: true,
      mode: String(mode),
      beforeTokens,
      afterTokens,
      savedTokens,
      fullCount: keepFull.size,
      compactedCount,
      deferredCount
    }
  };
}

function sumEntryTokens(entries) {
  return entries.reduce((sum, entry) => sum + estimateTokens(String(entry?.content || '')), 0);
}

function buildSceneRelevanceText({ userMessage = '', recentMessages = [], characterCard = null } = {}) {
  const recent = (Array.isArray(recentMessages) ? recentMessages : [])
    .filter((msg) => msg && !msg.excluded && !msg.contextExcluded)
    .slice(-4)
    .map((msg) => String(msg.content || '').slice(-500));
  const current = typeof userMessage === 'string' ? userMessage : String(userMessage?.content || '');
  const scenario = String(characterCard?.scenario || '').slice(0, 300);
  return [current, ...recent, scenario].filter(Boolean).join('\n');
}

function extractSceneTerms(text) {
  const tokens = String(text || '')
    .match(/[\u4e00-\u9fff]{2,6}|[A-Za-z0-9_-]{3,24}/g) || [];
  const unique = new Set();
  for (const token of tokens) {
    if (unique.size >= 120) break;
    unique.add(token.toLowerCase());
  }
  return [...unique];
}

function scoreEntryRelevance(entry, sceneQuery, sceneTerms) {
  const haystack = `${entry?.title || ''} ${entry?.comment || ''} ${Array.isArray(entry?.keywords) ? entry.keywords.join(' ') : ''}`.toLowerCase();
  const body = String(entry?.content || '').slice(0, 1200).toLowerCase();
  let score = 0;
  for (const keyword of Array.isArray(entry?.keywords) ? entry.keywords : []) {
    const k = String(keyword || '').trim().toLowerCase();
    if (k.length >= 2 && sceneQuery.toLowerCase().includes(k)) score += 6;
  }
  for (const term of sceneTerms) {
    if (haystack.includes(term)) score += 3;
    else if (body.includes(term)) score += 1;
  }
  return score;
}

function compactLoreEntryText(entry, maxTokens = 150) {
  const title = String(entry?.title || entry?.comment || '背景条目').trim();
  const lines = String(entry?.content || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return '';

  const picked = [];
  for (const line of lines) {
    const candidate = [...picked, line].join('\n');
    if (estimateTokens(candidate) > maxTokens) {
      if (!picked.length) picked.push(line.slice(0, 180));
      break;
    }
    picked.push(line);
    if (picked.length >= 4) break;
  }
  const summaryBody = picked.join('\n').trim();
  if (!summaryBody) return '';
  return `${summaryBody}\n[远景设定摘要 ·「${title}」提及相关词条时自动展开全文]`;
}
