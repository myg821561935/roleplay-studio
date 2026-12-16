import {
  aggregateCommunityCompatibility,
  scanCommunityDependencies
} from './communityDependencyScanner.js';

const DIMENSION_DEFINITIONS = [
  { id: 'structure', label: '结构完整', weight: 30 },
  { id: 'activation', label: '运行可用', weight: 30 },
  { id: 'consistency', label: '一致性', weight: 20 },
  { id: 'efficiency', label: '上下文效率', weight: 15 },
  { id: 'provenance', label: '来源信息', weight: 5 }
];

export function evaluateResourceCandidate(candidate, {
  conflicts = [],
  source = {},
  adapter = {}
} = {}) {
  const warnings = [];
  const missingFields = [];
  const blockingIssues = [];
  const riskFlags = detectExecutionRisks(candidate?.payload);
  const communityCompatibility = scanCommunityDependencies(candidate?.payload, { kind: candidate?.kind });
  const estimatedTokens = estimateResourceTokens(candidate?.payload, { kind: candidate?.kind });
  const context = {
    candidate,
    conflicts,
    source,
    adapter,
    warnings,
    missingFields,
    blockingIssues,
    riskFlags,
    estimatedTokens
  };

  let scores;
  let stats;
  if (candidate?.kind === 'character') {
    ({ scores, stats } = evaluateCharacter(context));
  } else if (candidate?.kind === 'worldbook') {
    ({ scores, stats } = evaluateWorldBook(context));
  } else if (candidate?.kind === 'prompt') {
    ({ scores, stats } = evaluatePrompt(context));
  } else if (candidate?.kind === 'prompt-bundle') {
    ({ scores, stats } = evaluatePromptBundle(context));
  } else {
    blockingIssues.push({ code: 'UNSUPPORTED_RESOURCE_KIND', message: '无法识别素材类型。' });
    scores = { structure: 0, activation: 0, consistency: 0, efficiency: 0, provenance: 0 };
    stats = {};
  }

  const exactDuplicates = conflicts.filter((item) => item.type === 'exact-duplicate').length;
  const sameTitles = conflicts.filter((item) => item.type === 'same-title').length;
  const portraitUpdates = conflicts.filter((item) => item.type === 'portrait-update').length;
  if (exactDuplicates) {
    warnings.push({ code: 'EXACT_DUPLICATE', message: '素材库中已有完全相同的内容，本次不会重复保存。' });
  }
  if (portraitUpdates) {
    warnings.push({ code: 'PORTRAIT_UPDATE', message: '角色内容没有变化，本次将为已有素材补充或更新卡面图片。' });
  }
  if (sameTitles) {
    warnings.push({ code: 'SAME_TITLE_DIFFERENT_CONTENT', message: '素材库中存在同名不同内容，将作为独立版本保留。' });
  }

  scores.activation = clampScore(
    Number(scores.activation || 0)
      - Math.min(48, communityCompatibility.counts.missing * 18)
      - Math.min(24, communityCompatibility.counts.degraded * 8)
  );
  const highRiskFlags = riskFlags.filter((item) => item?.severity === 'high');
  scores.consistency = clampScore(
    Number(scores.consistency || 0)
      - Math.min(36, sameTitles * 18)
      - Math.min(30, highRiskFlags.length * 15)
  );
  scores.provenance = scoreProvenance(source, adapter);

  const dimensions = DIMENSION_DEFINITIONS.map((definition) => createDimension(
    definition,
    scores[definition.id],
    dimensionSummary(definition.id, scores[definition.id], candidate?.kind, stats)
  ));
  const score = weightedDimensionScore(dimensions);
  const isExactDuplicate = exactDuplicates > 0;
  const verdict = resolveVerdict({ score, blockingIssues, isExactDuplicate });

  return {
    score,
    grade: gradeForScore(score),
    verdict: verdict.id,
    verdictLabel: verdict.label,
    recommendation: verdict.summary,
    canImport: blockingIssues.length === 0 && !isExactDuplicate,
    estimatedTokens,
    dimensions,
    stats,
    warnings,
    missingFields,
    blockingIssues,
    conflicts,
    riskFlags,
    communityCompatibility
  };
}

