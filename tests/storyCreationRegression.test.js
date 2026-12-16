import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { APP_VERSION } from '../server/releaseInfo.js';
import { JsonStore } from '../server/lib/jsonStore.js';
import { ResourceLibraryService } from '../server/services/resourceLibraryService.js';
import {
  DEFAULT_CONTENT_PACK_ENGINE_RANGE,
  createContentPackBundle,
  inspectContentPackBundle
} from '../server/content/contentPackManifest.js';
import { createCustomStoryBuilderController } from '../public/modules/customStoryBuilder.js';
import { createCustomStoryApprovalController, createCustomStoryCompatibilityReview } from '../public/modules/customStoryCompatibilityReview.js';
import { STORY_IMPORT_MODES } from '../public/modules/importRouting.js';

async function startTempApp() {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lra-story-regression-'));
  const app = createApp({ rootDir });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const req = async (method, urlPath, body) => {
    const response = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: body === undefined
        ? { origin: baseUrl }
        : { 'content-type': 'application/json', origin: baseUrl },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const json = await response.json();
    return { status: response.status, json };
  };
  const cleanup = async () => {
    app.close();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(rootDir, { recursive: true, force: true });
  };
  return { rootDir, req, cleanup };
}

test('custom story pack creation succeeds end-to-end under current APP_VERSION without engine ceiling block', async () => {
  const { req, cleanup } = await startTempApp();
  try {
    const inspectBody = {
      title: '原创试炼剧本',
      sessionTitle: '原创试炼剧本',
      description: '测试自定义剧本端到端创建',
      basePackId: '',
      characterResourceId: '',
      useCharacterPortraitAsBackground: false,
      worldBookResourceIds: [],
      promptResourceIds: [],
      includeBaseContent: true,
      baseInheritanceMode: 'full',
      worldBookMergeMode: 'smart',
      creationMode: 'composed',
      roleplayMode: 'dm',
      visualPackId: 'xuanhuan',
      customBaseline: {
        templateId: 'xuanhuan',
        worldName: '九霄大陆',
        genre: '东方玄幻',
        premise: '灵气潮汐将至，宗门秘境开启。',
        proseStyle: '凝练古风',
        hardRules: '境界不可越阶瞬破',
        visualPackId: 'xuanhuan'
      }
    };
    const inspectRes = await req('POST', '/api/resource-library/packs/inspect', inspectBody);
    assert.equal(inspectRes.status, 200);
    const fingerprint = inspectRes.json.composition.compatibilityReview.fingerprint;
    assert.ok(fingerprint);

    const createRes = await req('POST', '/api/resource-library/packs', {
      ...inspectBody,
      compatibilityReview: {
        fingerprint,
        scriptReviews: [],
        executionMode: 'local-observe',
        acknowledgeCompatibility: false
      }
    });
    assert.equal(createRes.status, 200);
    assert.equal(createRes.json.pack.manifest.engine, DEFAULT_CONTENT_PACK_ENGINE_RANGE);

    const listRes = await req('GET', '/api/resource-library/packs');
    assert.equal(listRes.status, 200);
    const createdSummary = listRes.json.packs.find((item) => item.id === createRes.json.pack.id);
    assert.ok(createdSummary);
    assert.equal(createdSummary.compatibility.compatible, true);
    assert.equal(createdSummary.compatibility.blockingCount, 0);

    const applyRes = await req('POST', `/api/content-packs/${encodeURIComponent(createdSummary.id)}/apply`, {
      sessionId: 'main'
    });
    assert.equal(applyRes.status, 200);

    const projectRes = await req('POST', '/api/story-projects', {
      basePackId: createdSummary.id,
      title: '原创试炼剧本'
    });
    assert.equal(projectRes.status, 200);

    const sessionRes = await req('POST', `/api/story-projects/${encodeURIComponent(projectRes.json.project.id)}/sessions`, {});
    assert.equal(sessionRes.status, 200);
    assert.equal(sessionRes.json.session.basePackId, createdSummary.id);
  } finally {
    await cleanup();
  }
});

