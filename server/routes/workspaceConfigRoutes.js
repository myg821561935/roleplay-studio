import crypto from 'node:crypto';
import { writeJson } from '../lib/http.js';
import { normalizePersona } from '../config/configService.js';
import { retrieveCards } from '../agent/memoryRetriever.js';
import { expandMacros } from '../agent/macroEngine.js';
import { createWorldBookEntryFromFact, normalizeFactCards, worldBookIdentity } from '../agent/factCards.js';
import { markReviewedFactChanges } from '../agent/factProvenance.js';
import { ApiError, readRequestJson, validateMutatingRequest } from './http.js';
import {
  getApiSession,
  isPlainObject,
  normalizeSessionSettings,
  saveSessionConfigField,
  withApiSessionLock
} from './sessionRouteHelpers.js';

export async function handleWorkspaceConfigRoutes({
  req,
  res,
  url,
  configService,
  sessionService,
  agentService
}) {
  if (req.method === 'PUT' && url.pathname === '/api/session/settings') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const result = await saveSessionSettings({ sessionService, body });
    writeJson(res, 200, result);
    return true;
  }

  if (req.method === 'PUT' && url.pathname === '/api/prompt-modules') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const promptModulePayload = body.promptModules ?? [];
    if (!Array.isArray(promptModulePayload)) throw new ApiError(400, 'INVALID_PROMPT_MODULES');
    const result = body.sessionId
      ? await saveSessionConfigField({ sessionService, configService, sessionId: body.sessionId, field: 'promptModules', value: promptModulePayload })
      : { promptModules: await configService.savePromptModules(promptModulePayload) };
    writeJson(res, 200, result);
    return true;
  }

  if (req.method === 'PUT' && url.pathname === '/api/world-book') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const worldBookPayload = body.worldBook ?? [];
    if (!Array.isArray(worldBookPayload)) throw new ApiError(400, 'INVALID_WORLD_BOOK');
    const result = body.sessionId
      ? await saveSessionConfigField({ sessionService, configService, sessionId: body.sessionId, field: 'worldBook', value: worldBookPayload })
      : { worldBook: await configService.saveWorldBook(worldBookPayload) };
    writeJson(res, 200, result);
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/world-book/trigger-test') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const worldBook = Array.isArray(body.worldBook) ? body.worldBook : [];
    const query = String(body.query || '');
    const maxCards = Number(body.maxCards ?? 50);
    const triggered = retrieveCards({ query, worldBook, memoryCards: [], maxCards, maxRecursionDepth: 1 });
    writeJson(res, 200, { triggered, total: triggered.length });
    return true;
  }

  if (req.method === 'PUT' && url.pathname === '/api/memory/facts') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const result = await saveMemoryFacts({ sessionService, body });
    writeJson(res, 200, result);
    return true;
  }

  const memoryFactPromoteRoute = matchMemoryFactPromoteRoute(url.pathname);
  if (memoryFactPromoteRoute && req.method === 'POST') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const result = await promoteMemoryFact({
      sessionService,
      agentService,
      body,
      factId: memoryFactPromoteRoute.factId
    });
    writeJson(res, 200, result);
    return true;
  }

  if (req.method === 'PUT' && url.pathname === '/api/character-card') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const characterCardPayload = body.characterCard ?? {};
    if (!isPlainObject(characterCardPayload)) throw new ApiError(400, 'INVALID_CHARACTER_CARD');
    const result = body.sessionId
      ? await saveSessionConfigField({ sessionService, configService, sessionId: body.sessionId, field: 'characterCard', value: characterCardPayload })
      : { characterCard: await configService.saveCharacterCard(characterCardPayload) };
    writeJson(res, 200, result);
    return true;
  }

  if (req.method === 'PUT' && url.pathname === '/api/persona') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const personaPayload = body.persona ?? {};
    if (!isPlainObject(personaPayload)) {
      throw new ApiError(400, 'INVALID_PERSONA');
    }
    const persona = normalizePersona(personaPayload);
    const result = body.sessionId
      ? await saveSessionConfigField({
        sessionService,
        configService,
        sessionId: body.sessionId,
        field: 'persona',
        value: persona
      })
      : { persona: await configService.savePersona(persona) };
    writeJson(res, 200, result);
    return true;
  }

  if (req.method === 'PUT' && url.pathname === '/api/quick-replies') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const quickReplies = await configService.saveQuickReplies(body.quickReplies || []);
    writeJson(res, 200, { quickReplies });
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/prompt-presets') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    if (!Array.isArray(body.promptModules)) throw new ApiError(400, 'INVALID_PROMPT_MODULES');
    const config = await configService.getAll();
    const presets = Array.isArray(config.promptPresets) ? config.promptPresets : [];
    const newPreset = {
      id: `prompt-preset-${crypto.randomUUID()}`,
      name: String(body.name || '未命名预设').trim().slice(0, 30),
      promptModules: body.promptModules,
      createdAt: new Date().toISOString()
    };
    const savedPresets = await configService.savePromptPresets([...presets, newPreset]);
    const savedPreset = savedPresets.find((preset) => preset.id === newPreset.id);
    writeJson(res, 200, { promptPresets: savedPresets, preset: savedPreset });
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/prompt-presets/apply') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const config = await configService.getAll();
    const presets = Array.isArray(config.promptPresets) ? config.promptPresets : [];
    const preset = presets.find((p) => p.id === body.id);
    if (!preset) {
      writeJson(res, 404, { error: 'PRESET_NOT_FOUND' });
      return true;
    }
    const applied = body.sessionId
      ? await saveSessionConfigField({
        sessionService,
        configService,
        sessionId: body.sessionId,
        field: 'promptModules',
        value: preset.promptModules
      })
      : { promptModules: await configService.savePromptModules(preset.promptModules) };
    writeJson(res, 200, { ...applied, promptPresets: presets });
    return true;
  }

  if (req.method === 'DELETE' && url.pathname === '/api/prompt-presets') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const config = await configService.getAll();
    const presets = Array.isArray(config.promptPresets) ? config.promptPresets : [];
    const updated = presets.filter((p) => p.id !== body.id);
    await configService.savePromptPresets(updated);
    writeJson(res, 200, { promptPresets: updated });
    return true;
  }

  if (req.method === 'PUT' && url.pathname === '/api/group-members') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    if (!Array.isArray(body.groupMembers)) throw new ApiError(400, 'INVALID_GROUP_MEMBERS');
    const rawStrategy = body.groupSpeakerStrategy ? String(body.groupSpeakerStrategy).trim() : '';
    const strategy = ['talkativeness', 'natural', 'list-order', 'manual'].includes(rawStrategy) ? rawStrategy : null;
    const result = body.sessionId
      ? await saveSessionConfigField({
        sessionService,
        configService,
        sessionId: body.sessionId,
        field: 'groupMembers',
        value: body.groupMembers
      })
      : { groupMembers: await configService.saveGroupMembers(body.groupMembers) };
    if (strategy) {
      const targetSessionId = body.sessionId || 'main';
      await withApiSessionLock(sessionService, targetSessionId, async () => {
        const session = await getApiSession(sessionService, targetSessionId);
        session.settings = normalizeSessionSettings({
          ...(session.settings || {}),
          groupSpeakerStrategy: strategy
        });
        session.updatedAt = new Date().toISOString();
        await sessionService.saveSession(session);
      });
    }
    writeJson(res, 200, { ...result, groupSpeakerStrategy: strategy });
    return true;
  }

  if (req.method === 'PUT' && url.pathname === '/api/macro-templates') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const saved = await configService.saveMacroTemplates(body.macroTemplates || []);
    writeJson(res, 200, { macroTemplates: saved });
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/macro/expand') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const config = await configService.getAll();
    const context = {
      user: config.persona?.enabled ? (config.persona.name || '用户') : '用户',
      characterCard: config.characterCard,
      persona: config.persona,
      messages: [],
      userMessage: body.text || '',
      worldBook: config.worldBook,
      templates: config.macroTemplates,
      customArrays: body.customArrays || {}
    };
    const expanded = expandMacros(String(body.text || ''), context);
    writeJson(res, 200, { expanded });
    return true;
  }

  if (req.method === 'PUT' && url.pathname === '/api/vector-memory') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const saved = await configService.saveVectorMemory(body.vectorMemory || {});
    writeJson(res, 200, { vectorMemory: saved });
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/vector-memory/search') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const sessionId = String(body.sessionId || 'main');
    const query = String(body.query || '').trim();
    const topK = Number(body.topK) || 5;
    const session = await getApiSession(sessionService, sessionId);
    await agentService.vectorMemoryService?.indexMessages({ sessionId, messages: session.messages });
    const hits = await agentService.vectorMemoryService?.search({ sessionId, query, topK }) || [];
    writeJson(res, 200, { hits });
    return true;
  }

  if (req.method === 'GET' && url.pathname === '/api/vector-memory/stats') {
    const sessionId = url.searchParams.get('sessionId') || 'main';
    const stats = agentService.vectorMemoryService?.getStats(sessionId) || { indexed: 0, enabled: false };
    const config = await configService.getAll();
    const provider = config.providers?.providers?.find((p) => p.id === (config.vectorMemory?.providerId || config.providers?.activeProviderId)) || config.providers?.providers?.[0];
    stats.configured = Boolean(config.vectorMemory?.enabled);
    stats.providerReady = Boolean(provider);
    writeJson(res, 200, { stats });
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/vector-memory/rebuild') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const sessionId = String(body.sessionId || 'main');
    const session = await getApiSession(sessionService, sessionId);
    agentService.vectorMemoryService?.dropIndex(sessionId);
    const result = await agentService.vectorMemoryService?.indexMessages({ sessionId, messages: session.messages }) || { indexed: 0 };
    writeJson(res, 200, result);
    return true;
  }

  return false;
}

