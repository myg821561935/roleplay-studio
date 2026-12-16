import test from 'node:test';
import assert from 'node:assert/strict';

import {
  inspectSafeTemplate,
  renderSafeTemplate,
  extractLightFrontendRuntime
} from '../server/compat/lightFrontendRuntime.js';
import { renderSafeLightFrontendTemplate } from '../public/modules/lightFrontend.js';
import { scanCommunityDependencies } from '../server/resources/communityDependencyScanner.js';
import { inspectDeclarativeMvuScripts } from '../server/compat/mvuSchemaExtractor.js';
import { inspectSessionHealth } from '../server/services/sessionHealthService.js';
import { normalizeRoleplayPanelsForPresentation } from '../public/modules/roleplayPanelsPresentation.js';
import { buildRoleplayRuntimeNotice } from '../server/services/agent/turnStateHelpers.js';
import { normalizeActionEnvelope } from '../server/simulation/actionProtocol.js';
import { applySmartWorldBookDiet } from '../server/agent/worldBookSlimmer.js';
import { assemblePrompt } from '../server/agent/promptAssembler.js';
import { parseRoleplayResponse } from '../server/agent/roleplayResponse.js';
import { normalizeSessionSettings } from '../server/routes/sessionRouteHelpers.js';
import {
  createCommunityPanelsViewNode,
  parseStatusHudSections,
  renderStatusHudBody
} from '../public/modules/statusHudView.js';
import { formatHudDraftAction, normalizePacingBeat } from '../public/modules/pacingDirector.js';

test('st-prompt-template multi-stage EJS and getwi render identically on server and browser while blocking unsafe JS', () => {
  const stageTemplate = [
    '<%_ if (typeof qz_stage_value_1 === \'undefined\') var qz_stage_value_1 = getvar("stat_data.洛玉.好感度", { defaults: 0 }); _%>',
    '<% if (qz_stage_value_1 < 20) { %>疏离冷淡<% } else if (qz_stage_value_1 >= 20 && qz_stage_value_1 < 50) { %>态度缓和<% } else { %>生死相托<% } %>',
    '｜当前值=<%= qz_stage_value_1 %>'
  ].join('');

  const inspection = inspectSafeTemplate(stageTemplate);
  assert.equal(inspection.supported, true);
  assert.equal(inspection.unsupportedCount, 0);

  assert.equal(renderSafeTemplate(stageTemplate, {}), '疏离冷淡｜当前值=0');
  assert.equal(renderSafeLightFrontendTemplate(stageTemplate, {}), '疏离冷淡｜当前值=0');

  const midCtx = { mvu: { values: { stat_data: { 洛玉: { 好感度: 32 } } } } };
  assert.equal(renderSafeTemplate(stageTemplate, midCtx), '态度缓和｜当前值=32');
  assert.equal(renderSafeLightFrontendTemplate(stageTemplate, midCtx), '态度缓和｜当前值=32');

  const highCtx = { mvu: { values: { 洛玉: { 好感度: 65 } } } };
  assert.equal(renderSafeTemplate(stageTemplate, highCtx), '生死相托｜当前值=65');
  assert.equal(renderSafeLightFrontendTemplate(stageTemplate, highCtx), '生死相托｜当前值=65');

  const transcludeTemplate = '<%- await getwi(null, \'玄天界介绍\') -%>';
  assert.equal(inspectSafeTemplate(transcludeTemplate).supported, true);
  assert.equal(
    renderSafeTemplate(transcludeTemplate, {
      worldBook: [{ title: '玄天界介绍', content: '玄天界灵气充沛。' }]
    }),
    '玄天界灵气充沛。'
  );

  for (const dangerous of [
    '<%= window.location %>',
    '<% eval("1+1") %>',
    '<%= __proto__.x %>',
    '<% while (true) {} %>'
  ]) {
    assert.equal(inspectSafeTemplate(dangerous).supported, false);
  }
});

