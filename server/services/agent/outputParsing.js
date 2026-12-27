import { parseRoleplayResponse } from '../../agent/roleplayResponse.js';
import { extractNarrativeTurnFrame } from '../../agent/turnFrame.js';
import { planRecommendedActions } from '../../agent/decisionPlanner.js';
import { extractActionEnvelope } from '../../simulation/actionProtocol.js';
import {
  applyMvuPatchEnvelope,
  extractMvuPatchEnvelope,
  normalizeMvuSnapshot,
  MVU_PATCH_SPEC
} from '../../compat/mvuProtocol.js';
import { executeDeclarativeLifecycle } from '../../compat/declarativeLifecycle.js';
import { parseMacroVariableWrites } from '../../compat/lifecyclePolicy.js';

export function parseAssistantOutput(rawContent) {
  const turnFrameParsed = extractNarrativeTurnFrame(rawContent);
  const mvuParsed = extractMvuPatchEnvelope(turnFrameParsed.content);
  const actionParsed = extractActionEnvelope(mvuParsed.content);
  const presentation = parseRoleplayResponse(actionParsed.content);
  const reply = {
    content: presentation.content,
    recommendedActions: presentation.recommendedActions,
    recommendedActionPresentation: presentation.recommendedActionPresentation
  };
  if (!String(reply.content || '').trim()) throw new Error('PROVIDER_EMPTY_RESPONSE');
  return {
    reply,
    speaker: presentation.speaker || extractSpeaker(actionParsed.content),
    roleplayPanels: presentation.panels,
    actionEnvelope: actionParsed.envelope,
    actionError: actionParsed.error,
    mvuEnvelope: mvuParsed.envelope,
    mvuError: mvuParsed.error,
    turnFrame: turnFrameParsed.frame,
    turnFrameError: turnFrameParsed.error
  };
}

export function applyAssistantMvuUpdate(session, parsedOutput) {
  const parsedError = parsedOutput?.mvuError;
  const macroOps = parseMacroVariableWrites(parsedOutput?.reply?.content || '');
  const hasEnvelope = Boolean(parsedOutput?.mvuEnvelope);
  if (!hasEnvelope && !macroOps.length) {
    return { patches: [], error: parsedError ? serializeMvuError(parsedError) : null };
  }

  const memory = session.memory || (session.memory = {});
  const current = normalizeMvuSnapshot(memory.lightFrontendState);
  if (!current.enabled) {
    return {
      patches: [],
      error: { code: 'MVU_RUNTIME_DISABLED', detail: '当前会话未启用轻前端 MVU 状态。' }
    };
  }
  if (!memory.lightFrontendBaseline || typeof memory.lightFrontendBaseline !== 'object') {
    memory.lightFrontendBaseline = structuredClone(current);
  }

  const baseEnvelope = hasEnvelope
    ? structuredClone(parsedOutput.mvuEnvelope)
    : {
        spec: MVU_PATCH_SPEC,
        expectedRevision: current.revision,
        summary: 'setvar/addvar 宏写入',
        operations: []
      };
  baseEnvelope.operations = [...(baseEnvelope.operations || []), ...macroOps];

  try {
    const applied = applyMvuPatchEnvelope(current, baseEnvelope, { recoverRevisionConflict: true });
    memory.lightFrontendState = structuredClone(applied.state);
    memory.lightFrontendReplayErrors = [];
    return { patches: [applied.envelope], error: null };
  } catch (error) {
    return { patches: [], error: serializeMvuError(error) };
  }
}

export function applySessionLifecycle(session, lightFrontend, event) {
  const memory = session.memory || (session.memory = {});
  const current = normalizeMvuSnapshot(memory.lightFrontendState);
  const result = executeDeclarativeLifecycle({
    runtime: lightFrontend || {},
    event,
    currentState: current
  });
  if (result.report.status === 'applied') {
    if (!memory.lightFrontendBaseline) memory.lightFrontendBaseline = structuredClone(current);
    memory.lightFrontendState = structuredClone(result.state);
  }
  memory.lightFrontendLifecycleReports = [
    ...(Array.isArray(memory.lightFrontendLifecycleReports) ? memory.lightFrontendLifecycleReports : []),
    result.report
  ].slice(-50);
  return result;
}

