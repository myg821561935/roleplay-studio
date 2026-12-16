import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  extractPlaybookFromText,
  matchPlaybookPresets
} from '../server/resources/cardPlaybook.js';
import {
  extractPlaybookFromText as extractPlaybookBrowser,
  matchPlaybookPresets as matchPlaybookPresetsBrowser,
  summarizeCardPlaybookStatus
} from '../public/modules/cardPlaybookView.js';
import { JsonStore } from '../server/lib/jsonStore.js';
import { ResourceLibraryService } from '../server/services/resourceLibraryService.js';
import {
  createCustomStoryBuilderController
} from '../public/modules/customStoryBuilder.js';

test('cardPlaybook extracts model slangs, preset names, Discord links, and distinguishes owned vs missing presets', () => {
  const sample = [
    '哈基米3.1模型',
    '明月秋青预设、幻想织物预设、梦鲸思客预设',
    '原帖：https://discord.com/channels/123456/789012/345678',
    '禁止商用，欢迎大佬们修改二创'
  ].join('\n');

  const extractedServer = extractPlaybookFromText(sample);
  const extractedBrowser = extractPlaybookBrowser(sample);
  assert.deepEqual(extractedBrowser, extractedServer);
  assert.equal(extractedServer.recommendedModel, 'Gemini 3.1');
  assert.deepEqual(extractedServer.recommendedPresetNames, ['明月秋青预设', '幻想织物预设', '梦鲸思客预设']);
  assert.equal(extractedServer.discordUrl, 'https://discord.com/channels/123456/789012/345678');

  const libraryResources = [
    { id: 'preset-mj', kind: 'prompt-bundle', title: '梦鲸思客V4-0802' },
    { id: 'preset-other', kind: 'prompt-bundle', title: '日月r_y_ v999_三界修仙' }
  ];
  const match = matchPlaybookPresets(extractedServer, libraryResources);
  const matchBrowser = matchPlaybookPresetsBrowser(extractedBrowser, libraryResources);
  assert.deepEqual(matchBrowser, match);
  assert.deepEqual(match.matchedPrompts.map((p) => p.id), ['preset-mj']);
  assert.deepEqual(match.missingPresetNames, ['明月秋青预设', '幻想织物预设']);

  const statusSummary = summarizeCardPlaybookStatus({
    id: 'char-test',
    kind: 'character',
    payload: { creatorNotes: sample }
  }, libraryResources);
  assert.ok(statusSummary);
  assert.deepEqual(statusSummary.missingPresetNames, ['明月秋青预设', '幻想织物预设']);

  const disjunctionText = '推荐搭配日月预设或梦鲸思客预设，克劳德3.7';
  const disjServer = extractPlaybookFromText(disjunctionText);
  const disjBrowser = extractPlaybookBrowser(disjunctionText);
  assert.deepEqual(disjBrowser, disjServer);
  assert.equal(disjServer.recommendedModel, 'Claude 3.7');
  assert.deepEqual(disjServer.recommendedPresetNames, ['日月预设', '梦鲸思客预设']);
  const disjMatch = matchPlaybookPresets(disjServer, libraryResources);
  assert.deepEqual(disjMatch.matchedPrompts.map((p) => p.id), ['preset-other', 'preset-mj']);
  assert.deepEqual(disjMatch.missingPresetNames, []);
});

