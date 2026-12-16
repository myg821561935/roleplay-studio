const BLOCKED_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const UNSAFE_SCRIPT_HOST_PATTERN = /\b(?:fetch|XMLHttpRequest|eval|Function|localStorage|sessionStorage|window|document|parent|top|importScripts|WebSocket)\b|<script/i;
const MVU_LOADER_PATTERN = /^\s*import\s*(?:['"][^'"]*MagVarUpdate[^'"]*['"])\s*;?\s*$/i;

/**
 * 纯词法零执行识别社区卡中的声明式 MagVarUpdate (bundle loader / z.object registerMvuSchema) 脚本，
 * 将 Zod Schema 字段与 prefault/default 字面量提取为受控的 MVU 初始变量树。
 */
export function inspectDeclarativeMvuScripts(payload = {}) {
  const scripts = collectScriptsArray(payload).filter((item) => item && item.enabled !== false);
  if (!scripts.length) {
    return { hasDeclarativeMvu: false, allScriptsDeclarativeMvu: false, mvuSeed: null, scriptIds: [] };
  }

  let matchedCount = 0;
  const mergedStatData = {};
  const scriptIds = [];

  for (const script of scripts) {
    const content = String(script?.content || '').trim();
    if (!content) continue;
    const stripped = stripCommentsOutsideStrings(content).trim();
    if (MVU_LOADER_PATTERN.test(stripped)) {
      matchedCount += 1;
      scriptIds.push(String(script.id || script.name || 'mvu-loader'));
      continue;
    }
    if (isSafeZodMvuSchemaScript(stripped)) {
      const seed = parseZodSchemaSeed(stripped);
      if (seed && Object.keys(seed).length) {
        mergePlainObjects(mergedStatData, seed);
        matchedCount += 1;
        scriptIds.push(String(script.id || script.name || 'mvu-schema'));
      }
    }
  }

  const hasSeed = Object.keys(mergedStatData).length > 0;
  return {
    hasDeclarativeMvu: matchedCount > 0,
    allScriptsDeclarativeMvu: matchedCount > 0 && matchedCount === scripts.filter((s) => String(s?.content || '').trim()).length,
    mvuSeed: hasSeed ? { stat_data: mergedStatData } : null,
    scriptIds
  };
}

export function parseZodSchemaSeed(scriptContent = '') {
  const source = stripCommentsOutsideStrings(String(scriptContent || ''));
  const objectMatch = source.match(/\bz\s*\.\s*object\s*\(/);
  if (!objectMatch) return null;
  const openParenIndex = objectMatch.index + objectMatch[0].length - 1;
  const argSpan = extractBalancedSpan(source, openParenIndex, '(', ')');
  if (!argSpan) return null;
  const inner = argSpan.inner.trim();
  if (!inner.startsWith('{')) return null;
  const braceSpan = extractBalancedSpan(inner, 0, '{', '}');
  if (!braceSpan) return null;
  return parseZodObjectProperties(braceSpan.inner);
}

function collectScriptsArray(payload) {
  if (!payload || typeof payload !== 'object') return [];
  if (Array.isArray(payload.scripts)) return payload.scripts;
  if (Array.isArray(payload)) {
    return payload.flatMap((item) => (Array.isArray(item?.scripts) ? item.scripts : []));
  }
  return [];
}

function isSafeZodMvuSchemaScript(stripped) {
  if (!/(?:registerMvuSchema|mvu_zod)/i.test(stripped)) return false;
  if (!/\bz\s*\.\s*object\s*\(/.test(stripped)) return false;
  const outsideStrings = stripQuotedLiterals(stripped);
  return !UNSAFE_SCRIPT_HOST_PATTERN.test(outsideStrings);
}

function parseZodObjectProperties(bodyText) {
  const entries = splitTopLevelList(bodyText, ',');
  const result = {};
  for (const entry of entries) {
    const colonIdx = findTopLevelChar(entry, ':');
    if (colonIdx <= 0) continue;
    const rawKey = entry.slice(0, colonIdx).trim();
    const key = parsePropertyKey(rawKey);
    if (!key || BLOCKED_KEYS.has(key)) continue;
    const valueExpr = entry.slice(colonIdx + 1).trim();
    if (!valueExpr) continue;
    result[key] = parseZodValueExpression(valueExpr);
  }
  return result;
}

function parseZodValueExpression(expr) {
  const source = String(expr || '').trim();
  const objMatch = source.match(/^z\s*\.\s*object\s*\(/);
  if (objMatch) {
    const span = extractBalancedSpan(source, objMatch[0].length - 1, '(', ')');
    if (span) {
      const inner = span.inner.trim();
      const braceSpan = inner.startsWith('{') ? extractBalancedSpan(inner, 0, '{', '}') : null;
      const parsedChild = braceSpan ? parseZodObjectProperties(braceSpan.inner) : {};
      const trailingDefault = extractDefaultChainLiteral(source.slice(span.end + 1));
      if (trailingDefault.found && isPlainObject(trailingDefault.value)) {
        return mergePlainObjects(parsedChild, trailingDefault.value);
      }
      return parsedChild;
    }
  }
  const chainedDefault = extractDefaultChainLiteral(source);
  if (chainedDefault.found) return chainedDefault.value;
  if (/\bz\s*\.\s*boolean\s*\(/i.test(source)) return false;
  if (/\bz\s*\.\s*array\s*\(/i.test(source)) return [];
  if (/\bz\s*\.\s*(?:coerce\s*\.\s*)?number\s*\(/i.test(source)) return 0;
  if (/\bz\s*\.\s*record\s*\(/i.test(source)) return {};
  return '';
}

function extractDefaultChainLiteral(text) {
  const regex = /\.(?:prefault|default)\s*\(/g;
  let lastMatch = null;
  let match;
  while ((match = regex.exec(text))) {
    const openIdx = match.index + match[0].length - 1;
    const span = extractBalancedSpan(text, openIdx, '(', ')');
    if (!span) continue;
    const parsed = parseSimpleJsLiteral(span.inner.trim());
    if (parsed.valid) lastMatch = { found: true, value: parsed.value };
  }
  return lastMatch || { found: false, value: undefined };
}

function parseSimpleJsLiteral(raw) {
  const text = String(raw || '').trim();
  if (!text) return { valid: false };
  if ((text.startsWith('\'') && text.endsWith('\'')) || (text.startsWith('"') && text.endsWith('"'))) {
    const str = parseQuotedLiteral(text);
    return str !== null ? { valid: true, value: str } : { valid: false };
  }
  if (/^-?\d+(?:\.\d+)?$/.test(text)) return { valid: true, value: Number(text) };
  if (text === 'true') return { valid: true, value: true };
  if (text === 'false') return { valid: true, value: false };
  if (text === 'null') return { valid: true, value: null };
  if (text.startsWith('[') && text.endsWith(']')) {
    const items = splitTopLevelList(text.slice(1, -1), ',').map(parseSimpleJsLiteral);
    if (items.every((item) => item.valid)) return { valid: true, value: items.map((item) => item.value) };
  }
  if (text.startsWith('{') && text.endsWith('}')) {
    const obj = {};
    for (const part of splitTopLevelList(text.slice(1, -1), ',')) {
      const idx = findTopLevelChar(part, ':');
      if (idx <= 0) return { valid: false };
      const key = parsePropertyKey(part.slice(0, idx).trim());
      if (!key || BLOCKED_KEYS.has(key)) return { valid: false };
      const val = parseSimpleJsLiteral(part.slice(idx + 1).trim());
      if (!val.valid) return { valid: false };
      obj[key] = val.value;
    }
    return { valid: true, value: obj };
  }
  return { valid: false };
}

function parsePropertyKey(raw) {
  if (!raw) return '';
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith('\'') && raw.endsWith('\''))) {
    return parseQuotedLiteral(raw) || '';
  }
  return /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(raw) ? raw : '';
}

function parseQuotedLiteral(raw) {
  const quote = raw[0];
  let out = '';
  for (let i = 1; i < raw.length - 1; i += 1) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length - 1) {
      i += 1;
      const esc = raw[i];
      if (esc === 'n') out += '\n';
      else if (esc === 't') out += '\t';
      else out += esc;
      continue;
    }
    if (ch === quote) return null;
    out += ch;
  }
  return out;
}

function extractBalancedSpan(text, openIndex, openChar, closeChar) {
  if (text[openIndex] !== openChar) return null;
  let depth = 0;
  let quote = '';
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === '\'' || ch === '`') quote = ch;
    else if (ch === openChar) depth += 1;
    else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) return { start: openIndex, end: i, inner: text.slice(openIndex + 1, i) };
    }
  }
  return null;
}

function splitTopLevelList(text, sep) {
  const parts = [];
  let start = 0;
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let quote = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === '\'' || ch === '`') quote = ch;
    else if (ch === '(') paren += 1;
    else if (ch === ')') paren = Math.max(0, paren - 1);
    else if (ch === '{') brace += 1;
    else if (ch === '}') brace = Math.max(0, brace - 1);
    else if (ch === '[') bracket += 1;
    else if (ch === ']') bracket = Math.max(0, bracket - 1);
    else if (ch === sep && paren === 0 && brace === 0 && bracket === 0) {
      const piece = text.slice(start, i).trim();
      if (piece) parts.push(piece);
      start = i + 1;
    }
  }
  const tail = text.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function findTopLevelChar(text, target) {
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let quote = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === '\'' || ch === '`') quote = ch;
    else if (ch === '(') paren += 1;
    else if (ch === ')') paren = Math.max(0, paren - 1);
    else if (ch === '{') brace += 1;
    else if (ch === '}') brace = Math.max(0, brace - 1);
    else if (ch === '[') bracket += 1;
    else if (ch === ']') bracket = Math.max(0, bracket - 1);
    else if (ch === target && paren === 0 && brace === 0 && bracket === 0) return i;
  }
  return -1;
}

function stripCommentsOutsideStrings(text) {
  let out = '';
  let quote = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < text.length) { out += text[++i]; }
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === '\'' || ch === '`') {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      if (i < text.length) out += '\n';
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 1;
      continue;
    }
    out += ch;
  }
  return out;
}

function stripQuotedLiterals(text) {
  return String(text || '').replace(/(["'`])(?:\\.|(?!\1)[\s\S])*\1/g, '""');
}

function mergePlainObjects(target, source) {
  if (!isPlainObject(target) || !isPlainObject(source)) return target;
  for (const [key, value] of Object.entries(source)) {
    if (BLOCKED_KEYS.has(key)) continue;
    if (isPlainObject(target[key]) && isPlainObject(value)) {
      mergePlainObjects(target[key], value);
    } else if (target[key] === undefined) {
      target[key] = value;
    }
  }
  return target;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
