import { estimateTokens } from '../../agent/token.js';
import { isPlainObject } from './providerRouting.js';

export function buildUsageSnapshot({ provider, assembled = {}, messages = [], content, providerResult }) {
  const providerUsage = providerResult?.usage || providerResult?.raw?.usage || {};
  const routing = isPlainObject(providerResult?.routing) ? providerResult.routing : {};
  const promptEstimate = Number.isFinite(Number(assembled?.tokenEstimate))
    ? Number(assembled.tokenEstimate)
    : estimateMessageTokens(messages);
  const promptTokens = normalizeTokenCount(providerUsage.prompt_tokens ?? providerUsage.promptTokens, promptEstimate);
  const completionTokens = normalizeTokenCount(
    providerUsage.completion_tokens ?? providerUsage.completionTokens,
    estimateTokens(content)
  );
  const cachedPromptTokens = normalizeTokenCount(
    providerUsage.cached_tokens
    ?? providerUsage.prompt_cache_hit_tokens
    ?? providerUsage.cache_read_input_tokens
    ?? providerUsage.prompt_tokens_details?.cached_tokens,
    0
  );
  const cacheWriteTokens = normalizeTokenCount(providerUsage.cache_creation_input_tokens, 0);
  const reasoningTokens = normalizeTokenCount(
    providerUsage.reasoning_tokens ?? providerUsage.completion_tokens_details?.reasoning_tokens,
    0
  );
  return {
    callId: String(routing.callId || ''),
    taskKey: String(routing.taskKey || 'chat'),
    requestedProviderId: String(routing.requestedProviderId || provider?.id || ''),
    providerId: String(routing.providerId || provider?.id || ''),
    model: String(routing.model || provider?.model || ''),
    fallbackUsed: routing.fallbackUsed === true,
    durationMs: normalizeTokenCount(routing.durationMs, 0),
    promptTokens,
    completionTokens,
    cachedPromptTokens,
    cacheWriteTokens,
    reasoningTokens,
    totalTokens: normalizeTokenCount(
      providerUsage.total_tokens ?? providerUsage.totalTokens,
      promptTokens + completionTokens
    ),
    injectedCards: Array.isArray(assembled.injectedCards) ? assembled.injectedCards.length : 0,
    worldBookSavedTokens: normalizeTokenCount(assembled.sections?.worldBookBudget?.smartDiet?.savedTokens, 0),
    promptModules: Array.isArray(assembled.sections?.retainedPromptModuleIds)
      ? assembled.sections.retainedPromptModuleIds.length
      : 0,
    promptModuleRuntime: summarizePromptModuleRuntime(assembled.sections),
    estimated: !hasNumericUsage(providerUsage)
  };
}

export function summarizePromptModuleRuntime(sections = {}) {
  const requested = Array.isArray(sections?.promptModules) ? sections.promptModules.length : 0;
  const retained = Array.isArray(sections?.retainedPromptModuleIds)
    ? sections.retainedPromptModuleIds.length
    : 0;
  const suppressedBundles = Array.isArray(sections?.communityPresetIntegrity?.finalSuppressed)
    ? sections.communityPresetIntegrity.finalSuppressed
    : [];
  return {
    requested,
    retained,
    suppressedBundleCount: suppressedBundles.length,
    status: suppressedBundles.length
      ? 'suppressed-for-integrity'
      : retained < requested ? 'budget-reduced' : 'complete'
  };
}