export function aggregateResourceEvaluations(evaluations = []) {
  const items = evaluations.filter(Boolean);
  const communityCompatibility = aggregateCommunityCompatibility(items.map((item) => item.communityCompatibility));
  const dimensions = DIMENSION_DEFINITIONS.map((definition) => {
    const matching = items
      .flatMap((item) => item.dimensions || [])
      .filter((dimension) => dimension.id === definition.id);
    const score = matching.length
      ? Math.round(matching.reduce((sum, item) => sum + Number(item.score || 0), 0) / matching.length)
      : 0;
    return createDimension(definition, score, aggregateDimensionSummary(definition.id, score));
  });
  const score = items.length ? weightedDimensionScore(dimensions) : 0;
  const blockingCount = items.reduce((sum, item) => sum + (item.blockingIssues?.length || 0), 0);
  const allDuplicates = items.length > 0 && items.every((item) => item.verdict === 'duplicate');
  const verdict = resolveVerdict({ score, blockingIssues: blockingCount ? [{}] : [], isExactDuplicate: allDuplicates });

  return {
    score,
    grade: gradeForScore(score),
    verdict: verdict.id,
    verdictLabel: verdict.label,
    summary: verdict.summary,
    canImport: items.length > 0 && blockingCount === 0 && !allDuplicates,
    estimatedTokens: items.reduce((sum, item) => sum + Number(item.estimatedTokens || 0), 0),
    dimensions,
    blockingCount,
    warningCount: items.reduce((sum, item) => sum + (item.warnings?.length || 0), 0),
    conflictCount: items.reduce((sum, item) => sum + (item.conflicts?.length || 0), 0),
    riskCount: items.reduce((sum, item) => sum + (item.riskFlags?.length || 0), 0),
    communityCompatibility
  };
}

