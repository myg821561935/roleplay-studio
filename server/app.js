import { handleHistoryRepairRoutes } from './routes/historyRepairRoutes.js';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { JsonStore } from './lib/jsonStore.js';
import { writeJson } from './lib/http.js';
import { lookupMimeType } from './lib/mimeTypes.js';
import { ConfigService } from './config/configService.js';
import { SessionService } from './services/sessionService.js';
import { AgentService } from './services/agentService.js';
import { AssetService } from './services/assetService.js';
import { ImportSourceError, ImportSourceService } from './services/importSourceService.js';
import { ImportUploadService } from './services/importUploadService.js';
import { buildProviderClient } from './provider/providerRegistry.js';
import { getContentPack, listContentPackSummaries } from './config/contentPacks.js';
import { McpRegistry } from './mcp/mcpRegistry.js';
import { StdioMcpClient } from './mcp/stdioTransport.js';
import { BackupError, BackupService } from './services/backupService.js';
import { APP_VERSION } from './releaseInfo.js';
import { ResourceLibraryService } from './services/resourceLibraryService.js';
import { WorldSimulationService } from './services/worldSimulationService.js';
import { StoryProjectService } from './services/storyProjectService.js';
import { AuthoringService } from './services/authoringService.js';
import { SessionHealthService } from './services/sessionHealthService.js';
import { ContentLifecycleService } from './services/contentLifecycleService.js';
import { ReferenceRepairService } from './services/referenceRepairService.js';
import { SessionConfigMigrationService } from './services/sessionConfigMigrationService.js';
import {
  ApiError,
  assertLocalRequestBoundary
} from './routes/http.js';
import { handleBackupRoutes } from './routes/backupRoutes.js';
import { handleMediaRoutes } from './routes/mediaRoutes.js';
import {
  buildStoryProjectBindings,
  createSessionFromContentPack,
  handleContentPackRoutes,
  resolveContentPack,
  summarizeResolvedPack
} from './routes/contentPackRoutes.js';
import { handleWorkspaceConfigRoutes } from './routes/workspaceConfigRoutes.js';
import {
  handleSessionSubRoutes,
  handleSessionWorkspaceRoutes
} from './routes/sessionWorkspaceRoutes.js';
import {
  commitImport,
  previewImport,
  saveImportedCharacterPortrait
} from './routes/importOperations.js';
import { chatOperations } from './routes/chatOperations.js';
import {
  isPlainObject,
  resolveProviderSecrets
} from './routes/sessionRouteHelpers.js';
import { handleResourceLibraryRoutes } from './routes/resourceLibraryRoutes.js';
import { handleProviderRoutes } from './routes/providerRoutes.js';
import { handleMcpRoutes } from './routes/mcpRoutes.js';
import { handleChatRoutes } from './routes/chatRoutes.js';
import { handleStoryProjectRoutes } from './routes/storyProjectRoutes.js';
import { handleImportRoutes } from './routes/importRoutes.js';
import { InboxRadarService } from './services/inboxRadarService.js';
import { handleInboxRoutes } from './routes/inboxRoutes.js';
import { handleScriptGovernanceRoutes } from './routes/scriptGovernanceRoutes.js';
import { handleSessionHealthRoutes } from './routes/sessionHealthRoutes.js';
import { handleTimelineRoutes } from './routes/timelineRoutes.js';
import { handleReferenceRepairRoutes } from './routes/referenceRepairRoutes.js';
import { handleSessionConfigMigrationRoutes } from './routes/sessionConfigMigrationRoutes.js';
import { handleKnowledgeGraphRoutes } from './routes/knowledgeGraphRoutes.js';
import { handlePromptTemplateRoutes } from './routes/promptTemplateRoutes.js';
import { handleCharacterPresetRoutes } from './routes/characterPresetRoutes.js';
import { handleCoreMemoryRoutes } from './routes/coreMemoryRoutes.js';
import { SQLiteGraphRepository } from './knowledgeGraph/sqliteGraphRepository.js';
import { KnowledgeGraphService } from './knowledgeGraph/knowledgeGraphService.js';
import { SQLiteRagRepository } from './memory/sqliteRagRepository.js';
import { SQLiteStateTimeMachine } from './storage/sqliteStateTimeMachine.js';
import { VectorMemoryService } from './agent/vectorMemory.js';
import { DataBankService } from './services/dataBankService.js';
import { handleDataBankRoutes } from './routes/dataBankRoutes.js';
import { HeavyFrontendRuntimeService } from './heavyFrontend/heavyFrontendRuntimeService.js';
import {
  handleHeavyFrontendApiRoutes,
  handleHeavyFrontendRuntimeRoute
} from './routes/heavyFrontendRoutes.js';

