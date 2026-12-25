import { writeJson } from '../lib/http.js';
import { assemblePrompt } from '../agent/promptAssembler.js';
import { buildPromptComparison } from '../agent/promptComparison.js';
import { listAgentProfiles } from '../authoring/agentProfiles.js';
import {
  applyPromiseQuickAction,
  buildSessionDirectorRadarSnapshot
} from '../memory/foreshadowingRadar.js';
import {
  adoptWorldInfoRecommendation,
  recommendWorldInfoEntries
} from '../memory/worldInfoRecommender.js';
import { buildEditableSessionConfig, buildSessionScopedConfig } from '../config/sessionScopedConfig.js';
import { expandMacros } from '../agent/macroEngine.js';
import { summarizeAllUsage, summarizeSessionUsage } from '../services/usageService.js';
import { applyMvuPatch, extractLightFrontendRuntime } from '../compat/lightFrontendRuntime.js';
import { applyRegexTransformsToSession, extractRegexTransformsFromResource } from '../compat/safeRegexRuntime.js';
import { resetScriptGovernanceForImportedSession } from '../security/scriptGovernance.js';
import { ApiError, readRequestJson, validateMutatingRequest } from './http.js';
import {
  createSessionFromContentPack,
  resolveContentPack,
  withRuleSystem
} from './contentPackRoutes.js';
import {
  callSimulationApi,
  clampApiInteger,
  getApiSession,
  getEditableSessionConfig,
  maskConfig,
  withApiSessionLock
} from './sessionRouteHelpers.js';

export async function handleSessionWorkspaceRoutes({
  req,
  res,
  url,
  configService,
  sessionService,
  storyProjectService,
  authoringService,
  worldSimulationService,
  assetService,
  resourceLibraryService
}) {
  if (req.method === 'GET' && url.pathname === '/api/state') {
    const sessionId = url.searchParams.get('sessionId') || 'main';
    const [globalConfig, session] = await Promise.all([
      configService.getAll(),
      getApiSession(sessionService, sessionId)
    ]);
    writeJson(res, 200, { config: maskConfig(buildSessionScopedConfig(globalConfig, session)), session: withRuleSystem(session) });
    return true;
  }

  if (req.method === 'GET' && url.pathname === '/api/sessions') {
    const sessions = await sessionService.listSessions();
    const sessionSummaries = await sessionService.listSessionSummaries(sessions);
    writeJson(res, 200, { sessions, sessionSummaries });
    return true;
  }

  if (req.method === 'GET' && url.pathname === '/api/agent-profiles') {
    writeJson(res, 200, { profiles: listAgentProfiles() });
    return true;
  }

  if (req.method === 'GET' && url.pathname === '/api/usage') {
    const usage = await getUsageSummary({
      sessionService,
      scope: url.searchParams.get('scope') || 'session',
      sessionId: url.searchParams.get('sessionId') || 'main'
    });
    writeJson(res, 200, { usage });
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/sessions') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);

    const config = { characterCard: {}, worldBook: [], promptModules: [] };
    let selectedPack;
    let project;

    if (body.projectId) {
      project = await storyProjectService.getProject(body.projectId);
      if (!project) throw new ApiError(404, 'STORY_PROJECT_NOT_FOUND');
      if (project.lifecycle?.state === 'detached' || !project.basePackId) {
        throw new ApiError(409, 'STORY_PROJECT_DETACHED');
      }
      selectedPack = await resolveContentPack(resourceLibraryService, project.basePackId);
      if (!selectedPack) throw new ApiError(404, 'CONTENT_PACK_NOT_FOUND');
    } else if (body.packId) {
      selectedPack = await resolveContentPack(resourceLibraryService, body.packId);
      if (!selectedPack) throw new ApiError(404, 'CONTENT_PACK_NOT_FOUND');
    }

    if (selectedPack) {
      const session = await createSessionFromContentPack({
        sessionService,
        worldSimulationService,
        pack: selectedPack,
        body,
        project
      });
      if (project) await storyProjectService.attachSession(project.id, session.id);
      writeJson(res, 200, { session });
      return true;
    }

    const assets = await assetService.listAssets();
    const char = assets.characters.find((c) => c.id === body.characterCardId);
    if (char) config.characterCard = char;

    const wbs = assets.worldBooks.filter((wb) => (body.worldBookIds || []).includes(wb.id));
    config.worldBook = wbs.flatMap((wb) => wb.entries || []);

    const prompts = assets.promptModules.filter((p) => (body.promptModuleIds || []).includes(p.id));
    config.promptModules = prompts;

    const session = await sessionService.createSessionWithConfig({
      id: body.id,
      title: body.title || '新的故事',
      config
    });
    worldSimulationService.prepareSession(session, {
      characterCard: config.characterCard,
      characterPresets: []
    });
    await sessionService.saveSession(session);

    writeJson(res, 200, { session });
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/sessions/import') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const session = await importSession({ sessionService, body });
    writeJson(res, 200, { session });
    return true;
  }

  const sessionDeleteMatch = req.method === 'DELETE' && url.pathname.match(/^\/api\/sessions\/([^/]+)$/);
  if (sessionDeleteMatch) {
    validateMutatingRequest(req);
    const sessionId = decodeURIComponent(sessionDeleteMatch[1]);
    try {
      const result = await sessionService.deleteSession(sessionId);
      if (!result) throw new ApiError(404, 'SESSION_NOT_FOUND');
      if (result.storyProjectId) {
        try {
          const project = await storyProjectService.getProject(result.storyProjectId);
          if (project) {
            project.sessionIds = (project.sessionIds || []).filter((id) => id !== result.id);
            if (project.activeSessionId === result.id) {
              project.activeSessionId = project.sessionIds.at(-1) || '';
            }
            await storyProjectService.saveProject(project);
          }
        } catch { /* project may already be deleted */ }
      }
      writeJson(res, 200, { deleted: true, id: result.id });
    } catch (error) {
      if (error.message === 'CANNOT_DELETE_MAIN_SESSION') throw new ApiError(400, 'CANNOT_DELETE_MAIN_SESSION');
      throw error;
    }
    return true;
  }

  return false;
}