export function appendUsageLedgerEntry(session, { taskKey, messageId = '', usage, routing }) {
  if (!session || !isPlainObject(usage)) return;
  if (!Array.isArray(session.usageLedger)) session.usageLedger = [];
  const callId = String(usage.callId || routing?.callId || `call-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  if (session.usageLedger.some((entry) => entry?.callId === callId)) return;

  session.usageLedger.push({
    callId,
    messageId: String(messageId || ''),
    taskKey: String(taskKey || usage.taskKey || 'chat'),
    createdAt: new Date().toISOString(),
    requestedProviderId: String(usage.requestedProviderId || routing?.requestedProviderId || ''),
    providerId: String(usage.providerId || routing?.providerId || ''),
    model: String(usage.model || routing?.model || ''),
    fallbackUsed: usage.fallbackUsed === true || routing?.fallbackUsed === true,
    attempts: Array.isArray(routing?.attempts) ? routing.attempts.map((attempt) => ({ ...attempt })) : [],
    durationMs: normalizeTokenCount(usage.durationMs ?? routing?.durationMs, 0),
    promptTokens: normalizeTokenCount(usage.promptTokens, 0),
    completionTokens: normalizeTokenCount(usage.completionTokens, 0),
    cachedPromptTokens: normalizeTokenCount(usage.cachedPromptTokens, 0),
    cacheWriteTokens: normalizeTokenCount(usage.cacheWriteTokens, 0),
    reasoningTokens: normalizeTokenCount(usage.reasoningTokens, 0),
    totalTokens: normalizeTokenCount(usage.totalTokens, 0),
    injectedCards: normalizeTokenCount(usage.injectedCards, 0),
    promptModules: normalizeTokenCount(usage.promptModules, 0),
    estimated: usage.estimated !== false,
    status: 'success'
  });
}

export function linkUsageLedgerEntry(session, callId, messageId) {
  if (!Array.isArray(session?.usageLedger) || !callId || !messageId) return;
  const entry = session.usageLedger.find((item) => item?.callId === callId);
  if (entry) entry.messageId = String(messageId);
}

export function recordPromptRuntime(session, assembled = {}) {
  if (!session || !isPlainObject(assembled?.sections)) return;
  const integrity = assembled.sections.communityPresetIntegrity || {};
  const suppressed = [
    ...(Array.isArray(integrity.preflightSuppressed) ? integrity.preflightSuppressed : []),
    ...(Array.isArray(integrity.finalSuppressed) ? integrity.finalSuppressed : [])
  ].filter((item) => item?.suppressed || item?.key);
  session.memory = isPlainObject(session.memory) ? session.memory : {};
  session.memory.promptRuntime = {
    updatedAt: new Date().toISOString(),
    executionMode: assembled.sections.executionMode,
    actionSuggestions: assembled.sections.enhancements?.actionSuggestions,
    regexAudit: assembled.sections.regexAudit || [],
    worldBookOmittedIds: [
      ...(assembled.sections.worldBookBudget?.constant?.omittedIds || []),
      ...(assembled.sections.worldBookBudget?.triggered?.omittedIds || [])
    ],
    tokenEstimate: Number(assembled.tokenEstimate || 0),
    retainedPromptModuleIds: Array.isArray(assembled.sections.retainedPromptModuleIds)
      ? [...assembled.sections.retainedPromptModuleIds] : [],
    omittedPromptModuleIds: Array.isArray(assembled.sections.omittedPromptModuleIds)
      ? [...assembled.sections.omittedPromptModuleIds] : [],
    communityPresetIntegrity: {
      status: suppressed.length ? 'suppressed-for-integrity' : 'complete',
      suppressedBundles: suppressed.map((item) => ({
        title: String(item.title || '社区预设'),
        reason: String(item.reason || '完整性保护')
      }))
    }
  };
}

export function estimateMessageTokens(messages) {
  const text = (Array.isArray(messages) ? messages : [])
    .map((message) => String(message?.content || ''))
    .join('\n');
  return estimateTokens(text);
}

export function normalizeTokenCount(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number) && number >= 0) return Math.ceil(number);
  return Math.max(0, Math.ceil(Number(fallback) || 0));
}

export function hasNumericUsage(usage) {
  return Boolean(usage) && [
    usage.prompt_tokens,
    usage.promptTokens,
    usage.completion_tokens,
    usage.completionTokens,
    usage.total_tokens,
    usage.totalTokens
  ].some((value) => Number.isFinite(Number(value)));
}