export function createApp({ rootDir = process.cwd(), providerClient: providerClientOverride, fetchImpl, dnsLookup } = {}) {
  const appRoot = path.resolve(rootDir);
  const store = new JsonStore(path.join(appRoot, 'data'));
  const configService = new ConfigService(store);
  const graphRepository = new SQLiteGraphRepository({
    filePath: path.join(appRoot, 'data', 'knowledge-graph.sqlite')
  });
  const knowledgeGraphService = new KnowledgeGraphService({ repository: graphRepository });
  const ragRepository = new SQLiteRagRepository({
    filePath: path.join(appRoot, 'data', 'rag-memory.sqlite')
  });
  const stateTimeMachine = new SQLiteStateTimeMachine({
    filePath: path.join(appRoot, 'data', 'state-timemachine.sqlite')
  });
  const dataBankService = new DataBankService({
    repository: ragRepository,
    configService,
    fetchImpl: fetchImpl || globalThis.fetch
  });
  const vectorMemoryService = new VectorMemoryService({
    configService,
    fetchImpl: fetchImpl || globalThis.fetch,
    ragRepository
  });
  const sessionService = new SessionService(store, { knowledgeGraphService, stateTimeMachine });
  const storyProjectService = new StoryProjectService(store);
  const authoringService = new AuthoringService({ sessionService });
  const assetService = new AssetService(store);
  const resourceLibraryService = new ResourceLibraryService(store, {
    appVersion: APP_VERSION,
    resolveBuiltInPack: getContentPack,
    listBuiltInPacks: listContentPackSummaries
  });
  const sessionHealthService = new SessionHealthService({
    sessionService,
    storyProjectService,
    resourceLibraryService,
    resolveBuiltInPack: getContentPack,
    listBuiltInPacks: listContentPackSummaries
  });
  const importSourceService = new ImportSourceService({ fetchImpl });
  const importUploadService = new ImportUploadService();
  const inboxRadarService = new InboxRadarService({
    store,
    assetService,
    configService,
    sessionService,
    resourceLibraryService,
    previewImport,
    commitImport,
    importUploadService
  });
  const providerClient = providerClientOverride || buildProviderClient();
  const heavyFrontendRuntimeService = new HeavyFrontendRuntimeService({
    rootDir: appRoot,
    store,
    configService,
    providerClient,
    fetchImpl: fetchImpl || globalThis.fetch
  });
  const worldSimulationService = new WorldSimulationService({
    sessionService,
    resolveCharacterPresets: (packId) => getContentPack(packId)?.characterPresets || []
  });
  const resolvedDnsLookup = dnsLookup || (fetchImpl ? null : undefined);
  const backupService = new BackupService({
    rootDir: appRoot,
    onBeforeBackup: () => { stateTimeMachine.checkpointWal(); },
    onBeforeRestore: () => { graphRepository.close(); ragRepository.close(); stateTimeMachine.close(); },
    onAfterRestore: () => {
      configService._invalidateCache();
      graphRepository.reopen();
      ragRepository.reopen();
      stateTimeMachine.reopen();
    }
  });
  const contentLifecycleService = new ContentLifecycleService({
    sessionService,
    storyProjectService,
    resourceLibraryService,
    backupService
  });
  const referenceRepairService = new ReferenceRepairService({
    sessionService,
    storyProjectService,
    resourceLibraryService,
    backupService,
    listBuiltInPacks: listContentPackSummaries
  });
  const sessionConfigMigrationService = new SessionConfigMigrationService({
    sessionService,
    backupService
  });
  const mcpRegistry = new McpRegistry({
    transportFactory: async (config) => {
      if (config.transport === 'stdio') {
        const client = new StdioMcpClient({
          command: config.command,
          args: config.args,
          env: config.env
        });
        await client.connect();
        return client;
      }
      throw new Error(`Unsupported MCP transport: ${config.transport}`);
    }
  });
  const agentService = new AgentService({
    configService,
    sessionService,
    providerClient,
    vectorMemoryService,
    dataBankService,
    worldSimulationService,
    mcpRegistry,
    stateTimeMachine
  });
  // 启动时加载已保存的 MCP server 配置（不自动连接，由 API 触发）
  configService.getAll().then((config) => {
    const servers = Array.isArray(config.mcpServers) ? config.mcpServers : [];
    servers.forEach((server) => {
      try { mcpRegistry.upsertConfig(server); } catch {}
    });
  }).catch(() => {});

  const app = async function app(req, res) {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/heavy-runtime/')) {
        const handled = await handleHeavyFrontendRuntimeRoute({
          req,
          res,
          url,
          service: heavyFrontendRuntimeService
        });
        if (!handled) throw new ApiError(404, 'HEAVY_FRONTEND_RUNTIME_ROUTE_NOT_FOUND');
        return;
      }
      if (url.pathname.startsWith('/api/')) {
        await handleApi({
          req,
          res,
          url,
          appRoot,
          configService,
          sessionService,
          storyProjectService,
          authoringService,
          agentService,
          worldSimulationService,
          assetService,
          resourceLibraryService,
          sessionHealthService,
          contentLifecycleService,
          referenceRepairService,
          sessionConfigMigrationService,
          knowledgeGraphService,
          dataBankService,
          importSourceService,
          importUploadService,
          inboxRadarService,
          mcpRegistry,
          backupService,
          heavyFrontendRuntimeService,
          providerClient,
          fetchImpl: fetchImpl || globalThis.fetch,
          dnsLookup: resolvedDnsLookup
        });
        return;
      }

      assertLocalRequestBoundary(req, { isApi: false });
      await serveStatic({ rootDir: appRoot, pathname: url.pathname, res });
    } catch (error) {
      writeApiError(res, error);
    }
  };
  app.close = () => {
    try { mcpRegistry.close(); } catch {}
    graphRepository.close();
    ragRepository.close();
    stateTimeMachine.close();
  };
  return app;
}