export function detectExecutionRisks(payload) {
  const { strings, keys } = collectPayloadStringsAndKeys(payload);
  const fullText = strings.join('\n');
  const fullLower = fullText.toLowerCase();
  const keyText = keys.join('\n').toLowerCase();
  const risks = [];

  const remoteHosts = extractRemoteScriptHosts(fullText);
  if (remoteHosts !== null) {
    risks.push({
      code: 'remote-script',
      severity: 'high',
      message: remoteHosts.length
        ? `包含外链远程脚本（${remoteHosts.join('、')}）；默认仅在无宿主权限的隔离沙箱内受限加载。`
        : '包含外链远程脚本；默认仅在无宿主权限的隔离沙箱内受限加载。'
    });
  }

  if (/\b(?:window\.)?fetch\s*\(|\bnew\s+XMLHttpRequest\s*\(|\bnew\s+WebSocket\s*\(|\bnavigator\.sendBeacon\s*\(/i.test(fullText)) {
    risks.push({
      code: 'network-request',
      severity: 'high',
      message: '包含外部网络请求调用（fetch / XHR / WebSocket）；沙箱已阻断读取本机密钥与跨源宿主数据。'
    });
  }

  if (/\bdocument\.cookie\b|\b(?:window\.)?(?:parent|top)\s*\.\s*(?:localStorage|sessionStorage|indexedDB|fetch|eval|Function)\b/i.test(fullText)) {
    risks.push({
      code: 'host-escape',
      severity: 'high',
      message: '包含读取 Cookie 或父窗口存储/执行接口的代码特征；已被跨源沙箱策略硬性拦截。'
    });
  }

  if (fullLower.includes('child_process') || keyText.includes('child_process')) {
    risks.push({
      code: 'process-command',
      severity: 'high',
      message: '包含进程执行描述；不会获得本机执行权限。'
    });
  }

  if (fullLower.includes('mcpservers') || keyText.includes('mcpservers')) {
    risks.push({
      code: 'mcp-command',
      severity: 'high',
      message: '包含 MCP 配置片段；不会自动注册或连接。'
    });
  }

  if (fullLower.includes('shell_command') || keyText.includes('shell_command')) {
    risks.push({
      code: 'shell-command',
      severity: 'high',
      message: '包含 Shell 命令字段；不会自动执行。'
    });
  }

  if (/<script\b/i.test(fullText)) {
    risks.push({
      code: 'script-tag',
      severity: 'sandboxed',
      message: '包含脚本标签；只会作为文本保存或在隔离沙箱内受限渲染，不会在宿主环境直接执行。'
    });
  }

  return risks;
}

function collectPayloadStringsAndKeys(root) {
  const strings = [];
  const keys = [];
  const stack = [{ value: root, depth: 0 }];
  const seen = new Set();
  let nodes = 0;

  while (stack.length && nodes < 5000) {
    const { value, depth } = stack.pop();
    if (value === null || value === undefined) continue;
    nodes += 1;
    if (typeof value === 'string') {
      if (value) strings.push(value);
      continue;
    }
    if (typeof value !== 'object' || depth >= 24 || seen.has(value)) continue;
    seen.add(value);
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i -= 1) {
        stack.push({ value: value[i], depth: depth + 1 });
      }
      continue;
    }
    for (const [key, child] of Object.entries(value)) {
      if (key) keys.push(key);
      stack.push({ value: child, depth: depth + 1 });
    }
  }
  return { strings, keys };
}

function extractRemoteScriptHosts(text) {
  const urls = [];
  for (const match of text.matchAll(/<script\b[^>]*?\bsrc\s*=\s*["']?\s*((?:https?:)?\/\/[^\s"'<>]+)/gi)) {
    if (match[1]) urls.push(match[1]);
  }
  for (const match of text.matchAll(/\bimport\s*\(\s*["'`](https?:\/\/[^\s"'`)]+)/gi)) {
    if (match[1]) urls.push(match[1]);
  }
  if (!urls.length) return null;
  const hosts = [];
  for (const rawUrl of urls) {
    try {
      const parsed = new URL(rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl);
      if (parsed.hostname && !hosts.includes(parsed.hostname)) {
        hosts.push(parsed.hostname);
      }
    } catch {
      // Ignore malformed host
    }
    if (hosts.length >= 2) break;
  }
  return hosts;
}

export function estimateResourceTokens(payload, { kind = '' } = {}) {
  const contextPayload = kind === 'character'
    ? selectCharacterContextPayload(payload)
    : payload;
  const text = JSON.stringify(contextPayload || {});
  if (!text || text === '{}') return 0;
  const cjkCount = (text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
  const remainingLength = Math.max(0, text.length - cjkCount);
  return Math.max(1, Math.ceil(cjkCount + remainingLength / 4));
}

function selectCharacterContextPayload(payload = {}) {
  return {
    name: payload.name,
    role: payload.role,
    description: payload.description,
    personality: payload.personality,
    scenario: payload.scenario,
    firstMessage: payload.firstMessage,
    exampleDialog: payload.exampleDialog,
    creatorNotes: payload.creatorNotes,
    systemPrompt: payload.systemPrompt,
    postHistoryInstructions: payload.postHistoryInstructions,
    alternateGreetings: payload.alternateGreetings,
    tags: payload.tags,
    creator: payload.creator,
    characterVersion: payload.characterVersion,
    sourceSpec: payload.sourceSpec
  };
}

function evaluateCharacter(context) {
  const card = context.candidate.payload || {};
  const fields = [
    ['name', '角色名称'],
    ['description', '角色描述'],
    ['personality', '性格'],
    ['scenario', '当前场景'],
    ['firstMessage', '开场白']
  ];
  const presentCount = fields.reduce((count, [field, label]) => {
    if (String(card[field] || '').trim()) return count + 1;
    context.missingFields.push({ field, label });
    return count;
  }, 0);
  const narrativeFields = ['description', 'personality', 'scenario', 'firstMessage'];
  const narrativeCount = narrativeFields.filter((field) => String(card[field] || '').trim()).length;
  if (!String(card.name || '').trim()) {
    context.blockingIssues.push({ code: 'CHARACTER_WITHOUT_NAME', message: '角色卡缺少名称，无法建立稳定身份。' });
  }
  if (!narrativeCount) {
    context.blockingIssues.push({ code: 'CHARACTER_WITHOUT_NARRATIVE_CORE', message: '角色描述、性格、场景和开场白均为空。' });
  }

  const behaviorRule = String(card.systemPrompt || card.postHistoryInstructions || '').trim();
  const examples = Array.isArray(card.exampleDialog) ? card.exampleDialog.filter(Boolean) : [];
  if (!behaviorRule) {
    context.warnings.push({ code: 'CHARACTER_WITHOUT_BEHAVIOR_RULE', message: '缺少角色行为约束，长对话中更容易偏离人设。' });
  }
  if (!examples.length) {
    context.warnings.push({ code: 'CHARACTER_WITHOUT_DIALOG_EXAMPLE', message: '没有示例对话，语言风格主要依赖模型自行发挥。' });
  }

  const personaLength = String(card.description || '').length + String(card.personality || '').length;
  const personaDepth = scoreTextDepth(personaLength, [24, 90, 220]);
  const behaviorScore = (behaviorRule ? 100 : 45);
  const dialogueScore = Math.round((String(card.firstMessage || '').trim() ? 65 : 0) + (examples.length ? 35 : 0));
  const activation = Math.round(personaDepth * 0.4 + behaviorScore * 0.35 + dialogueScore * 0.25);

  return {
    scores: {
      structure: Math.round((presentCount / fields.length) * 100),
      activation,
      consistency: 100,
      efficiency: scoreTokenEfficiency(context.estimatedTokens, [2200, 5200, 10000]),
      provenance: 0
    },
    stats: {
      fieldCount: presentCount,
      requiredFieldCount: fields.length,
      exampleDialogCount: examples.length,
      personaCharacters: personaLength
    }
  };
}

function evaluateWorldBook(context) {
  const entries = Array.isArray(context.candidate.payload?.entries) ? context.candidate.payload.entries : [];
  if (!entries.length) {
    context.missingFields.push({ field: 'entries', label: '世界书条目' });
    context.blockingIssues.push({ code: 'WORLD_BOOK_WITHOUT_ENTRIES', message: '世界书没有可导入条目。' });
  }

  const withContent = entries.filter((entry) => String(entry.content || '').trim());
  const withTitle = entries.filter((entry) => String(entry.title || '').trim());
  const triggerable = entries.filter((entry) => entry.constant || (entry.keywords || []).length || (entry.regex || []).length);
  const inertEntries = entries.filter((entry) => !entry.constant && !(entry.keywords || []).length && !(entry.regex || []).length);
  const invalidRegexCount = entries.reduce((count, entry) => count + countInvalidRegex(entry.regex), 0);
  const duplicateTitles = findDuplicates(entries.map((entry) => normalizeKey(entry.title)).filter(Boolean));
  const duplicateTriggers = findDuplicates(entries.flatMap((entry) => [
    ...(entry.keywords || []),
    ...(entry.regex || [])
  ]).map(normalizeKey).filter(Boolean));
  const constantEntries = entries.filter((entry) => entry.constant);
  const constantTokens = constantEntries.reduce((sum, entry) => sum + estimateResourceTokens(entry.content), 0);

  if (inertEntries.length) {
    context.warnings.push({ code: 'WORLD_BOOK_INERT_ENTRIES', message: `${inertEntries.length} 条设定没有关键词、正则或常驻标记，可能永远不会触发。` });
  }
  if (duplicateTitles.length) {
    context.warnings.push({ code: 'WORLD_BOOK_DUPLICATE_TITLES', message: `存在 ${duplicateTitles.length} 组同名条目，建议确认覆盖关系。` });
  }
  if (duplicateTriggers.length) {
    context.warnings.push({ code: 'WORLD_BOOK_OVERLAPPING_TRIGGERS', message: `${duplicateTriggers.length} 个触发词被多条设定共用，触发时可能同时注入。` });
  }
  if (invalidRegexCount) {
    context.warnings.push({ code: 'WORLD_BOOK_INVALID_REGEX', message: `${invalidRegexCount} 条正则无法解析，建议导入后修正。` });
  }
  if (entries.length > 240) {
    context.warnings.push({ code: 'WORLD_BOOK_LARGE', message: '条目很多，建议用触发词和深度控制上下文用量。' });
  }

  const total = Math.max(1, entries.length);
  const structure = entries.length
    ? Math.round((withContent.length / total) * 75 + (withTitle.length / total) * 15 + 10)
    : 0;
  const activation = entries.length
    ? Math.round((triggerable.length / total) * 85 + Math.max(0, 15 - invalidRegexCount * 5))
    : 0;
  const consistency = clampScore(100 - duplicateTitles.length * 12 - duplicateTriggers.length * 3);
  const efficiency = clampScore(
    scoreTokenEfficiency(context.estimatedTokens, [5000, 14000, 32000])
      - Math.min(25, Math.max(0, constantTokens - 3200) / 200)
      - (entries.length > 240 ? 8 : 0)
  );

  return {
    scores: { structure, activation, consistency, efficiency, provenance: 0 },
    stats: {
      entryCount: entries.length,
      triggerableCount: triggerable.length,
      inertCount: inertEntries.length,
      constantCount: constantEntries.length,
      constantTokens,
      invalidRegexCount,
      duplicateTriggerCount: duplicateTriggers.length
    }
  };
}

function evaluatePrompt(context) {
  const prompt = context.candidate.payload || {};
  const title = String(prompt.title || '').trim();
  const content = String(prompt.content || '').trim();
  if (!title) context.missingFields.push({ field: 'title', label: 'Prompt 标题' });
  if (!content) {
    context.missingFields.push({ field: 'content', label: 'Prompt 内容' });
    context.blockingIssues.push({ code: 'PROMPT_WITHOUT_CONTENT', message: 'Prompt 没有可导入内容。' });
  }
  if (content && content.length < 40) {
    context.warnings.push({ code: 'PROMPT_TOO_SHORT', message: 'Prompt 很短，可能不足以稳定约束叙事行为。' });
  }
  const structure = Math.round((title ? 20 : 0) + (content ? 80 : 0));
  const activation = scoreTextDepth(content.length, [40, 180, 600]);
  return {
    scores: {
      structure,
      activation,
      consistency: 100,
      efficiency: scoreTokenEfficiency(context.estimatedTokens, [1200, 3000, 7000]),
      provenance: 0
    },
    stats: { contentCharacters: content.length }
  };
}

function evaluatePromptBundle(context) {
  const bundle = context.candidate.payload || {};
  const modules = Array.isArray(bundle.promptModules) ? bundle.promptModules : [];
  const contentModules = modules.filter((module) => String(module?.content || '').trim());
  const runtimeCompanions = modules.filter((module) => module?.extensions?.sillyTavernRuntimeCompanion);
  const title = String(bundle.title || context.candidate.title || '').trim();
  if (!title) context.missingFields.push({ field: 'title', label: '预设标题' });
  if (!modules.length) {
    context.missingFields.push({ field: 'promptModules', label: '预设模块' });
    context.blockingIssues.push({ code: 'PROMPT_BUNDLE_WITHOUT_MODULES', message: '预设包没有可导入模块。' });
  } else if (!contentModules.length && !runtimeCompanions.length) {
    context.blockingIssues.push({ code: 'PROMPT_BUNDLE_WITHOUT_CONTENT', message: '预设包没有可运行的 Prompt 或配套规则。' });
  }
  const enabledModules = contentModules.filter((module) => module.enabled !== false);
  const contentCharacters = contentModules.reduce((sum, module) => sum + String(module.content || '').length, 0);
  return {
    scores: {
      structure: Math.round((title ? 20 : 0) + (modules.length ? 80 : 0)),
      activation: modules.length ? Math.min(100, 55 + Math.min(45, enabledModules.length * 3)) : 0,
      consistency: 100,
      efficiency: scoreTokenEfficiency(context.estimatedTokens, [12000, 50000, 180000]),
      provenance: 0
    },
    stats: {
      moduleCount: modules.length,
      enabledModuleCount: enabledModules.length,
      runtimeCompanionCount: runtimeCompanions.length,
      contentCharacters
    }
  };
}

function scoreProvenance(source, adapter) {
  let score = 0;
  if (adapter?.id && !String(adapter.id).includes('generic')) score += 35;
  else if (adapter?.id) score += 20;
  if (source?.site || source?.sourceId) score += 25;
  if (source?.fileName || source?.url) score += 20;
  if (source?.author) score += 12;
  if (source?.version) score += 8;
  return clampScore(score);
}

function scoreTextDepth(length, [minimum, good, excellent]) {
  if (!length) return 0;
  if (length >= excellent) return 100;
  if (length >= good) return 84;
  if (length >= minimum) return 68;
  return 42;
}

function scoreTokenEfficiency(tokens, [ideal, review, heavy]) {
  if (!tokens) return 100;
  if (tokens <= ideal) return 100;
  if (tokens <= review) return 86;
  if (tokens <= heavy) return 70;
  return Math.max(35, 70 - Math.ceil((tokens - heavy) / Math.max(1, heavy / 8)) * 4);
}

function createDimension(definition, score, summary) {
  const normalizedScore = clampScore(score);
  return {
    id: definition.id,
    label: definition.label,
    weight: definition.weight,
    score: normalizedScore,
    status: normalizedScore >= 85 ? 'good' : normalizedScore >= 65 ? 'review' : 'weak',
    summary
  };
}

function weightedDimensionScore(dimensions) {
  const weight = dimensions.reduce((sum, item) => sum + Number(item.weight || 0), 0) || 1;
  return Math.round(dimensions.reduce((sum, item) => sum + item.score * item.weight, 0) / weight);
}

function gradeForScore(score) {
  return score >= 85 ? '完整' : score >= 65 ? '可用' : '待补全';
}

function resolveVerdict({ score, blockingIssues, isExactDuplicate }) {
  if (blockingIssues.length) {
    return { id: 'blocked', label: '暂不可入库', summary: '存在关键结构缺失，请修正后重新预览。' };
  }
  if (isExactDuplicate) {
    return { id: 'duplicate', label: '已在素材库', summary: '检测到完全相同的资源，无需重复保存。' };
  }
  if (score >= 85) {
    return { id: 'recommended', label: '建议入库', summary: '结构与运行信息较完整，可直接进入素材库。' };
  }
  if (score >= 65) {
    return { id: 'review', label: '审阅后入库', summary: '资源可以使用，但建议先查看提示项。' };
  }
  return { id: 'needs-work', label: '建议先完善', summary: '资源可保存，但稳定性和可触发性仍有明显缺口。' };
}

function dimensionSummary(id, score, kind, stats = {}) {
  if (id === 'structure') {
    if (kind === 'worldbook') return `${stats.entryCount || 0} 条设定，${stats.triggerableCount || 0} 条可触发`;
    if (kind === 'character') return `${stats.fieldCount || 0}/${stats.requiredFieldCount || 0} 个核心字段`;
    if (kind === 'prompt-bundle') return `${stats.moduleCount || 0} 个模块，${stats.enabledModuleCount || 0} 个启用`;
    return `${stats.contentCharacters || 0} 字内容`;
  }
  if (id === 'activation') {
    if (kind === 'worldbook') return stats.inertCount ? `${stats.inertCount} 条尚未配置触发条件` : '触发条件已覆盖';
    if (kind === 'character') return `${stats.exampleDialogCount || 0} 组示例对话`;
    return score >= 85 ? '指令信息充足' : '指令信息偏少';
  }
  if (id === 'consistency') return score >= 85 ? '未发现明显冲突' : '存在重名、重叠或执行标记';
  if (id === 'efficiency') return score >= 85 ? '上下文体量适中' : '建议压缩常驻内容';
  if (id === 'provenance') return score >= 65 ? '来源可追溯' : '作者或版本信息不完整';
  return '';
}

function aggregateDimensionSummary(id, score) {
  const labels = {
    structure: '全部资源的结构覆盖',
    activation: '角色约束与世界书触发',
    consistency: '重名、重叠与冲突检查',
    efficiency: '预计上下文占用',
    provenance: '来源、作者与版本记录'
  };
  return `${labels[id] || '综合检查'} · ${score} 分`;
}

function countInvalidRegex(values) {
  return (Array.isArray(values) ? values : []).reduce((count, value) => {
    try {
      new RegExp(String(value || ''));
      return count;
    } catch {
      return count + 1;
    }
  }, 0);
}

function findDuplicates(values) {
  const seen = new Set();
  const duplicates = new Set();
  for (const value of values) {
    if (seen.has(value)) duplicates.add(value);
    seen.add(value);
  }
  return [...duplicates];
}

function normalizeKey(value) {
  return String(value || '').trim().toLowerCase();
}

function clampScore(value) {
  return Math.max(0, Math.min(100, Math.round(Number(value || 0))));
}