async function saveSessionSettings({ sessionService, body }) {
  if (!isPlainObject(body.settings)) throw new ApiError(400, 'INVALID_SESSION_SETTINGS');
  const sessionId = body.sessionId || 'main';
  return withApiSessionLock(sessionService, sessionId, async () => {
    const session = await getApiSession(sessionService, sessionId);
    session.settings = normalizeSessionSettings({
      ...session.settings,
      ...body.settings
    });
    session.updatedAt = new Date().toISOString();
    await sessionService.saveSession(session);
    return { session };
  });
}

async function saveMemoryFacts({ sessionService, body }) {
  const factsPayload = body.facts ?? [];
  if (!Array.isArray(factsPayload)) throw new ApiError(400, 'INVALID_MEMORY_FACTS');
  const sessionId = body.sessionId || 'main';
  return withApiSessionLock(sessionService, sessionId, async () => {
    const session = await getApiSession(sessionService, sessionId);
    const facts = markReviewedFactChanges(normalizeFactCards(factsPayload), session.memory?.memoryCards || []);
    session.memory = {
      ...session.memory,
      memoryCards: facts
    };
    session.updatedAt = new Date().toISOString();
    await sessionService.saveSession(session);
    return { facts, session };
  });
}

async function promoteMemoryFact({ sessionService, agentService, body, factId }) {
  const sessionId = body.sessionId || 'main';
  return withApiSessionLock(sessionService, sessionId, async () => {
    const session = await getApiSession(sessionService, sessionId);
    const facts = normalizeFactCards(session.memory?.memoryCards || []);
    const fact = facts.find((item) => item.id === factId);
    if (!fact) throw new ApiError(404, 'MEMORY_FACT_NOT_FOUND');

    const nextEntry = createWorldBookEntryFromFact(fact);
    const activeConfig = await agentService.resolveSessionConfig(session);
    const existingWorldBook = Array.isArray(activeConfig.worldBook) ? activeConfig.worldBook : [];
    const existingKeys = new Set(existingWorldBook.map(worldBookIdentity));
    if (!existingKeys.has(worldBookIdentity(nextEntry))) {
      activeConfig.worldBook = [...existingWorldBook, nextEntry];
      session.config = activeConfig;
      await sessionService.saveSession(session);
    }

    return { fact, worldBook: activeConfig.worldBook };
  });
}

function matchMemoryFactPromoteRoute(pathname) {
  const match = pathname.match(/^\/api\/memory\/facts\/([^/]+)\/promote$/);
  if (!match) return null;
  return { factId: decodeURIComponent(match[1]) };
}