test('legacy local custom packs normalize pre-1.0 engine range while external bundles stay strictly checked', async () => {
  const { rootDir, req, cleanup } = await startTempApp();
  try {
    const legacyPackId = 'custom-legacy-pack-1';
    const legacyDir = path.join(rootDir, 'data', 'library', 'packs');
    await fs.mkdir(legacyDir, { recursive: true });
    await fs.writeFile(path.join(legacyDir, `${legacyPackId}.json`), JSON.stringify({
      id: legacyPackId,
      title: '旧版自定义剧本',
      description: '此前生成的本地自定义包',
      sessionTitle: '旧版自定义剧本',
      characterCard: { name: '林墨' },
      worldBook: [],
      promptModules: [],
      custom: true,
      manifest: {
        spec: 'lra.content-pack/v1',
        id: legacyPackId,
        version: '1.0.0',
        title: '旧版自定义剧本',
        engine: '>=0.2.2 <1.0.0'
      },
      resourceManifest: {
        creationMode: 'independent-copy',
        basePackId: '',
        includeBaseContent: false
      }
    }, null, 2));

    const listRes = await req('GET', '/api/resource-library/packs');
    assert.equal(listRes.status, 200);
    const restored = listRes.json.packs.find((item) => item.id === legacyPackId);
    assert.ok(restored);
    assert.equal(restored.compatibility.compatible, true);
    assert.equal(restored.manifest.engine, DEFAULT_CONTENT_PACK_ENGINE_RANGE);

    // 外部导入显式声明 <1.0.0 的内容包仍受 APP_VERSION 检查阻断
    const externalBundle = createContentPackBundle({
      id: 'external-old-pack',
      title: '外部旧包',
      characterCard: { name: '外客' },
      worldBook: [],
      promptModules: []
    }, {
      manifestId: 'external-old-pack',
      engine: '>=0.2.2 <1.0.0'
    });
    const inspected = inspectContentPackBundle(externalBundle, { appVersion: APP_VERSION });
    assert.equal(inspected.canInstall, false);
    assert.ok(inspected.blockingIssues.some((issue) => issue.code === 'content-pack-engine-incompatible'));
  } finally {
    await cleanup();
  }
});

test('PUT /api/group-members succeeds without configService.getConfig crash and retains natural strategy', async () => {
  const { req, cleanup } = await startTempApp();
  try {
    const groupRes = await req('PUT', '/api/group-members', {
      groupSpeakerStrategy: 'natural',
      groupMembers: [
        { id: 'm1', name: '白沉璧', role: '同门', enabled: true, talkativeness: 0.7 }
      ]
    });
    assert.equal(groupRes.status, 200);
    assert.equal(groupRes.json.groupSpeakerStrategy, 'natural');
    assert.equal(groupRes.json.groupMembers.length, 1);

    const stateRes = await req('GET', '/api/state?sessionId=main');
    assert.equal(stateRes.status, 200);
    assert.equal(stateRes.json.session.settings.groupSpeakerStrategy, 'natural');

    const settingsRes = await req('PUT', '/api/session/settings', {
      sessionId: 'main',
      settings: { groupSpeakerStrategy: 'natural' }
    });
    assert.equal(settingsRes.status, 200);
    assert.equal(settingsRes.json.session.settings.groupSpeakerStrategy, 'natural');
  } finally {
    await cleanup();
  }
});

test('non-PNG character portraits (webp/jpg/gif) are preserved as stage backgrounds in packs and bundles', async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lra-webp-stage-'));
  try {
    const service = new ResourceLibraryService(new JsonStore(rootDir), { appVersion: APP_VERSION });
    const hash = 'a'.repeat(64);
    const portraitUrl = `/api/character-images/${hash}.webp`;
    const saved = await service.savePreview({
      kind: 'character-card',
      importData: {
        characterCard: {
          name: '云梦客',
          description: '身着青衫，擅长御风。',
          portrait: { assetId: hash, url: portraitUrl, width: 512, height: 768 }
        },
        worldBook: []
      },
      summary: { hasEmbeddedPortrait: true }
    }, { site: 'local-file', fileName: 'yunmeng.charx' });

    const pack = await service.createPack({
      title: '云梦卷',
      characterResourceId: saved.resources[0].id,
      useCharacterPortraitAsBackground: true,
      creationMode: 'independent-copy',
      includeBaseContent: false
    });
    assert.equal(pack.stageBackground?.url, portraitUrl);
    assert.equal(pack.stageBackground?.fit, 'portrait');

    const bundle = createContentPackBundle(pack);
    assert.equal(bundle.content.stageBackground?.url, portraitUrl);
  } finally {
    await fs.rm(rootDir, { recursive: true, force: true });
  }
});