export function serializeMvuError(error) {
  return {
    code: String(error?.code || error?.message || 'MVU_PATCH_FAILED'),
    detail: String(error?.detail || error?.message || '')
  };
}

export function createHiddenBlockStreamFilter(onToken) {
  let buffer = '';
  let emitted = '';
  const emit = async (value) => {
    if (value) await onToken?.(value);
  };
  return {
    push: async (chunk) => {
      buffer += String(chunk || '');
      const visible = parseRoleplayResponse(buffer).content;
      if (visible.startsWith(emitted)) {
        await emit(visible.slice(emitted.length));
        emitted = visible;
      }
    },
    end: async () => {
      const visible = parseRoleplayResponse(buffer).content;
      if (visible.startsWith(emitted)) await emit(visible.slice(emitted.length));
      buffer = '';
      emitted = '';
    },
    getVisibleText: () => emitted
  };
}

export function resolveRecommendationPlan(modelActions, memory, {
  userMessage,
  assistantContent,
  recentMessages = [],
  generationType = 'normal',
  roleplayMode = 'dm',
  characterCard = null,
  groupMembers = [],
  turnFrame = null,
  executionMode = 'enhanced',
  actionSuggestions = executionMode !== 'faithful',
  recommendationSource = '',
  recommendationPresentation = null
} = {}) {
  const resolved = Array.isArray(modelActions)
    ? modelActions.map((item) => String(item || '').trim()).filter(Boolean)
    : [];
  if (!actionSuggestions && !resolved.length) return emptyRecommendationPlan();
  const userText = String(userMessage?.content || userMessage || '').trim();
  if (/(?:不要|无需|不需要).{0,8}(?:选项|建议|行动卡)/u.test(userText)) return emptyRecommendationPlan(resolved);
  if (String(roleplayMode || 'dm') === 'commentary' && generationType !== 'continue') return emptyRecommendationPlan(resolved);
  const authoredActions = resolved
    .filter((action) => !/^\s*(?:选项|行动)?\s*4?\s*[:：.、)）-]?\s*自定义(?:行动|回答|输入)?[。.!！]?\s*$/u.test(action))
    .slice(0, 3);
  const planned = planRecommendedActions({
    modelActions: authoredActions,
    assistantContent,
    recentMessages,
    memory,
    userMessage,
    characterCard,
    groupMembers,
    turnFrame,
    allowUngroundedModelActions: /^community-(?:choice|action)-block$/u.test(
      String(recommendationPresentation?.source || recommendationSource || '')
    ),
    maxActions: 3
  });
  if (!Array.isArray(planned.actions) || planned.actions.length < 2) return emptyRecommendationPlan();
  return {
    ...planned,
    presentation: resolveRecommendationPresentation({
      presentation: recommendationPresentation,
      fallbackSource: recommendationSource || (authoredActions.length >= 2 ? 'model-recommended-actions' : 'grounded-decision-fallback'),
      recentMessages
    })
  };
}