test('resource library persists playbook without mutating payload, auto-binds matching presets, and preserves playbook across cross-version filename updates', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'playbook-lib-'));
  try {
    const store = new JsonStore(dir);
    const service = new ResourceLibraryService(store);

    // 1. Seed a local prompt preset first
    const presetPreview = {
      kind: 'prompt-preset',
      title: '梦鲸思客V4-0802',
      importData: {
        promptPreset: {
          title: '梦鲸思客V4-0802',
          prompts: [{ identifier: 'main', name: '主线文风', role: 'system', content: '稳健叙事。', enabled: true }],
          promptOrder: ['main'],
          regexScripts: [],
          tavernHelperScripts: [],
          generationSettings: {}
        }
      }
    };
    const presetSave = await service.savePreview(presetPreview, { site: 'local-file', fileName: '梦鲸思客V4-0802.json' });
    const presetId = presetSave.resources[0].id;

    // 2. Import character v5.3 with Discord note mentioning 梦鲸思客预设 & 绯墨书房预设
    const cardV53 = {
      name: '道渊',
      description: '南离火洲修士。',
      creatorNotes: '推荐模型：Claude 3.7\n推荐预设：梦鲸思客预设、绝版测试预设'
    };
    const save53 = await service.savePreview(
      { kind: 'character-card', title: '道渊_v5.3', summary: { characterName: '道渊' }, importData: { characterCard: cardV53, worldBook: [] } },
      { site: 'local-file', fileName: '道渊_v5.3.png', version: '5.3', playbookNote: 'https://discord.com/channels/111/222' }
    );
    const char53 = save53.resources.find((r) => r.kind === 'character');
    assert.ok(char53.playbook);
    assert.equal(char53.playbook.recommendedModel, 'Claude 3.7');
    assert.deepEqual(char53.playbook.preferredPromptIds, [presetId]);
    assert.equal(char53.playbook.discordUrl, 'https://discord.com/channels/111/222');

    // 3. updateResourceMetadata saves custom playbook edits without mutating payload
    const payloadBefore = structuredClone((await service.getResource(char53.id)).payload);
    const edited = await service.updateResourceMetadata(char53.id, {
      playbook: { ...char53.playbook, playNotes: '开局选北境路线' }
    });
    assert.equal(edited.playbook.playNotes, '开局选北境路线');
    assert.deepEqual(edited.payload, payloadBefore);

    // 4. Upgrading with new version filename (道渊_v5.4.png) merges into same revision chain and keeps playbook!
    const cardV54 = {
      name: '道渊',
      description: '南离火洲修士（v5.4 新增北境支线）。',
      creatorNotes: '推荐模型：Claude 3.7'
    };
    const preview54 = {
      kind: 'character-card',
      title: '道渊_v5.4',
      summary: { characterName: '道渊' },
      importData: { characterCard: cardV54, worldBook: [] }
    };
    const inspection54 = await service.inspectPreview(preview54, { site: 'local-file', fileName: '道渊_v5.4.png', version: '5.4' });
    assert.equal(inspection54.updateCount, 1);
    const save54 = await service.savePreview(preview54, { site: 'local-file', fileName: '道渊_v5.4.png', version: '5.4' }, { inspection: inspection54 });
    const char54 = save54.resources.find((r) => r.kind === 'character');
    assert.equal(char54.id, char53.id);
    assert.equal(char54.revision.number, 2);
    assert.deepEqual(char54.playbook.preferredPromptIds, [presetId]);
    assert.equal(char54.playbook.playNotes, '开局选北境路线');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('quickLaunchCharacterStory mounts bound playbook prompts automatically while unbound cards stay clean', async () => {
  const launched = [];
  const state = {
    resourceLibrary: [
      { id: 'prompt-bound', kind: 'prompt-bundle', title: '梦鲸思客V4', payload: { promptModules: [] } },
      { id: 'prompt-unrelated', kind: 'prompt-bundle', title: '不相关预设', payload: { promptModules: [] } },
      { id: 'wb-extra', kind: 'worldbook', title: '个人防崩补丁', payload: { entries: [] } },
      {
        id: 'char-bound',
        kind: 'character',
        title: '道渊',
        payload: { name: '道渊' },
        playbook: {
          preferredPromptIds: ['prompt-bound', 'missing-prompt-id'],
          preferredWorldBookIds: ['wb-extra']
        }
      },
      {
        id: 'char-plain',
        kind: 'character',
        title: '素白角色',
        payload: { name: '素白角色' }
      }
    ]
  };
  const controller = createCustomStoryBuilderController({
    state,
    els: {},
    apiRequest: async (url, options) => {
      if (url === '/api/resource-library/packs') {
        launched.push(options.body);
        return { pack: { id: `pack-${launched.length}`, ...options.body } };
      }
      return {};
    },
    createAndOpenStoryProject: async (pack) => ({ project: { title: pack.title }, session: { id: 's-1' } })
  });

  await controller.quickLaunchCharacterStory('char-bound');
  assert.deepEqual(launched[0].promptResourceIds, ['prompt-bound']);
  assert.deepEqual(launched[0].worldBookResourceIds, ['wb-extra']);

  await controller.quickLaunchCharacterStory('char-plain');
  assert.deepEqual(launched[1].promptResourceIds, []);
  assert.deepEqual(launched[1].worldBookResourceIds, []);
});