async function handleApi({ req, res, url, appRoot, configService, sessionService, storyProjectService, authoringService, agentService, worldSimulationService, assetService, resourceLibraryService, sessionHealthService, contentLifecycleService, referenceRepairService, sessionConfigMigrationService, knowledgeGraphService, dataBankService, importSourceService, importUploadService, inboxRadarService, mcpRegistry, backupService, heavyFrontendRuntimeService, providerClient, fetchImpl, dnsLookup }) {
  assertLocalRequestBoundary(req, { isApi: true });

  if (await handleBackupRoutes({ req, res, url, appRoot, backupService })) return;

  if (await handleInboxRoutes({ req, res, url, inboxRadarService })) return;

  if (await handleMediaRoutes({ req, res, url, assetService, configService, sessionService, fetchImpl, dnsLookup })) return;

  if (await handleDataBankRoutes({ req, res, url, dataBankService })) return;

  if (await handleHeavyFrontendApiRoutes({
    req,
    res,
    url,
    service: heavyFrontendRuntimeService
  })) return;

  if (await handleReferenceRepairRoutes({
    req,
    res,
    url,
    referenceRepairService
  })) return;

  if (await handleSessionConfigMigrationRoutes({
    req,
    res,
    url,
    sessionConfigMigrationService
  })) return;

  if (await handlePromptTemplateRoutes({
    req,
    res,
    url,
    configService,
    sessionService
  })) return;

  if (await handleCharacterPresetRoutes({ req, res, url, configService, sessionService })) return;

  if (await handleResourceLibraryRoutes({
    req,
    res,
    url,
    resourceLibraryService,
    contentLifecycleService,
    resolveContentPack,
    summarizeResolvedPack
  })) return;

  if (await handleImportRoutes({
    req,
    res,
    url,
    assetService,
    configService,
    sessionService,
    resourceLibraryService,
    importSourceService,
    importUploadService,
    operations: {
      commitImport,
      previewImport,
      saveImportedCharacterPortrait
    }
  })) return;

  if (await handleStoryProjectRoutes({
    req,
    res,
    url,
    storyProjectService,
    contentLifecycleService,
    resourceLibraryService,
    sessionService,
    worldSimulationService,
    operations: {
      buildStoryProjectBindings,
      createSessionFromContentPack,
      resolveContentPack
    }
  })) return;

  const sessionRoute = matchSessionRoute(url.pathname);
  if (sessionRoute) {
    const { sessionId, subPath } = sessionRoute;

    if (await handleKnowledgeGraphRoutes({
      req,
      res,
      url,
      sessionId,
      subPath,
      sessionService,
      knowledgeGraphService
    })) return;

    if (await handleSessionHealthRoutes({
      req,
      res,
      sessionId,
      subPath,
      sessionHealthService
    })) return;

    if (await handleTimelineRoutes({
      req,
      res,
      url,
      sessionId,
      subPath,
      agentService,
      validateMutatingRequest: (await import('./routes/http.js')).validateMutatingRequest,
      readRequestJson: (await import('./routes/http.js')).readRequestJson
    })) return;

    if (await handleHistoryRepairRoutes({ req, res, subPath, sessionId, sessionService })) return;

    if (await handleSessionSubRoutes({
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
    })) return;

    if (await handleScriptGovernanceRoutes({
      req,
      res,
      url,
      sessionId,
      subPath,
      sessionService
    })) return;
  }

  if (await handleSessionWorkspaceRoutes({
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
  })) return;

  if (await handleContentPackRoutes({
    req,
    res,
    url,
    configService,
    sessionService,
    resourceLibraryService,
    worldSimulationService
  })) return;

  if (await handleProviderRoutes({
    req,
    res,
    url,
    configService,
    providerClient,
    fetchImpl,
    resolveProviderSecrets,
    isPlainObject
  })) return;

  if (await handleCoreMemoryRoutes({
    req,
    res,
    url,
    sessionService,
    agentService,
    validateMutatingRequest: (await import('./routes/http.js')).validateMutatingRequest,
    readRequestJson: (await import('./routes/http.js')).readRequestJson
  })) return;

  if (await handleWorkspaceConfigRoutes({
    req,
    res,
    url,
    configService,
    sessionService,
    agentService
  })) return;

  if (await handleMcpRoutes({ req, res, url, configService, mcpRegistry })) return;

  if (await handleChatRoutes({
    req,
    res,
    url,
    agentService,
    operations: chatOperations
  })) return;

  writeJson(res, 404, { error: 'NOT_FOUND' });
}

