import { buildEditableSessionConfig } from '../config/sessionScopedConfig.js';
import { normalizeAgentProfileId } from '../authoring/agentProfiles.js';
import { normalizeEnhancements } from '../agent/enhancements.js';
import { ApiError } from './http.js';

const MASKED_SECRET = '********';
const PROVIDER_TASK_KEYS = new Set(['chat', 'rewrite', 'fact', 'summary']);
const SENSITIVE_HEADER_PATTERNS = [
  'authorization',
  'api-key',
  'apikey',
  'token',
  'secret',
  'credential',
  'auth'
];

export function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export async function withApiSessionLock(sessionService, sessionId, work) {
  try {
    return await sessionService.withSessionLock(sessionId || 'main', work);
  } catch (error) {
    if (error?.message === 'Invalid session id') throw new ApiError(400, 'INVALID_SESSION_ID');
    throw error;
  }
}

export async function getApiSession(sessionService, sessionId, options) {
  try {
    return await sessionService.getSession(sessionId, options);
  } catch (error) {
    if (error.message === 'Invalid session id') throw new ApiError(400, 'INVALID_SESSION_ID');
    throw error;
  }
}

export async function getEditableSessionConfig({ configService, session }) {
  const globalConfig = await configService.getAll();
  return buildEditableSessionConfig(globalConfig, session);
}

export async function saveSessionConfigField({ sessionService, configService, sessionId, field, value }) {
  return withApiSessionLock(sessionService, sessionId, async () => {
    const session = await getApiSession(sessionService, sessionId);
    session.config = await getEditableSessionConfig({ configService, session });
    session.config[field] = value;
    session.updatedAt = new Date().toISOString();
    await sessionService.saveSession(session);
    return { [field]: value };
  });
}