export async function handleSessionSubRoutes({
  req,
  res,
  url,
  sessionId,
  subPath,
  configService,
  sessionService,
  authoringService,
  worldSimulationService,
  resourceLibraryService
}) {
  if (subPath === 'authoring' && req.method === 'GET') {
    writeJson(res, 200, await authoringService.getBySession(sessionId));
    return true;
  }

  if (subPath === 'authoring' && req.method === 'PUT') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    writeJson(res, 200, await authoringService.saveBySession(sessionId, body));
    return true;
  }

  if (subPath === 'authoring/radar' && req.method === 'GET') {
    const [session, globalConfig] = await Promise.all([
      getApiSession(sessionService, sessionId),
      configService.getAll()
    ]);
    const scopedConfig = buildSessionScopedConfig(globalConfig, session);
    const radar = buildSessionDirectorRadarSnapshot(session, scopedConfig, {
      query: url.searchParams.get('q') || ''
    });
    radar.worldInfoRecommendations = recommendWorldInfoEntries(session, scopedConfig);
    writeJson(res, 200, { radar });
    return true;
  }

  if (subPath === 'worldbook/recommendations' && req.method === 'GET') {
    const [session, globalConfig] = await Promise.all([
      getApiSession(sessionService, sessionId),
      configService.getAll()
    ]);
    const scopedConfig = buildSessionScopedConfig(globalConfig, session);
    writeJson(res, 200, {
      recommendations: recommendWorldInfoEntries(session, scopedConfig)
    });
    return true;
  }

  if (subPath === 'worldbook/recommendations/adopt' && req.method === 'POST') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const globalConfig = await configService.getAll();
    const output = await withApiSessionLock(sessionService, sessionId, async () => {
      const session = await getApiSession(sessionService, sessionId);
      const scopedConfig = buildSessionScopedConfig(globalConfig, session);
      if (body.dismissKey) {
        session.memory = session.memory && typeof session.memory === 'object' ? session.memory : {};
        const prev = Array.isArray(session.memory.dismissedWorldInfoKeys) ? session.memory.dismissedWorldInfoKeys : [];
        session.memory.dismissedWorldInfoKeys = [...new Set([...prev, String(body.dismissKey)])].slice(-200);
        session.updatedAt = new Date().toISOString();
        await sessionService.saveSession(session);
        const nextScoped = buildSessionScopedConfig(globalConfig, session);
        return { dismissed: true, recommendations: recommendWorldInfoEntries(session, nextScoped) };
      }
      const baseWorldBook = Array.isArray(session.config?.worldBook) && session.config.worldBook.length
        ? session.config.worldBook
        : (Array.isArray(scopedConfig.worldBook) ? scopedConfig.worldBook : []);
      let adopted;
      try {
        adopted = adoptWorldInfoRecommendation(baseWorldBook, body.candidate || {});
      } catch (error) {
        if (error.message === 'INVALID_WORLDINFO_RECOMMENDATION') {
          throw new ApiError(400, 'INVALID_WORLDINFO_RECOMMENDATION');
        }
        throw error;
      }
      session.config = { ...(session.config || {}), worldBook: adopted.worldBook };
      session.updatedAt = new Date().toISOString();
      await sessionService.saveSession(session);
      const nextScoped = buildSessionScopedConfig(globalConfig, session);
      return {
        adoptedEntry: adopted.entry,
        session: withRuleSystem(session),
        recommendations: recommendWorldInfoEntries(session, nextScoped)
      };
    });
    writeJson(res, 200, output);
    return true;
  }

  if (subPath === 'authoring/promises/quick-action' && req.method === 'POST') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const action = String(body?.action || '');
    if (!['adopt', 'advance', 'fulfill'].includes(action)) {
      throw new ApiError(400, 'INVALID_PROMISE_ACTION');
    }
    const current = await authoringService.getBySession(sessionId);
    let mutated;
    try {
      mutated = applyPromiseQuickAction(current.ledger, body);
    } catch (error) {
      if (['EMPTY_PROMISE_TITLE', 'INVALID_PROMISE_ACTION'].includes(error.message)) {
        throw new ApiError(400, error.message);
      }
      if (error.message === 'PROMISE_NOT_FOUND') {
        throw new ApiError(404, error.message);
      }
      throw error;
    }
    const saved = await authoringService.saveBySession(sessionId, {
      ledger: mutated.ledger,
      agentProfileId: current.agentProfileId
    });
    const globalConfig = await configService.getAll();
    const scopedConfig = buildSessionScopedConfig(globalConfig, saved.session);
    const radar = buildSessionDirectorRadarSnapshot(saved.session, scopedConfig, {
      query: url.searchParams.get('q') || ''
    });
    writeJson(res, 200, { ...saved, affectedId: mutated.affectedId, radar });
    return true;
  }

  if (subPath === 'simulation' && req.method === 'GET') {
    const director = url.searchParams.get('view') !== 'public';
    writeJson(res, 200, {
      snapshot: await worldSimulationService.getSnapshot(sessionId, { director })
    });
    return true;
  }

  if (subPath === 'light-frontend/mvu' && req.method === 'PATCH') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    try {
      const result = await sessionService.mutateSession(sessionId, async (session) => {
        const current = session.memory?.lightFrontendState || session.config?.lightFrontend?.mvu || {};
        const next = applyMvuPatch(current, body.patch ?? body.operations, {
          expectedRevision: body.expectedRevision
        });
        session.memory = { ...(session.memory || {}), lightFrontendState: next };
        session.updatedAt = new Date().toISOString();
        return session;
      });
      writeJson(res, 200, { mvu: result.memory.lightFrontendState, session: withRuleSystem(result) });
      return true;
    } catch (error) {
      if (error.message === 'Invalid session id') throw new ApiError(400, 'INVALID_SESSION_ID');
      if (error.code === 'MVU_REVISION_CONFLICT' || error.message === 'MVU_REVISION_CONFLICT') {
        throw new ApiError(409, 'MVU_REVISION_CONFLICT', String(error.currentRevision ?? ''));
      }
      throw new ApiError(400, error.message || 'INVALID_MVU_PATCH');
    }
  }

  if (subPath === 'events' && req.method === 'GET') {
    const director = url.searchParams.get('view') !== 'public';
    const limit = clampApiInteger(url.searchParams.get('limit'), 1, 1000, 200);
    writeJson(res, 200, await worldSimulationService.listEvents(sessionId, { director, limit }));
    return true;
  }

  if (subPath === 'actions/preview' && req.method === 'POST') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    writeJson(res, 200, await callSimulationApi(() => worldSimulationService.previewActions(
      sessionId,
      body.envelope ?? body.actions ?? body,
      { director: body.view !== 'public' }
    )));
    return true;
  }

  if (subPath === 'actions/commit' && req.method === 'POST') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    writeJson(res, 200, await callSimulationApi(() => worldSimulationService.commitActions(
      sessionId,
      body.envelope ?? body.actions ?? body,
      {
        actor: String(body.actor || 'creator'),
        kind: String(body.kind || 'manual-action'),
        director: body.view !== 'public'
      }
    )));
    return true;
  }

  if (subPath === 'simulation/actors' && req.method === 'PUT') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    if (!Array.isArray(body.actors)) throw new ApiError(400, 'SIMULATION_ACTORS_INVALID');
    writeJson(res, 200, {
      snapshot: await callSimulationApi(() => worldSimulationService.saveActors(
        sessionId,
        body.actors,
        { director: body.view !== 'public' }
      ))
    });
    return true;
  }

  if (subPath === 'simulation/advance' && req.method === 'POST') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const minutes = clampApiInteger(body.minutes, 1, 525600, 60);
    writeJson(res, 200, await callSimulationApi(() => worldSimulationService.advance(sessionId, {
      minutes,
      reason: String(body.reason || '创作者推进时间'),
      director: body.view !== 'public'
    })));
    return true;
  }

  if (subPath === 'prompt-preview' && req.method === 'POST') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const [globalConfig, session] = await Promise.all([
      configService.getAll(),
      getApiSession(sessionService, sessionId)
    ]);
    const activeConfig = buildEditableSessionConfig(globalConfig, session);
    const generationType = String(body.generationType || 'normal') === 'continue' ? 'continue' : 'normal';
    const previewMessage = String(body.content ?? '').trim();
    worldSimulationService.prepareSession(session, {
      characterCard: activeConfig.characterCard,
      characterPresets: activeConfig.characterPresets,
      groupMembers: activeConfig.groupMembers,
      worldBook: activeConfig.worldBook,
      worldSystems: activeConfig.worldSystems
    });
    const assemble = (overrides = {}) => assemblePrompt({
      promptModules: activeConfig.promptModules,
      characterCard: activeConfig.characterCard,
      worldBook: activeConfig.worldBook,
      memory: session.memory,
      authoring: session.authoring,
      messages: session.messages,
      userMessage: generationType === 'continue' ? '' : previewMessage,
      persona: activeConfig.persona,
      groupMembers: activeConfig.groupMembers,
      templates: globalConfig.macroTemplates,
      customArrays: globalConfig.customArrays,
      lightFrontend: activeConfig.lightFrontend,
      activationContext: { seed: session.id || sessionId, generationType },
      options: { ...session.settings, inspectPromptChanges: true, ...overrides }
    });
    if (body.compareModes === true) {
      writeJson(res, 200, { comparison: buildPromptComparison({ session, providers: globalConfig.providers, generationType, content: previewMessage, assemble }) });
      return true;
    }
    const assembled = assemble();
    writeJson(res, 200, {
      tokenEstimate: assembled.tokenEstimate,
      promptStudio: assembled.sections.promptStudio,
      request: { messages: assembled.messages }
    });
    return true;
  }

  if (subPath === 'export' && req.method === 'GET') {
    const format = url.searchParams.get('format') || 'json';
    const session = await getApiSession(sessionService, sessionId);
    if (format === 'json') {
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="${encodeURIComponent(sessionId)}.json"`
      });
      res.end(JSON.stringify(session, null, 2));
      return true;
    }
    const text = formatSessionAsText(session, format === 'md');
    res.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': `attachment; filename="${encodeURIComponent(sessionId)}.${format === 'md' ? 'md' : 'txt'}`
    });
    res.end(text);
    return true;
  }

  if (subPath === 'regex-runtime' && req.method === 'POST') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const replace = body.replace === true;
    let transforms = [];

    if (Array.isArray(body.rules)) {
      const runtime = extractLightFrontendRuntime({ extensions: { regex_scripts: body.rules } });
      transforms = runtime.regexTransforms;
    } else if (body.resourceId) {
      const resource = await resourceLibraryService.getResource(body.resourceId);
      if (!resource) throw new ApiError(404, 'RESOURCE_NOT_FOUND');
      const extracted = extractRegexTransformsFromResource(resource);
      transforms = extracted.transforms;
    } else {
      throw new ApiError(400, 'INVALID_REGEX_RUNTIME_REQUEST');
    }

    let appliedResult;
    const savedSession = await withApiSessionLock(sessionService, sessionId, async () => {
      const session = await getApiSession(sessionService, sessionId);
      session.config = await getEditableSessionConfig({ configService, session });
      appliedResult = applyRegexTransformsToSession(session, transforms, { replace });
      await sessionService.saveSession(session);
      return session;
    });
    writeJson(res, 200, {
      applied: appliedResult.applied,
      skipped: appliedResult.skipped,
      total: appliedResult.total,
      session: withRuleSystem(savedSession)
    });
    return true;
  }

  const openingGreetingMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/opening-greeting$/);
  if (req.method === 'POST' && openingGreetingMatch) {
    validateMutatingRequest(req);
    const sessionId = decodeURIComponent(openingGreetingMatch[1]);
    const body = await readRequestJson(req);
    const targetIndex = Number(body.greetingIndex);
    if (!Number.isInteger(targetIndex) || targetIndex < 0) {
      throw new ApiError(400, 'INVALID_GREETING_INDEX');
    }

    const globalConfig = await configService.getAll();
    const savedSession = await withApiSessionLock(sessionService, sessionId, async () => {
      const session = await getApiSession(sessionService, sessionId, { hydrateKnowledgeGraph: false });
      const messages = Array.isArray(session.messages) ? session.messages : [];
      const hasFollowUpTurns = messages.some((m) => m?.role === 'user' && m.kind !== 'journey-setup');
      const assistantMessages = messages.filter((m) => m?.role === 'assistant');
      if (hasFollowUpTurns || assistantMessages.length > 1) {
        throw new ApiError(409, 'OPENING_GREETING_LOCKED');
      }

      const card = session.config?.characterCard?.name ? session.config.characterCard : (globalConfig.characterCard || {});
      const rawCandidates = [card.firstMessage, ...(Array.isArray(card.alternateGreetings) ? card.alternateGreetings : [])]
        .map((item) => String(item || '').trim())
        .filter(Boolean);
      const greetings = [...new Set(rawCandidates)];
      if (!greetings.length) throw new ApiError(404, 'OPENING_GREETINGS_EMPTY');
      const resolvedIndex = Math.min(targetIndex, greetings.length - 1);
      const personaName = session.config?.persona?.name || globalConfig.persona?.name || '旅人';
      const charName = card.name || '角色';
      const expandedList = greetings.map((item) => expandMacros(item, {
        user: personaName,
        characterCard: card,
        persona: session.config?.persona || globalConfig.persona || { name: personaName }
      }));

      if (assistantMessages.length === 1) {
        assistantMessages[0].swipes = expandedList;
        assistantMessages[0].activeSwipeIndex = resolvedIndex;
        assistantMessages[0].content = expandedList[resolvedIndex];
      } else {
        messages.push({
          id: `assistant-opening-${Date.now()}`,
          role: 'assistant',
          content: expandedList[resolvedIndex],
          createdAt: new Date().toISOString(),
          swipes: expandedList,
          activeSwipeIndex: resolvedIndex
        });
        session.messages = messages;
      }
      await sessionService.saveSession(session);
      return session;
    });
    writeJson(res, 200, { session: withRuleSystem(savedSession) });
    return true;
  }

  return false;
}