async function serveStatic({ rootDir, pathname, res }) {
  const publicDir = path.resolve(rootDir, 'public');
  const staticPathname = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.resolve(publicDir, `.${staticPathname}`);

  if (!isPathInside(filePath, publicDir)) {
    writeJson(res, 404, { error: 'NOT_FOUND' });
    return;
  }

  try {
    const body = await readFile(filePath);
    const ext = path.extname(filePath);
    const cacheControl = ['.html', '.css', '.js', '.json'].includes(ext)
      ? 'no-store'
      : 'public, max-age=86400';
    res.writeHead(200, {
      'content-type': lookupMimeType(filePath),
      'x-content-type-options': 'nosniff',
      'cache-control': cacheControl
    });
    res.end(body);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EISDIR') {
      writeJson(res, 404, { error: 'NOT_FOUND' });
      return;
    }
    throw error;
  }
}

function isPathInside(filePath, parentDir) {
  const relative = path.relative(parentDir, filePath);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function matchSessionRoute(pathname) {
  const match = pathname.match(/^\/api\/sessions\/([^/]+)\/(.+)$/);
  if (!match) return null;
  return { sessionId: decodeURIComponent(match[1]), subPath: match[2] };
}

function writeApiError(res, error) {
  if (res.headersSent) {
    try { res.end(); } catch {}
    return;
  }
  if (error instanceof ApiError) {
    writeJson(res, error.statusCode, {
      error: error.code,
      ...(error.detail ? { detail: error.detail } : {})
    });
    return;
  }
  if (error instanceof BackupError) {
    writeJson(res, error.statusCode, { error: error.code });
    return;
  }
  if (error instanceof ImportSourceError) {
    writeJson(res, error.statusCode, { error: error.code });
    return;
  }
  console.error('[lingshu-studio] Unhandled API error', error);
  writeJson(res, 500, { error: 'INTERNAL_ERROR' });
}