test('decorative style and buttons in greetings or regex remain runnable while custom_html/iframe/form stay blocked', () => {
  const styledCard = scanCommunityDependencies({
    name: '仙途卡',
    first_mes: '<style>.box{color:red}</style><div class="box">推开殿门。<button>展开档案</button></div>',
    extensions: {
      regex_scripts: [{
        scriptName: '排版美化',
        findRegex: '/<status>([\\s\\S]*?)<\\/status>/g',
        replaceString: '<style>.s{opacity:.9}</style><div>$1</div>',
        markdownOnly: true
      }]
    }
  }, { kind: 'character' });
  assert.equal(styledCard.acceptance.canRun, true);
  assert.equal(styledCard.acceptance.blockers.length, 0);

  const blockedCard = scanCommunityDependencies({
    name: '重前端应用卡',
    extensions: {
      custom_html: '<iframe src="https://example.invalid"></iframe>'
    }
  }, { kind: 'character' });
  assert.equal(blockedCard.acceptance.canRun, false);
  assert.equal(blockedCard.acceptance.outcome, 'blocked');
});

test('session health marks acknowledged derivative, probe scripts and large non-duplicate stacks as non-alert', () => {
  const report = inspectSessionHealth({
    id: 'community-run',
    basePackId: 'custom-community',
    config: {
      characterCard: { name: '道渊' },
      worldBook: [{ title: '基础', content: '规则' }],
      promptModules: Array.from({ length: 100 }, (_, i) => ({
        id: `m-${i}`,
        title: `模块 ${i}`,
        content: `指令 ${i}`,
        enabled: i < 4
      })),
      persona: {},
      lightFrontend: {
        scriptExecutionMode: 'compatibility-probe',
        regexTransforms: [{
          id: 'r1',
          name: '探针脚本',
          pattern: '<a>',
          replacement: '<script>1</script>',
          requiresSandbox: true,
          enabled: true
        }]
      }
    },
    memory: { resourcePackId: 'custom-community', ruleSystem: { contentPackId: 'custom-community' } },
    settings: { maxPromptTokens: 16000 },
    messages: [{ id: 'a1', role: 'assistant', content: '正片开始。', swipes: ['正片开始。'], activeSwipeIndex: 0, swipeMetadata: [{}] }]
  }, {
    builtInPacks: [],
    currentPack: {
      id: 'custom-community',
      custom: true,
      resourceManifest: {
        baseInheritanceMode: 'none',
        composition: {
          compatibilityReview: {
            contractVersion: 2,
            status: 'safe-derivative-compatibility-probe',
            executionMode: 'compatibility-probe',
            acknowledgedCompatibility: true,
            sourceRuntimeBlocked: true,
            approvedScriptHashes: [],
            disabledCapabilities: [{ id: 'tavern-helper', label: '酒馆助手', impact: '已禁' }]
          }
        }
      }
    },
    primaryPackId: 'custom-community',
    packReferences: { session: 'custom-community' }
  });

  const compat = report.checks.find((c) => c.id === 'resource-compatibility');
  const prompt = report.checks.find((c) => c.id === 'prompt-stack');
  const scripts = report.checks.find((c) => c.id === 'script-governance');
  assert.equal(compat.requiresAttention, false);
  assert.equal(prompt.requiresAttention, false);
  assert.equal(scripts.requiresAttention, false);
});

test('presentation normalization strips legacy soft quality noise while keeping hard consistency alerts', () => {
  assert.equal(
    buildRoleplayRuntimeNotice({}, { executionMode: 'faithful' }),
    ''
  );

  const panels = normalizeRoleplayPanelsForPresentation({
    runtimeNotice: [
      '写作检查（疑似问题，需人工判断；重新生成会参考这些片段）：',
      '疑似替玩家补充行动或内心：你感到灵气涌动',
      '本轮未生成结构化交互信息；正文已保留，但人物、关系与场景不会据此自动补写。',
      '叙事一致性校验未通过：硬事实「已断臂」与正文片段冲突。'
    ].join('\n')
  }, {
    message: { content: '正常推进的正文内容。' }
  });
  assert.equal(panels.runtimeNotice, '叙事一致性校验未通过：硬事实「已断臂」与正文片段冲突。');
});

