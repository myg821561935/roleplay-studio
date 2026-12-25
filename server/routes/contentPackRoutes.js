import { writeJson } from '../lib/http.js';
import { estimateTokens } from '../agent/token.js';
import { getContentPack, getRuleSystemForGenre, listContentPackCharacters, listContentPackSummaries } from '../config/contentPacks.js';
import { normalizeLightFrontendRuntime } from '../compat/lightFrontendRuntime.js';
import { executeDeclarativeLifecycle } from '../compat/declarativeLifecycle.js';
import { ApiError, readRequestJson, validateMutatingRequest } from './http.js';
import { getApiSession, isPlainObject, withApiSessionLock } from './sessionRouteHelpers.js';

export async function handleContentPackRoutes({
  req,
  res,
  url,
  configService,
  sessionService,
  resourceLibraryService,
  worldSimulationService
}) {
  if (req.method === 'GET' && url.pathname === '/api/content-packs') {
    const customPacks = await resourceLibraryService.listPacks();
    writeJson(res, 200, { contentPacks: [...listContentPackSummaries(), ...customPacks] });
    return true;
  }

  const contentPackExportRoute = matchContentPackExportRoute(url.pathname);
  if (contentPackExportRoute && req.method === 'GET') {
    const bundle = await resourceLibraryService.exportPackBundle(contentPackExportRoute.packId);
    if (!bundle) throw new ApiError(404, 'CONTENT_PACK_NOT_FOUND');
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="${encodeURIComponent(bundle.manifest.id)}-${bundle.manifest.version}.json"`,
      'cache-control': 'no-store'
    });
    res.end(`${JSON.stringify(bundle, null, 2)}\n`);
    return true;
  }

  const contentPackCharactersRoute = matchContentPackCharactersRoute(url.pathname);
  if (contentPackCharactersRoute && req.method === 'GET') {
    let characterPresets = listContentPackCharacters(contentPackCharactersRoute.packId);
    if (!characterPresets) {
      const pack = await resourceLibraryService.getPack(contentPackCharactersRoute.packId);
      if (pack) {
        characterPresets = [{
          id: `${pack.id}_default_character`,
          name: pack.characterCard?.name || '未命名角色',
          role: pack.characterCard?.role || '',
          characterCard: pack.characterCard
        }];
      }
    }
    if (!characterPresets) throw new ApiError(404, 'CONTENT_PACK_NOT_FOUND');
    writeJson(res, 200, { characterPresets });
    return true;
  }

  const contentPackApplyRoute = matchContentPackApplyRoute(url.pathname);
  if (contentPackApplyRoute && req.method === 'POST') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const result = await applyContentPack({
      configService,
      sessionService,
      body,
      packId: contentPackApplyRoute.packId,
      resourceLibraryService,
      worldSimulationService
    });
    writeJson(res, 200, result);
    return true;
  }

  return false;
}

export async function resolveContentPack(resourceLibraryService, packId) {
  return getContentPack(packId) || await resourceLibraryService.getPack(packId);
}

export async function createSessionFromContentPack({ sessionService, worldSimulationService, pack, body = {}, project = null }) {
  const config = {
    contentPackId: pack.id,
    characterCard: structuredClone(pack.characterCard || {}),
    characterPresets: structuredClone(Array.isArray(pack.characterPresets) ? pack.characterPresets : []),
    groupMembers: structuredClone(Array.isArray(pack.groupMembers) ? pack.groupMembers : []),
    worldBook: structuredClone(pack.worldBook || []),
    promptModules: structuredClone(pack.promptModules || []),
    lightFrontend: structuredClone(pack.lightFrontend || {}),
    worldSystems: structuredClone(pack.worldSystems || {})
  };
  const visualPackId = String(
    project?.visualPackId
    || pack.visualPackId
    || pack.resourceManifest?.basePackId
    || pack.id
  );
  const session = await sessionService.createSessionWithConfig({
    id: body.id,
    title: body.title || pack.sessionTitle || pack.title || '新的故事',
    config,
    memory: await withLightFrontendMemory(sessionService, withPackRuleSystem(pack.memory, pack.ruleSystem), pack.lightFrontend),
    storyProjectId: project?.id || '',
    basePackId: pack.id
  });
  const initialSettings = resolvePackInitialSettings(session, config.promptModules, config.worldBook, config.characterCard);
  const runtimePolicy = { ...(project?.runtimePolicy || {}) };
  if (runtimePolicy.maxPromptTokens === 8000 && Number(initialSettings.maxPromptTokens) > 8000) {
    runtimePolicy.maxPromptTokens = initialSettings.maxPromptTokens;
  }
  const settings = {
    ...initialSettings,
    ...runtimePolicy
  };
  session.settings = {
    ...settings,
    visualContentPack: visualPackId,
    ...(pack.stageBackground?.url ? {
      backgroundImage: pack.stageBackground.url,
      backgroundFit: pack.stageBackground.fit || 'portrait',
      backgroundSource: pack.stageBackground.source || 'character-portrait'
    } : {})
  };
  worldSimulationService.prepareSession(session, {
    characterCard: config.characterCard,
    characterPresets: Array.isArray(pack.characterPresets) ? pack.characterPresets : [],
    groupMembers: config.groupMembers,
    worldSystems: config.worldSystems
  });
  await sessionService.saveSession(session);
  return session;
}

export function buildStoryProjectBindings(pack) {
  const manifest = pack.resourceManifest || {};
  return {
    protagonistResourceId: manifest.characterResourceId || '',
    npcResourceIds: [],
    loreModuleIds: manifest.worldBookResourceIds || [],
    ruleModuleIds: [],
    stylePromptIds: manifest.promptResourceIds || [],
    scenarioModuleIds: []
  };
}

export function summarizeResolvedPack(pack) {
  return {
    id: pack.id,
    title: pack.title,
    description: pack.description,
    sessionTitle: pack.sessionTitle,
    characterName: pack.characterCard?.name || '',
    characterPortrait: structuredClone(pack.characterCard?.portrait || null),
    stageBackground: structuredClone(pack.stageBackground || null),
    custom: pack.custom === true,
    visualPackId: pack.visualPackId || pack.resourceManifest?.basePackId || pack.id,
    basePackId: pack.resourceManifest?.basePackId || '',
    manifest: pack.manifest || null,
    version: pack.manifest?.version || '1.0.0',
    counts: {
      promptModules: pack.promptModules?.length || 0,
      worldBook: pack.worldBook?.length || 0,
      memoryCards: pack.memory?.memoryCards?.length || 0,
      characterPresets: 1
    }
  };
}

export function withRuleSystem(session) {
  const next = structuredClone(session);
  if (next.memory?.ruleSystem) return next;
  const genre = next.memory?.worldState?.flags?.genre;
  const ruleSystem = getRuleSystemForGenre(genre);
  if (!ruleSystem) return next;
  next.memory = {
    ...(next.memory || {}),
    ruleSystem
  };
  return next;
}

async function applyContentPack({ sessionService, body, packId, resourceLibraryService, worldSimulationService }) {
  const pack = await resolveContentPack(resourceLibraryService, packId);
  if (!pack) throw new ApiError(404, 'CONTENT_PACK_NOT_FOUND');
  const readiness = await resourceLibraryService.inspectPackStartReadiness?.(pack.id);
  if (pack.custom === true && readiness?.canStartNewStory !== true) {
    throw new ApiError(409, 'CONTENT_PACK_COMPATIBILITY_REVIEW_REQUIRED', readiness?.status || 'unavailable');
  }
  const compatibility = await resourceLibraryService.inspectPackCompatibility(pack);
  if (!compatibility.canInstall) {
    throw new ApiError(
      409,
      'CONTENT_PACK_INCOMPATIBLE',
      compatibility.blockingIssues.map((item) => item.code).join(',')
    );
  }

  const sessionId = body.sessionId || 'main';
  const promptModules = structuredClone(pack.promptModules || []);
  const worldBook = structuredClone(pack.worldBook || []);
  const characterCard = structuredClone(pack.characterCard || {});

  const nextSession = await withApiSessionLock(sessionService, sessionId, async () => {
    const session = await getApiSession(sessionService, sessionId);
    const candidate = {
      ...session,
      title: pack.sessionTitle || session.title,
      updatedAt: new Date().toISOString(),
      config: {
        ...(isPlainObject(session.config) ? session.config : {}),
        contentPackId: pack.id,
        promptModules,
        worldBook,
        characterCard,
        lightFrontend: structuredClone(pack.lightFrontend || {}),
        characterPresets: Array.isArray(pack.characterPresets) ? structuredClone(pack.characterPresets) : [],
        groupMembers: Array.isArray(pack.groupMembers) ? structuredClone(pack.groupMembers) : [],
        worldSystems: structuredClone(pack.worldSystems || {})
      },
      memory: await withLightFrontendMemory(sessionService, withPackRuleSystem(pack.memory, pack.ruleSystem), pack.lightFrontend),
      messages: Array.isArray(session.messages) ? session.messages : [],
      settings: resolvePackInitialSettings(session, promptModules, pack.worldBook, pack.characterCard)
    };
    worldSimulationService.prepareSession(candidate, {
      characterCard,
      characterPresets: Array.isArray(pack.characterPresets) ? pack.characterPresets : [],
      groupMembers: Array.isArray(pack.groupMembers) ? pack.groupMembers : [],
      worldSystems: pack.worldSystems || {}
    });
    await sessionService.saveSession(candidate);
    return candidate;
  });

  return {
    appliedPack: {
      id: pack.id,
      title: pack.title,
      description: pack.description,
      ruleSystem: pack.ruleSystem,
      custom: pack.custom === true,
      visualPackId: pack.visualPackId || pack.resourceManifest?.basePackId || pack.id,
      stageBackground: structuredClone(pack.stageBackground || null),
      basePackId: pack.resourceManifest?.basePackId || '',
      manifest: pack.manifest || null,
      compatibility: {
        verdict: compatibility.verdict,
        warningCount: compatibility.warnings.length
      }
    },
    promptModules,
    worldBook,
    characterCard,
    session: nextSession
  };
}

function withPackRuleSystem(memory, ruleSystem) {
  return {
    ...structuredClone(memory || {}),
    ruleSystem: structuredClone(ruleSystem)
  };
}

async function withLightFrontendMemory(sessionService, memory, lightFrontend) {
  const runtime = normalizeLightFrontendRuntime(lightFrontend || {});
  const hasLifecycle = Object.keys(runtime.lifecycle?.events || {}).length > 0;
  if (!runtime.mvu.enabled && !hasLifecycle) return memory;
  const initialState = runtime.mvu.enabled
    ? structuredClone(runtime.mvu)
    : { enabled: true, values: {}, revision: 0 };
  // 新会话继承跨会话 global 根（落盘值优先），chat 根从种子开始
  await sessionService.globalMvuStore.mergeIntoSession({ memory: { lightFrontendState: initialState } });
  const imported = executeDeclarativeLifecycle({
    runtime,
    event: 'onImport',
    currentState: initialState
  });
  return {
    ...memory,
    lightFrontendBaseline: structuredClone(imported.state),
    lightFrontendState: structuredClone(imported.state),
    lightFrontendLifecycleReports: [imported.report]
  };
}

function estimatePackBaselineTokens({ promptModules = [], worldBook = [], characterCard = {} } = {}) {
  const moduleTokens = (Array.isArray(promptModules) ? promptModules : [])
    .filter((module) => module && module.enabled !== false)
    .reduce((sum, module) => sum + estimateTokens(module.content || ''), 0);
  const constantLoreTokens = (Array.isArray(worldBook) ? worldBook : [])
    .filter((entry) => entry && entry.enabled !== false && entry.constant === true)
    .reduce((sum, entry) => sum + estimateTokens(entry.content || ''), 0);
  const cardText = [
    characterCard?.description,
    characterCard?.personality,
    characterCard?.scenario,
    characterCard?.firstMessage ?? characterCard?.first_mes,
    characterCard?.systemPrompt ?? characterCard?.system_prompt
  ].filter(Boolean).join('\n');
  return moduleTokens + constantLoreTokens + estimateTokens(cardText);
}

function resolvePackInitialSettings(session, promptModules = [], worldBook = [], characterCard = {}) {
  const baselineTokens = estimatePackBaselineTokens({ promptModules, worldBook, characterCard });
  const recommendedBudget = baselineTokens > 3000
    ? Math.max(48000, Math.ceil((baselineTokens * 2.8) / 1000) * 1000)
    : 32000;
  if (!session?.settings) {
    return {
      recentPairs: 8,
      maxPromptTokens: recommendedBudget,
      maxInjectedCards: 15,
      narrativeMode: 'stable'
    };
  }
  const hasMessages = Array.isArray(session.messages) && session.messages.length > 0;
  const currentBudget = Number(session.settings.maxPromptTokens || 0);
  if (!hasMessages && currentBudget === 8000) {
    return { ...session.settings, maxPromptTokens: recommendedBudget };
  }
  return session.settings;
}

function matchContentPackApplyRoute(pathname) {
  const match = pathname.match(/^\/api\/content-packs\/([^/]+)\/apply$/);
  if (!match) return null;
  return { packId: decodeURIComponent(match[1]) };
}

function matchContentPackExportRoute(pathname) {
  const match = pathname.match(/^\/api\/content-packs\/([^/]+)\/export$/);
  if (!match) return null;
  return { packId: decodeURIComponent(match[1]) };
}

function matchContentPackCharactersRoute(pathname) {
  const match = pathname.match(/^\/api\/content-packs\/([^/]+)\/characters$/);
  if (!match) return null;
  return { packId: decodeURIComponent(match[1]) };
}