export function resolveRecommendationPresentation({ presentation = null, fallbackSource = '', recentMessages = [] } = {}) {
  const source = String(presentation?.source || fallbackSource || 'grounded-decision-fallback').trim();
  const hasAuthoredPresentation = Boolean(presentation && typeof presentation === 'object');
  const authoredTitle = String(presentation?.title || '').replace(/\s+/g, ' ').trim().slice(0, 36);
  const authoredHint = String(presentation?.hint || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  return {
    source,
    title: authoredTitle || (hasAuthoredPresentation ? '' : resolveFallbackActionTitle(recentMessages)),
    hint: authoredHint
  };
}

export function resolveFallbackActionTitle(recentMessages = []) {
  const declaresTianjiChoices = (Array.isArray(recentMessages) ? recentMessages : [])
    .some((message) => /(?:天机选项|天机抉择)/u.test(String(message?.content || '')));
  return declaresTianjiChoices ? '天机选项' : '下一步行动';
}

export function emptyRecommendationPlan(actions = [], presentation = null) {
  return {
    actions: Array.isArray(actions) ? actions : [],
    actionOptions: [],
    decision: null,
    presentation
  };
}

export function extractRecommendedActions(rawContent) {
  const content = String(rawContent || '');
  const matches = Array.from(content.matchAll(/<recommended_actions\b[^>]*>\s*([\s\S]*?)\s*<\/recommended_actions\s*>/ig));
  const taggedActions = matches.flatMap((match) => parseRecommendedActions(match[1]));
  let cleanContent = content.replace(/<recommended_actions\b[^>]*>[\s\S]*?<\/recommended_actions\s*>/ig, '\n').trim();
  const legacyChoices = extractLegacyRecommendedActions(cleanContent);
  cleanContent = legacyChoices.content;
  const speakerMatch = cleanContent.match(/^【([^】]+)】\s*/);
  const speakerCandidate = speakerMatch ? speakerMatch[1].trim() : '';
  if (speakerMatch && speakerCandidate && !isSceneBannerSpeakerLabel(speakerCandidate)) {
    cleanContent = cleanContent.slice(speakerMatch[0].length).trim();
  }
  return {
    content: cleanContent,
    recommendedActions: sanitizeRecommendedActions([...taggedActions, ...legacyChoices.actions]),
    recommendedActionPresentation: legacyChoices.presentation
      || (taggedActions.length >= 2
        ? { source: 'model-recommended-actions', title: '', hint: '' }
        : null)
  };
}

export function extractSpeaker(rawContent) {
  const content = String(rawContent || '').trim();
  const match = content.match(/^【([^】]+)】\s*/);
  const candidate = match ? match[1].trim().slice(0, 30) : '';
  return candidate && !isSceneBannerSpeakerLabel(candidate) ? candidate : '';
}

function isSceneBannerSpeakerLabel(value) {
  const text = String(value || '').trim();
  if (!text) return false;
  if (/[｜|]/u.test(text)) return true;
  if ((text.match(/·/gu) || []).length >= 2) return true;
  return /(?:故事时间|所在地点|当前时间|当前地点|元会历|时间[：:]|地点[：:])/u.test(text);
}

function parseRecommendedActions(value) {
  try {
    const parsed = JSON.parse(String(value || '').trim());
    if (!Array.isArray(parsed)) return [];
    return sanitizeRecommendedActions(parsed);
  } catch {
    return sanitizeRecommendedActions(String(value || '')
      .split('\n')
      .map((line) => line.replace(/^[-*\d.、\s]+/, '').trim()));
  }
}

function extractLegacyRecommendedActions(source) {
  const lines = String(source || '').split(/\r?\n/);
  const headingPattern = /^\s*(?:>\s*)?(?:#{1,6}\s*)?(?:\*\*|__)?\s*[【\[]?\s*(?:(?:天机|互动|剧情|行动|抉择|下一步)\s*)?(?:选项|行动)\s*(?:[：:][^】\]\n]*)?[】\]]?\s*(?:\*\*|__)?\s*[：:]?\s*$/u;
  const optionPattern = /^\s*(?:>\s*)?(?:[-*•·]\s*)?(?:\*\*)?(?:(?:选项|行动)\s*)?(?:[A-FＡ-Ｆ]|\d{1,2}|[一二三四五六])(?:\*\*)?\s*(?:[:：.、)）-]\s*)(.+?)\s*$/iu;
  const modelHeadingPattern = /^\s*(?:>\s*)?(?:#{1,6}\s*)?(?:\*\*|__)?\s*推荐(?:动作|行动|选项)\s*(?:[（(][^）)]{0,80}[）)])?\s*(?:\*\*|__)?\s*[：:]?\s*$/u;
  const modelOptionPattern = /^\s*(?:>\s*)?[-*•·]\s+(.+?)\s*$/u;
  let headingIndex = lines.findIndex((line) => headingPattern.test(line) || modelHeadingPattern.test(line));
  let bareTailFallback = false;
  if (headingIndex < 0) {
    // 兜底识别：模型偶发省略“天机选项”标题，直接在文末输出连续“选项1：.../选项2：...”
    const trailingStart = findTrailingOptionBlockStart(lines);
    if (trailingStart < 0) return { content: String(source || ''), actions: [], presentation: null };
    headingIndex = trailingStart;
    bareTailFallback = true;
  }
  const modelRecommendation = !bareTailFallback && modelHeadingPattern.test(lines[headingIndex]);

  const actions = [];
  let cursor = bareTailFallback ? headingIndex : headingIndex + 1;
  while (cursor < lines.length) {
    const line = lines[cursor];
    if (!line.trim()) {
      cursor += 1;
      continue;
    }
    const match = line.match(optionPattern) || (!bareTailFallback ? line.match(modelOptionPattern) : null);
    if (!match) break;
    actions.push(match[1].replace(/^\*\*(.+)\*\*$/u, '$1').trim());
    cursor += 1;
  }

  const normalizedActions = sanitizeRecommendedActions(actions);
  if (normalizedActions.length < 2) return { content: String(source || ''), actions: [], presentation: null };
  let blockStart = headingIndex;
  while (blockStart > 0 && !lines[blockStart - 1].trim()) blockStart -= 1;
  if (blockStart > 0 && /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/u.test(lines[blockStart - 1])) blockStart -= 1;
  return {
    content: [...lines.slice(0, blockStart), ...lines.slice(cursor)]
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    actions: normalizedActions,
    presentation: modelRecommendation
      ? { source: 'model-recommendation-block', title: '', hint: '' }
      : bareTailFallback
        ? { source: 'community-choice-block', title: '天机选项', hint: '' }
        : parseLegacyChoicePresentation(lines[headingIndex])
  };
}

function findTrailingOptionBlockStart(lines) {
  const labeledOption = /^\s*(?:>\s*)?(?:[-*•·]\s*)?(?:\*\*)?(?:选项|行动)\s*(?:\d{1,2}|[一二三四])(?:\*\*)?\s*[:：.、)）-]\s*\S+/u;
  let end = lines.length - 1;
  while (end >= 0 && !lines[end].trim()) end -= 1;
  let start = end;
  let count = 0;
  while (start >= 0) {
    const line = lines[start];
    if (!line.trim()) {
      if (count >= 2) break;
      start -= 1;
      continue;
    }
    if (labeledOption.test(line)) {
      count += 1;
      start -= 1;
      continue;
    }
    break;
  }
  return count >= 2 ? start + 1 : -1;
}

function parseLegacyChoicePresentation(line) {
  const heading = String(line || '').replace(/^\s*>\s*/u, '').trim();
  const inner = heading.replace(/^[【\[]\s*/u, '').replace(/\s*[】\]]$/u, '').trim();
  const separator = inner.search(/[：:]/u);
  const rawTitle = (separator >= 0 ? inner.slice(0, separator) : inner).trim();
  const hint = separator >= 0 ? inner.slice(separator + 1).trim() : '';
  return {
    source: 'community-choice-block',
    title: rawTitle || '天机选项',
    hint
  };
}

function sanitizeRecommendedActions(values = []) {
  const protocolLeak = /(?:<\/?(?:think|analysis|plot|normal_status|relationship_status|special_status|NextCharacterPanel|recommended_actions)\b|recommended_actions|Ira-actions|正文前(?:注释|格式)|天机选项块|step\s*\d+|--?>|《end》|<\/think>)/i;
  const instructionLeak = /(?:如果稳定变化需要输出|结束需要|输出格式|格式为|正文前|正文后|以下标签|x\s*3)/i;
  const actions = Array.from(new Set((Array.isArray(values) ? values : [values])
    .map((item) => String(item || '').replace(/\s+/g, ' ').trim())
    .filter((item) => item.length >= 2 && item.length <= 120)
    .filter((item) => !protocolLeak.test(item) && !instructionLeak.test(item))
    .filter((item) => !/^[;；<>{}\[\]()\/\\|=_-]+/.test(item))
    .filter((item) => /[\p{L}\p{N}]/u.test(item))));
  return actions.length >= 2 ? actions.slice(0, 4) : [];
}