test('actionProtocol coerces benign LLM formatting variants while still rejecting malformed non-numeric deltas and prototype paths', () => {
  const ok = normalizeActionEnvelope({
    actions: [
      { type: 'actor.relationship.adjust', from: '苏晚晴', to: '主角', delta: '+8' },
      { type: 'actor.knowledge.add', character: '苏晚晴', knowledge: '密室机关需青铜钥匙开启' },
      { type: 'state.set', path: 'worldState.任务进度.主线阶段', value: '第二章' },
      { type: 'clock.advance', duration: '1时辰' }
    ]
  });
  assert.equal(ok.actions.length, 4);
  assert.equal(ok.actions[0].actorId, '苏晚晴');
  assert.equal(ok.actions[0].targetId, '主角');
  assert.equal(ok.actions[0].delta, 8);
  assert.equal(ok.actions[1].fact, '密室机关需青铜钥匙开启');
  assert.equal(ok.actions[2].path, '任务进度.主线阶段');
  assert.equal(ok.actions[3].minutes, 120);

  assert.throws(
    () => normalizeActionEnvelope({ actions: [{ type: 'actor.relationship.adjust', from: '甲', to: '乙', value: '有限受托' }] }),
    /ACTION_RELATIONSHIP_DELTA_INVALID/
  );
  assert.throws(
    () => normalizeActionEnvelope({ actions: [{ type: 'state.set', path: '__proto__.polluted', value: 1 }] }),
    /ACTION_PATH_INVALID/
  );
});

test('Smart Lore Diet slims heavy constant worldbooks while keeping triggered and small worldbooks verbatim', () => {
  const smallEntries = [{ id: 's1', title: '常规设定', constant: true, content: '短内容。' }];
  const smallResult = applySmartWorldBookDiet(smallEntries);
  assert.equal(smallResult.report.active, false);
  assert.equal(smallResult.report.savedTokens, 0);
  assert.deepEqual(smallResult.entries, smallEntries);

  const filler = '远景洲域地理风貌、历代税赋制度与坊市商路明细记录如下：'.repeat(30);
  const heavyEntries = [
    { id: 'core', title: '核心法则', constant: true, order: 100, content: '境界体系与天劫规则不可违背。' },
    { id: 'hit', title: '当前宗门', constant: false, keywords: ['青云门'], content: '青云门护山大阵正在运转。' },
    ...Array.from({ length: 24 }, (_, idx) => ({
      id: `lore-${idx}`,
      title: `州府志-${idx}`,
      constant: true,
      order: 20,
      content: `第${idx}州：${filler}`
    }))
  ];
  const heavyResult = applySmartWorldBookDiet(heavyEntries, {
    userMessage: '前往青云门查探大阵情况'
  });
  assert.equal(heavyResult.report.active, true);
  assert.ok(heavyResult.report.savedTokens > 4000);
  assert.equal(heavyResult.entries[0].content, '境界体系与天劫规则不可违背。');
  assert.equal(heavyResult.entries[1].content, '青云门护山大阵正在运转。');
  assert.ok(heavyResult.report.afterTokens < heavyResult.report.beforeTokens);
});