test('quickLaunchCharacterStory inspects compatibility and redirects cleanly when user declines direct confirm', async () => {
  const inspectCalls = [];
  const createPackCalls = [];
  let openedDialogOpts = null;
  const statusUpdates = [];
  const state = {
    contentPacks: [],
    resourceLibrary: [
      { id: 'char-comp', kind: 'character', title: '道渊主角', payload: { name: '道渊主角', genre: '仙侠' } }
    ],
    customStoryDraft: {}
  };
  const els = {
    storyCustomStatus: {}
  };

  // Case 1: User confirms safe derivative -> creates pack with compatibilityReview and opens project
  const confirmedController = createCustomStoryBuilderController({
    state: structuredClone(state),
    els,
    apiRequest: async (url, options) => {
      if (url === '/api/resource-library/packs/inspect') {
        inspectCalls.push(options.body);
        return {
          composition: {
            compatibilityReview: {
              fingerprint: 'sha256:abc',
              counts: { missing: 1, degraded: 0, review: 0 },
              requiresCompatibilityAcknowledgement: true
            }
          }
        };
      }
      if (url === '/api/resource-library/packs') {
        createPackCalls.push(options.body);
        return { pack: { id: 'pack-ok', title: options.body.title } };
      }
      return {};
    },
    confirmAction: () => true,
    createAndOpenStoryProject: async (pack) => ({ project: { title: pack.title }, session: { id: 's-1' } })
  });

  const launched = await confirmedController.quickLaunchCharacterStory('char-comp');
  assert.equal(launched.project.title, '道渊主角的故事');
  assert.equal(inspectCalls.length, 1);
  assert.equal(createPackCalls[0].compatibilityReview.fingerprint, 'sha256:abc');
  assert.equal(createPackCalls[0].compatibilityReview.acknowledgeCompatibility, true);

  // Case 2: User cancels quick confirm -> opens Step 5 review without throwing
  const cancelController = createCustomStoryBuilderController({
    state: structuredClone(state),
    els: {
      ...els,
      storyCustomDialog: { open: false, showModal() { this.open = true; } },
      storyCustomStepButtons: [],
      storyCustomStepPanels: []
    },
    apiRequest: async (url) => {
      if (url === '/api/resource-library/packs/inspect') {
        return {
          composition: {
            compatibilityReview: {
              fingerprint: 'sha256:def',
              counts: { missing: 1, degraded: 0, review: 0 },
              requiresCompatibilityAcknowledgement: true
            }
          }
        };
      }
      return {};
    },
    confirmAction: () => false,
    setStatus: (_el, msg) => statusUpdates.push(msg),
    storage: { getItem: () => null, setItem: () => {} },
    loadResourceLibrary: async () => { openedDialogOpts = openedDialogOpts || { loaded: true }; },
    createAndOpenStoryProject: async () => {
      throw new Error('should not create when cancelled');
    }
  });
  const cancelledResult = await cancelController.quickLaunchCharacterStory('char-comp');
  assert.equal(cancelledResult.redirectedToReview, true);
  assert.ok(statusUpdates.some((msg) => msg.includes('第 5 步')));
});

test('compatibility acknowledgement button renders above the third-party script list for immediate visibility', () => {
  const createFakeEl = (tag) => {
    const node = {
      tagName: tag,
      children: [],
      dataset: {},
      className: '',
      textContent: '',
      disabled: false,
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = [...items]; },
      addEventListener() {}
    };
    return node;
  };
  const root = createFakeEl('div');
  const readiness = {
    canInspect: true,
    sourceRuntimeBlocked: true,
    compatibilityReview: {
      fingerprint: 'sha256:order-check',
      counts: { missing: 1, review: 1, degraded: 0 },
      sourceRuntimeBlocked: true,
      rules: [{ scriptId: 's1', name: 'script1', contentHash: 'h1', source: 'x' }],
      requiresScriptApproval: true,
      requiresCompatibilityAcknowledgement: true
    },
    pendingScriptRules: [],
    compatibilityAcknowledgementPending: true
  };
  const controller = createCustomStoryApprovalController({
    state: { customStoryDraft: { compatibilityReview: createCustomStoryCompatibilityReview() } },
    element: root,
    getReadiness: () => readiness,
    persistDraft: () => {},
    renderReadiness: () => {},
    invalidateInspection: () => {},
    documentObject: { createElement: createFakeEl }
  });
  controller.render(readiness, { status: 'ready' });
  const ackIdx = root.children.findIndex((c) => c.className?.includes('story-custom-compatibility-ack'));
  const listIdx = root.children.findIndex((c) => c.className?.includes('story-custom-approval-list'));
  assert.ok(ackIdx >= 0 && listIdx >= 0);
  assert.ok(ackIdx < listIdx, 'acknowledge button should render before long script list');
});