export function clampApiInteger(value, min, max, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

export async function callSimulationApi(callback) {
  try {
    return await callback();
  } catch (error) {
    if (error?.name === 'ActionProtocolError' || String(error?.code || '').startsWith('ACTION_')) {
      throw new ApiError(400, error.code || 'ACTION_PROTOCOL_INVALID', error.detail || error.message);
    }
    throw error;
  }
}

export function maskConfig(config) {
  return {
    ...config,
    providers: {
      ...config.providers,
      providers: (config.providers.providers || []).map((provider) => ({
        ...provider,
        apiKey: provider.apiKey ? MASKED_SECRET : '',
        headers: maskHeaders(provider.headers)
      }))
    }
  };
}

export async function resolveProviderSecrets({ configService, incoming }) {
  const config = await configService.getAll();
  const existingProviders = new Map(
    (config.providers.providers || []).map((provider) => [String(provider.id || ''), provider])
  );
  const providers = Array.isArray(incoming.providers) ? incoming.providers.map((provider) => {
    const existingProvider = existingProviders.get(String(provider.id || ''));
    if (provider?.apiKey !== MASKED_SECRET) {
      return {
        ...provider,
        headers: resolveMaskedHeaders(provider.headers, existingProvider?.headers)
      };
    }
    return {
      ...provider,
      apiKey: existingProvider?.apiKey || '',
      headers: resolveMaskedHeaders(provider.headers, existingProvider?.headers)
    };
  }) : incoming.providers;

  return { ...incoming, providers };
}

export function normalizeSessionSettings(settings = {}) {
  return {
    recentPairs: normalizePositiveInteger(settings.recentPairs, 8),
    maxPromptTokens: normalizePositiveInteger(settings.maxPromptTokens, 8000),
    maxInjectedCards: normalizePositiveInteger(settings.maxInjectedCards, 5),
    narrativeMode: normalizeSessionSettingChoice(settings.narrativeMode, ['free', 'stable', 'strict']) || 'stable',
    roleplayMode: normalizeSessionSettingChoice(settings.roleplayMode, ['dialogue', 'dm', 'protagonist', 'director', 'commentary']) || 'dm',
    agentEnhancements: normalizeEnhancements(settings.agentEnhancements),
    promptExecutionMode: normalizeSessionSettingChoice(settings.promptExecutionMode, ['auto', 'faithful', 'enhanced']) || 'auto',
    smartLoreDiet: normalizeSessionSettingChoice(settings.smartLoreDiet, ['auto', 'aggressive', 'off']) || 'auto',
    responseLength: normalizeSessionSettingChoice(settings.responseLength, ['compact', 'balanced', 'long']) || 'balanced',
    cardRuntimeEnabled: settings.cardRuntimeEnabled !== false,
    ...(settings.coDirectorPreflight !== undefined ? { coDirectorPreflight: settings.coDirectorPreflight === true } : {}),
    ...(settings.narrativePipelineMode !== undefined ? { narrativePipelineMode: normalizeSessionSettingChoice(settings.narrativePipelineMode, ['standard', 'self-heal', 'dual']) || 'standard' } : {}),
    worldBookIncludeNames: settings.worldBookIncludeNames !== false,
    worldBookCaseSensitive: settings.worldBookCaseSensitive === true,
    worldBookMatchWholeWords: settings.worldBookMatchWholeWords === true,
    worldBookMinActivations: normalizeNonNegativeInteger(settings.worldBookMinActivations, 0),
    worldBookMinActivationsDepthMax: normalizeNonNegativeInteger(settings.worldBookMinActivationsDepthMax, 0),
    activeAgentProfileId: normalizeAgentProfileId(settings.activeAgentProfileId),
    providerId: String(settings.providerId || '').trim(),
    fastTaskProviderId: String(settings.fastTaskProviderId || '').trim(),
    taskProviderOverrides: normalizeSessionTaskProviderOverrides(settings.taskProviderOverrides),
    taskFallbackOverrides: normalizeSessionTaskFallbackOverrides(settings.taskFallbackOverrides),
    authorNote: String(settings.authorNote || ''),
    backgroundImage: String(settings.backgroundImage || '').trim(),
    backgroundFit: normalizeSessionSettingChoice(settings.backgroundFit, ['cover', 'portrait']) || 'cover',
    backgroundSource: String(settings.backgroundSource || '').trim(),
    theme: normalizeSessionSettingChoice(settings.theme, ['default-dark', 'wuxia-scroll', 'xianxia-scroll']),
    ...(settings.groupSpeakerStrategy !== undefined ? { groupSpeakerStrategy: normalizeSessionSettingChoice(settings.groupSpeakerStrategy, ['talkativeness', 'natural', 'list-order', 'manual']) || 'talkativeness' } : {}),
    visualContentPack: normalizeSessionSettingChoice(settings.visualContentPack, [
      'xuanhuan',
      'lingyi',
      'mingmo',
      'xianxia',
      'yingxiongzhi'
    ])
  };
}

function normalizeSessionTaskProviderOverrides(value) {
  const source = isPlainObject(value) ? value : {};
  return Object.fromEntries(Object.entries(source)
    .map(([taskKey, providerId]) => [String(taskKey || '').trim(), String(providerId || '').trim()])
    .filter(([taskKey, providerId]) => PROVIDER_TASK_KEYS.has(taskKey) && providerId));
}

function normalizeSessionTaskFallbackOverrides(value) {
  const source = isPlainObject(value) ? value : {};
  return Object.fromEntries(Object.entries(source)
    .map(([taskKey, providerIds]) => [
      String(taskKey || '').trim(),
      Array.isArray(providerIds) ? providerIds.map((id) => String(id || '').trim()).filter(Boolean) : []
    ])
    .filter(([taskKey, providerIds]) => PROVIDER_TASK_KEYS.has(taskKey) && providerIds.length));
}

function normalizeSessionSettingChoice(value, choices) {
  const normalized = String(value || '').trim();
  return choices.includes(normalized) ? normalized : '';
}

function normalizePositiveInteger(value, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return fallback;
  return Math.floor(number);
}

function normalizeNonNegativeInteger(value, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return Math.max(0, Math.floor(Number(fallback) || 0));
  return Math.floor(number);
}

function maskHeaders(headers) {
  if (!isPlainObject(headers)) return {};
  return Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key, isSensitiveHeaderName(key) && value ? MASKED_SECRET : value])
  );
}

function resolveMaskedHeaders(incomingHeaders, existingHeaders) {
  if (!isPlainObject(incomingHeaders)) return {};
  const existing = isPlainObject(existingHeaders) ? existingHeaders : {};
  return Object.fromEntries(
    Object.entries(incomingHeaders).map(([key, value]) => {
      if (value === MASKED_SECRET && isSensitiveHeaderName(key)) {
        return [key, existing[key] ?? ''];
      }
      return [key, value];
    })
  );
}

function isSensitiveHeaderName(name) {
  const lowerName = String(name || '').toLowerCase();
  return SENSITIVE_HEADER_PATTERNS.some((pattern) => lowerName.includes(pattern));
}