function createFakeDom() {
  class FakeElement {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase();
      this.className = '';
      this.children = [];
      this.dataset = {};
      this.attributes = {};
      this.style = {};
      this.tabIndex = -1;
      this.title = '';
      this.textContent = '';
    }
    append(...nodes) { this.children.push(...nodes); }
    setAttribute(k, v) { this.attributes[k] = String(v); }
    getAttribute(k) { return this.attributes[k] ?? null; }
  }
  const collect = (node, out = []) => {
    out.push(node);
    for (const child of node.children || []) collect(child, out);
    return out;
  };
  return {
    FakeElement,
    document: { createElement: (tag) => new FakeElement(tag) },
    findAll: (root, pred) => collect(root).filter(pred)
  };
}

test('interactive HUD status attributes, draft formatting, and pacingBeat director prompt assembly work together', () => {
  const { FakeElement, document: doc, findAll } = createFakeDom();
  const host = new FakeElement('div');
  renderStatusHudBody(host, [
    '【当前状态】',
    '物品：回春丹、雷纹玉佩',
    '功法：太虚御剑诀',
    '灵力：80/100'
  ].join('\n'), doc);

  const chip = findAll(host, (n) => n.dataset?.hudChipValue === '回春丹')[0];
  const kv = findAll(host, (n) => n.dataset?.hudActionValue === '太虚御剑诀')[0];
  assert.ok(chip);
  assert.equal(chip.getAttribute('role'), 'button');
  assert.ok(kv);
  assert.match(formatHudDraftAction('物品', '回春丹'), /回春丹/);
  assert.match(formatHudDraftAction('功法', '太虚御剑诀'), /太虚御剑诀/);
  assert.equal(normalizePacingBeat('CLIMAX'), 'climax');
  assert.equal(normalizePacingBeat('invalid-beat'), 'auto');

  const assembled = assemblePrompt({
    characterCard: { name: '林清寒', description: '剑修', sourceSpec: 'chara_card_v2' },
    promptModules: [],
    worldBook: [],
    memory: {},
    messages: [],
    userMessage: '拔剑戒备',
    options: { maxPromptTokens: 16000, pacingBeat: 'tension' }
  });
  assert.equal(assembled.sections.pacingBeat, 'tension');
  assert.ok(assembled.messages.some((m) => m.role === 'system' && m.content.includes('悬念升温')));
});

test('declarative MagVarUpdate Zod scripts extract MVU stat_data seeds and downgrade from blocked to playable', () => {
  const cardPayload = {
    name: '仙宗卡',
    description: '玄门修炼题材。',
    extensions: {
      tavern_helper: {
        scripts: [
          {
            id: 'loader',
            name: 'MVU',
            enabled: true,
            content: "import'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate/artifact/bundle.js';"
          },
          {
            id: 'schema',
            name: '变量结构',
            enabled: true,
            content: `
              import { registerMvuSchema } from 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js';
              export const Schema = z.object({
                世界: z.object({
                  当前时间: z.string().prefault('开局'),
                  当前地点: z.string().prefault('山门')
                }).prefault({ 当前时间: '开局', 当前地点: '山门' }),
                "洛玉": z.object({
                  好感度: z.coerce.number().prefault(12).transform(v => _.clamp(v, 0, 100))
                }).prefault({ 好感度: 12 })
              });
              $(() => { registerMvuSchema(Schema); });
            `
          }
        ]
      }
    }
  };

  const inspection = inspectDeclarativeMvuScripts(cardPayload.extensions.tavern_helper);
  assert.equal(inspection.allScriptsDeclarativeMvu, true);
  assert.deepEqual(inspection.mvuSeed, {
    stat_data: {
      世界: { 当前时间: '开局', 当前地点: '山门' },
      洛玉: { 好感度: 12 }
    }
  });

  const runtime = extractLightFrontendRuntime(cardPayload);
  assert.equal(runtime.mvu.enabled, true);
  assert.equal(runtime.mvu.values.chat.stat_data['洛玉']['好感度'], 12);

  const report = scanCommunityDependencies(cardPayload, { kind: 'character' });
  assert.equal(report.acceptance.canRun, true);
  assert.equal(report.acceptance.blockers.length, 0);

  // Impure scripts accessing host browser APIs stay blocked
  const unsafeReport = scanCommunityDependencies({
    name: '危险脚本卡',
    extensions: {
      tavern_helper: {
        scripts: [{
          id: 'bad',
          enabled: true,
          content: "registerMvuSchema(z.object({ a: z.number() })); window.parent.location = 'x';"
        }]
      }
    }
  }, { kind: 'character' });
  assert.equal(unsafeReport.acceptance.canRun, false);
});

