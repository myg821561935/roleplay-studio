import { resolveTieredProvider } from '../../provider/tieredTaskEngine.js';

export const INTERACTIVE_PROVIDER_TASKS = new Set(['chat', 'rewrite']);
export const FAST_BACKGROUND_PROVIDER_TASKS = new Set(['fact', 'summary', 'suggest', 'preflight', 'settlement']);

export function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// 判定错误是否为用户主动中止（AbortError / DOMException AbortError / 自定义 GENERATION_ABORTED）
export function isAbortError(error) {
  if (!error) return false;
  if (error.code === 'GENERATION_ABORTED') return true;
  const name = String(error.name || '');
  if (name === 'AbortError') return true;
  return /aborted|abort/i.test(String(error.message || ''));
}

export function attachRoutingMetadata(result, options) {
  const normalizedResult = isPlainObject(result) ? result : { content: String(result || '') };
  return {
    ...normalizedResult,
    routing: buildRoutingMetadata(options)
  };
}

export function buildRoutingMetadata({ taskKey, primaryProvider, selectedProvider, fallbackUsed, attempts, startedAt }) {
  return {
    callId: `call-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    taskKey: String(taskKey || 'chat'),
    requestedProviderId: String(primaryProvider?.id || ''),
    providerId: String(selectedProvider?.id || ''),
    model: String(selectedProvider?.model || ''),
    fallbackUsed: fallbackUsed === true,
    attempts: Array.isArray(attempts) ? attempts.map((attempt) => ({ ...attempt })) : [],
    durationMs: Math.max(0, Date.now() - Number(startedAt || Date.now()))
  };
}

export function buildRoutingAttempt({ provider, status, startedAt, error }) {
  return {
    providerId: String(provider?.id || ''),
    model: String(provider?.model || ''),
    status: status === 'success' ? 'success' : 'error',
    durationMs: Math.max(0, Date.now() - Number(startedAt || Date.now())),
    error: error ? String(error.message || error).slice(0, 300) : ''
  };
}

export function serializeToolResult(result) {
  if (typeof result === 'string') return result.slice(0, 8000);
  if (Array.isArray(result?.content)) {
    return result.content
      .map((block) => {
        if (block?.type === 'text' && typeof block.text === 'string') return block.text;
        if (typeof block === 'string') return block;
        return JSON.stringify(block);
      })
      .join('\n')
      .slice(0, 8000);
  }
  return JSON.stringify(result || {}).slice(0, 8000);
}

export function getActiveProvider(config, session = {}) {
  return getProviderForTask(config, session, 'chat');
}

/**
 * 按任务获取 provider
 * @param {string} taskKey - chat | fact | summary
 */
export function getProviderForTask(config, session = {}, taskKey = 'chat') {
  const providersConfig = config.providers || {};
  const providers = Array.isArray(providersConfig.providers) ? providersConfig.providers : [];

  const taskProviders = isPlainObject(providersConfig.taskProviders) ? providersConfig.taskProviders : {};
  const sessionTaskProviders = isPlainObject(session.settings?.taskProviderOverrides)
    ? session.settings.taskProviderOverrides
    : {};
  const sessionTaskProviderId = String(sessionTaskProviders[taskKey] || '').trim();
  const sessionProviderId = INTERACTIVE_PROVIDER_TASKS.has(taskKey)
    ? String(session.settings?.providerId || '').trim()
    : '';
  const taskProviderId = String(
    taskProviders[taskKey]
    || (taskKey === 'rewrite' ? taskProviders.chat : '')
    || ''
  ).trim();
  const activeProviderId = String(providersConfig.activeProviderId || '').trim();

  // 显式会话任务路由、会话交互模型和全局任务路由的优先级都高于 fast lane。
  const explicitProviderId = sessionTaskProviderId || sessionProviderId || taskProviderId;
  if (explicitProviderId) {
    const explicitProvider = providers.find((p) => p.id === explicitProviderId);
    if (explicitProvider) return explicitProvider;
  }

  if (FAST_BACKGROUND_PROVIDER_TASKS.has(taskKey)) {
    const tiered = resolveTieredProvider({
      session,
      providers,
      taskType: 'fast',
      primaryProviderId: activeProviderId
    });
    if (tiered.provider) return tiered.provider;
  }

  const provider = providers.find((p) => p.id === activeProviderId) || providers[0];
  if (!provider) throw new Error('NO_ACTIVE_PROVIDER');
  return provider;
}

/**
 * 获取 provider 回退链：[主, ...回退]，去重
 */
export function getProviderChain(config, session, primaryProvider, taskKey = 'chat') {
  const providersConfig = config.providers || {};
  const providers = Array.isArray(providersConfig.providers) ? providersConfig.providers : [];
  const sessionTaskFallbacks = isPlainObject(session.settings?.taskFallbackOverrides)
    ? session.settings.taskFallbackOverrides
    : {};
  const taskFallbackChains = isPlainObject(providersConfig.taskFallbackChains)
    ? providersConfig.taskFallbackChains
    : {};
  const taskFallbackIds = Array.isArray(sessionTaskFallbacks[taskKey]) && sessionTaskFallbacks[taskKey].length
    ? sessionTaskFallbacks[taskKey]
    : (Array.isArray(taskFallbackChains[taskKey]) && taskFallbackChains[taskKey].length
        ? taskFallbackChains[taskKey]
        : (taskKey === 'rewrite' && Array.isArray(taskFallbackChains.chat) ? taskFallbackChains.chat : []));
  const fallbackIds = taskFallbackIds.length
    ? taskFallbackIds
    : (Array.isArray(providersConfig.fallbackChain) ? providersConfig.fallbackChain : []);
  const chain = [primaryProvider];
  fallbackIds.forEach((id) => {
    const p = providers.find((x) => x.id === id);
    if (p && !chain.some((c) => c.id === p.id)) chain.push(p);
  });
  return chain;
}