async function getUsageSummary({ sessionService, scope, sessionId }) {
  if (String(scope || '').toLowerCase() === 'all') {
    const sessions = await sessionService.listSessionsForUsage();
    return summarizeAllUsage(sessions);
  }

  const session = await getApiSession(sessionService, sessionId || 'main', { hydrateKnowledgeGraph: false });
  return summarizeSessionUsage(session);
}

function formatSessionAsText(session, useMarkdown) {
  const title = String(session?.title || session?.id || '未命名会话');
  const messages = Array.isArray(session?.messages) ? session.messages : [];
  const lines = [];

  lines.push(useMarkdown ? `# ${title}` : title);
  lines.push('');

  for (const message of messages) {
    if (message.excluded) continue;
    const role = message.role === 'user' ? '用户' : 'Agent';
    const time = message.createdAt ? new Date(message.createdAt).toLocaleString('zh-CN') : '';
    const content = String(message.content || '').trim();
    if (useMarkdown) {
      lines.push(`## ${role}${time ? `  \n*${time}*` : ''}`);
    } else {
      lines.push(`${role}${time ? ` (${time})` : ''}:`);
    }
    lines.push(content);
    lines.push('');
  }

  return lines.join('\n').trim();
}

async function importSession({ sessionService, body }) {
  if (!body.session || typeof body.session !== 'object') {
    throw new ApiError(400, 'INVALID_SESSION_DATA');
  }
  const source = body.session;
  const sessionId = String(body.id || source.id || `imported-${Date.now()}`);
  const session = {
    id: sessionId,
    title: String(source.title || '导入的会话'),
    createdAt: source.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    messages: Array.isArray(source.messages) ? source.messages : [],
    memory: source.memory || null,
    settings: source.settings || { providerId: '', recentPairs: 8, maxPromptTokens: 8000, maxInjectedCards: 5, narrativeMode: 'stable', roleplayMode: 'dm' },
    config: source.config || undefined,
    storyProjectId: String(source.storyProjectId || ''),
    basePackId: String(source.basePackId || '')
  };
  resetScriptGovernanceForImportedSession(session);
  await sessionService.saveSession(session);
  return session;
}