test('multi-format status HUD parses Markdown tables, pipe k:v lines, mixed note+kv, character/relationship panels, and strips trailing choice stubs', () => {
  const { FakeElement, document: doc, findAll } = createFakeDom();

  const parsed = parseStatusHudSections([
    '时间：第1日 08:30 ｜ 地点：葬仙坡外围',
    '| 角色 | 好感度 | 状态 |',
    '| --- | --- | --- |',
    '| 洛玉 | 45/100 | 同行警戒 |',
    '两族结盟仪式方毕，风雪渐止。',
    '**选项说明：**'
  ].join('\n'));

  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].items.some((i) => i.key === '时间' && i.value === '第1日 08:30'), true);
  assert.equal(parsed[0].items.some((i) => i.key === '地点' && i.value === '葬仙坡外围'), true);
  assert.equal(parsed[0].items.some((i) => i.key === '洛玉 · 好感度' && i.kind === 'meter' && i.percent === 45), true);
  assert.equal(parsed[0].items.some((i) => i.key === '洛玉 · 状态' && i.value === '同行警戒'), true);
  assert.deepEqual(parsed[0].notes, ['两族结盟仪式方毕，风雪渐止。']);

  // Single k:v + narrative note upgrades to HUD cards instead of plain text fallback
  const mixedHost = new FakeElement('div');
  renderStatusHudBody(mixedHost, '时间：第1日 08:30 · 周一 · 清晨\n古战盟约仪式圆满结束。 **选项说明：**', doc);
  assert.ok(findAll(mixedHost, (n) => n.className === 'status-hud-root').length === 1);
  const noteNode = findAll(mixedHost, (n) => n.className === 'hud-summary-note')[0];
  assert.ok(noteNode);
  assert.equal(noteNode.textContent, '古战盟约仪式圆满结束。');

  // characterStatus and relationshipStatus are both rendered as native disclosure HUDs
  const panelsWrap = createCommunityPanelsViewNode({
    sceneStatus: '时间：第1日\n地点：宗门大殿',
    characterStatus: '【主角】\n境界：筑基初期\n灵力：75/100',
    relationshipStatus: '【关系】\n绯月：80/100'
  }, doc);
  const panelTitles = findAll(panelsWrap, (n) => n.tagName === 'SUMMARY').map((n) => n.textContent);
  assert.deepEqual(panelTitles, ['◷ 场景信息', '❖ 角色状态', '❖ 人物关系']);

  // roleplayResponse supports <status_bar> and strips trailing orphan choice headings
  const parsedReply = parseRoleplayResponse(
    '<status_bar>地点：星陨潭\n灵力：90/100</status_bar>\n众人步入潭边。\n**选项说明：**'
  );
  assert.equal(parsedReply.content, '众人步入潭边。');
  assert.match(parsedReply.panels.characterStatus, /星陨潭/);
});

test('normalizeSessionSettings preserves smartLoreDiet mode', () => {
  assert.equal(normalizeSessionSettings({}).smartLoreDiet, 'auto');
  assert.equal(normalizeSessionSettings({ smartLoreDiet: 'aggressive' }).smartLoreDiet, 'aggressive');
  assert.equal(normalizeSessionSettings({ smartLoreDiet: 'off' }).smartLoreDiet, 'off');
  assert.equal(normalizeSessionSettings({ smartLoreDiet: 'unknown' }).smartLoreDiet, 'auto');
});
