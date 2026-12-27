import { buildCoDirectorPreflightMessages, formatCoDirectorGuidance } from './coDirectorPreflight.js';
import { classifyGroundingRequest, declaredPlayerReceipt } from './turnIntent.js';
import { actorScenePresence, confirmedSceneCompanions } from '../simulation/actorPresence.js';
import { initialItemLedger } from '../simulation/groundedLedger.js';
import { resolveStateScopePath } from '../compat/lightFrontendRuntime.js';
import { actorPresenceEvents, continuityProse } from './sceneContinuity.js';
import { parseRoleplayResponse } from './roleplayResponse.js';
import { extractActionEnvelope } from '../simulation/actionProtocol.js';
import { validateNarrativeHardFacts } from '../memory/narrativeRepair.js';
import {
  MVU_PATCH_SPEC,
  applyMvuPatchEnvelope,
  normalizeMvuSnapshot
} from '../compat/mvuProtocol.js';

function propagateAbort(signal, error) {
  signal?.throwIfAborted();
  if (error?.name === 'AbortError' || error?.code === 'GENERATION_ABORTED') throw error;
}

// 只使用开口前已经发生的叙述，提问、转述和未来计划不能让离场者返场。
function hasReturned(text, actor, knownActors) {
  const prose = continuityProse(text).split(/[。！？!?\n]/u)
    .filter(line => !/若|假如|如果|是否|何时|什么时候|能否|以为|等到|等着|希望|一旦|还没|没有|不会|尚未|并未|未曾|即将|会不会|[吗呢]$/.test(line))
    .join('。').replace(/赶到|赶来|推门而入|现身|归来|走入|步入|闯入|踏入|抵达|回来了/g, '返回');
  return actorPresenceEvents(prose, actor, knownActors).at(-1)?.status === 'present';
}
const PROMISE_ALLOWED_TRANSITIONS = Object.freeze({
  open: new Set(['advanced', 'fulfilled']),
  advanced: new Set(['fulfilled'])
});

export function resolveNarrativePipelineMode(settings = {}) {
  const explicit = String(settings?.narrativePipelineMode || '').trim().toLowerCase();
  if (explicit === 'dual') return 'dual';
  if (explicit === 'self-heal') return 'self-heal';
  if (explicit === 'standard') return 'standard';
  return settings?.coDirectorPreflight === true ? 'dual' : 'standard';
}

// 仅回答单件物品的明确位置核对。多个同名批次、复合请求或缺少凭据时交回用户重试。
export function verifiedLocationReply(memory, userMessage) {
  const request = classifyGroundingRequest(userMessage);
  const user = String(userMessage?.content ?? userMessage ?? '').trim();
  if (!request.pausePlot || request.history) return '';
  const matches = initialItemLedger(memory).filter(item => item.name && user.includes(item.name));
  if (matches.length !== 1) return '';
  const { name, holder, location, container } = matches[0];
  const query = user.replace(name, '物品');
  if (!/^(?:请)?(?:只)?(?:确认|核对)?(?:一下)?物品(?:现在|目前|此刻)?(?:在哪里|在哪儿|在哪)[，,。?？ ]*(?:(?:不要|先别|别)推进剧情)?[。?？]*$/u.test(query)) return '';
  const where = location && location !== '随身' ? location : '';
  if (!where && !holder) return '';
  return [holder ? `${name}仍由${holder}持有` : name, where ? `在${where}` : '', container ? `装在${container}里` : '']
    .filter(Boolean).join('，') + '。';
}

export function replayPromiseUpdates(session, messages) {
  for (const message of messages) {
    if (message.role !== 'assistant' || message.excluded || message.contextExcluded || message.aborted) continue;
    const updates = message.pipelineReport?.promiseUpdates;
    if (!Array.isArray(updates)) continue;
    for (const update of updates) {
      const promise = session.authoring?.promises?.find(p => p.id === update?.id);
      if (!promise || !PROMISE_ALLOWED_TRANSITIONS[promise.status]?.has(update.status)) continue;
      promise.status = update.status;
      promise.updatedAt = update.updatedAt;
    }
  }
}

function escapeRegExp(value = '') {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stripThinkAndFences(raw = '') {
  return String(raw || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function extractCurrentLocation(memory = {}) {
  const loc = memory?.worldState?.currentLocation ?? memory?.worldState?.location;
  if (typeof loc === 'string') return loc.trim();
  if (isPlainObject(loc)) return String(loc.current || loc.name || loc.label || '').trim();
  return '';
}

function collectDepartedActors(memory = {}, activeConfig = {}) {
  const currentLocation = extractCurrentLocation(memory).toLowerCase();
  const departed = new Map();
  const presentSet = new Set(
    (Array.isArray(memory?.sceneContinuity?.presentActors) ? memory.sceneContinuity.presentActors : [])
      .map((name) => String(name || '').trim().toLowerCase())
      .filter(Boolean)
  );

  const continuityActors = Array.isArray(memory?.sceneContinuity?.actors) ? memory.sceneContinuity.actors : [];
  for (const actor of continuityActors) {
    const name = String(actor?.actor || actor?.name || '').trim();
    if (!name || name.length < 2) continue;
    const status = String(actor?.status || '').toLowerCase();
    if (status === 'present') presentSet.add(name.toLowerCase());
    if (status === 'departed' || status === 'absent') {
      departed.set(name.toLowerCase(), name);
    }
  }

  const worldChars = memory?.worldState?.characters;
  const charList = Array.isArray(worldChars)
    ? worldChars
    : (isPlainObject(worldChars) ? Object.entries(worldChars).map(([k, v]) => (isPlainObject(v) ? { name: k, ...v } : null)).filter(Boolean) : []);
  for (const ch of charList) {
    const name = String(ch?.name || '').trim();
    if (!name || name.length < 2) continue;
    const key = name.toLowerCase();
    if (presentSet.has(key)) continue;
    if (ch.present === false || String(ch.status || '').toLowerCase() === 'departed' || String(ch.status || '').toLowerCase() === 'absent') {
      departed.set(key, name);
      continue;
    }
    if (actorScenePresence(memory, name, currentLocation) === 'absent') {
      departed.set(key, name);
    }
  }

  // 玩家身份不参与 NPC 离场名单。提及或选为发言人本身不改变角色位置。
  const playerName = String(activeConfig?.persona?.name || memory?.worldState?.protagonist?.name || '').trim().toLowerCase();
  if (playerName) departed.delete(playerName);
  return [...departed.values()].slice(0, 6);
}

/**
 * Stage 1a（零延迟、零 LLM 调用）：确定性场记连续性红线扫描。
 */
export function buildDeterministicStageGuardrails({
  session = {},
  activeConfig = {},
  userMessage = '',
  resolvedSpeaker = ''
} = {}) {
  const memory = session?.memory || {};
  const userText = String(userMessage?.content ?? userMessage ?? '');
  const departedActors = collectDepartedActors(memory, activeConfig);
  const guardrailLines = [];

  if (departedActors.length) {
    guardrailLines.push(`已离场/不在场人物（严禁直接开口或现身互动，除非本幕明确交代赶到）：${departedActors.join('、')}`);
    const present = confirmedSceneCompanions(memory).filter(name => !departedActors.includes(name));
    if (present.length && classifyGroundingRequest(userText).pausePlot) guardrailLines.push('当前仍在场：' + present.slice(0, 6).join('、') + '。核对时不要让在场人物凭空消失。');
  }

  const secretNotes = [];
  const characterKnowledge = memory?.worldState?.characterKnowledge || {};
  for (const [npcName, knowledge] of Object.entries(characterKnowledge)) {
    const boundaries = Array.isArray(knowledge?.secretBoundaries) ? knowledge.secretBoundaries : [];
    const active = boundaries.map((item) => String(item || '').trim()).filter((item) => item.length >= 2).slice(0, 2);
    if (active.length) {
      secretNotes.push(`${npcName}不得知晓「${active.join('、')}」`);
    }
  }
  const receipt = declaredPlayerReceipt(userText, activeConfig?.persona?.name || memory.worldState?.protagonist?.name);
  if (receipt) {
    guardrailLines.push(receipt.recipient + '已收下' + receipt.payer + '支付的' + receipt.amount + '。写清收妥的结果，不只写推到手边，不再等待玩家收取，也不重复支付。');
  } else if (/铜钱|银两|灵石|金币|银币|工钱|报酬|付清|结账|收款|付款/u.test(userText)) {
    guardrailLines.push('钱款按玩家已明确完成的收支写清付款人、收款人和数额，不把收入写成支出，不重复结算旧账。');
  }
  if (secretNotes.length) {
    guardrailLines.push(`角色涉密盲区（严禁越权知晓或剧透）：${secretNotes.slice(0, 3).join('；')}`);
  }

  const ledger = Array.isArray(memory?.worldState?.resourceLedger) ? memory.worldState.resourceLedger : [];
  const rawItems = Array.isArray(memory?.worldState?.items) ? memory.worldState.items : [];
  const currentItems = initialItemLedger(memory);
  const currentNames = new Set(currentItems.map(item => item.name));
  const itemEntries = [...currentItems, ...[...ledger, ...rawItems].filter(item => !currentNames.has(item?.item || item?.name))]
    .map(entry => ({ ...entry, name: String(entry?.item || entry?.name || '').trim() }))
    .filter(entry => entry.name.length >= 2 && (userText.includes(entry.name) || entry.restrictions))
    .slice(0, 3);
  if (itemEntries.length) {
    const summary = itemEntries.map(entry => {
      const fields = [['所有', entry.owner], ['持有', entry.holder], ['保管', entry.custodian],
        ['位置', entry.location], ['容器', entry.container], ['数量', entry.quantity], ['限制', entry.restrictions]];
      return entry.name + fields.filter(([, value]) => value || value === 0)
        .map(([label, value]) => `（${label}：${value}）`).join('');
    }).join('；');
    guardrailLines.push(`关键物品归属核对：${summary}`);
  }

  const roleplayMode = String(session?.settings?.roleplayMode || activeConfig?.settings?.roleplayMode || 'dm');
  if (roleplayMode !== 'director') {
    guardrailLines.push('主角主权边界：禁止替玩家做决定或编造玩家未声明的直接台词。');
  }

  const formattedBrief = guardrailLines.length
    ? `【场记连续性红线】\n${guardrailLines.map((line) => `- ${line}`).join('\n')}`
    : '';

  return {
    departedActors,
    guardrailLines,
    guardrailCount: guardrailLines.length,
    formattedBrief
  };
}

/**
 * Stage 1b：场记预审总入口（standard/self-heal 仅产出确定性红线；dual 额外调用快脑产出 3 行分镜）。
 */
export async function runStageManagerPreflight({
  mode = 'standard',
  continuation = false,
  isJourney = false,
  session = {},
  activeConfig = {},
  userMessage = '',
  resolvedSpeaker = '',
  pacingBeat = '',
  fastProvider = null,
  fallbackChain = [],
  completeFn = null,
  signal = null
} = {}) {
  signal?.throwIfAborted();
  const deterministic = buildDeterministicStageGuardrails({
    session,
    activeConfig,
    userMessage,
    resolvedSpeaker
  });

  if (mode !== 'dual' || continuation || isJourney || !fastProvider || typeof completeFn !== 'function') {
    return {
      mode,
      preflightUsed: false,
      outline: '',
      stageManagerBrief: deterministic.formattedBrief,
      guardrailCount: deterministic.guardrailCount,
      departedActors: deterministic.departedActors,
      providerResult: null,
      messages: null
    };
  }

  try {
    const messages = buildCoDirectorPreflightMessages({
      characterCard: activeConfig.characterCard,
      recentMessages: session.messages,
      userMessage: userMessage?.content ?? userMessage ?? '',
      authoring: session.authoring,
      pacingBeat
    });
    if (deterministic.guardrailLines.length) {
      messages[1].content += `\n\n必须遵守的场记红线：\n${deterministic.guardrailLines.map((line) => `- ${line}`).join('\n')}`;
    }
    const providerResult = await completeFn({
      provider: fastProvider,
      fallbackChain,
      messages,
      taskKey: 'preflight',
      signal
    });
    signal?.throwIfAborted();
    const rawText = typeof providerResult === 'string' ? providerResult : (providerResult?.content || '');
    const outline = formatCoDirectorGuidance(rawText);
    // 分镜是建议，不能推翻玩家已经声明完成的事实。
    const stageManagerBrief = [deterministic.formattedBrief, outline,
      outline ? '分镜仅供参考。若与本轮玩家已完成的动作、收付款方向或已知事实冲突，以已发生的事实为准。' : ''
    ].filter(Boolean).join('\n\n').slice(0, 720);
    return {
      mode,
      preflightUsed: Boolean(outline),
      outline,
      stageManagerBrief: stageManagerBrief || deterministic.formattedBrief,
      guardrailCount: deterministic.guardrailCount,
      departedActors: deterministic.departedActors,
      providerResult: isPlainObject(providerResult) ? providerResult : null,
      messages
    };
  } catch (error) {
    propagateAbort(signal, error);
    return {
      mode,
      preflightUsed: false,
      outline: '',
      stageManagerBrief: deterministic.formattedBrief,
      guardrailCount: deterministic.guardrailCount,
      departedActors: deterministic.departedActors,
      providerResult: null,
      messages: null
    };
  }
}

/**
 * Stage 2a：确定性硬穿帮审计（硬事实/涉密越界 + 离场幽灵说话 + 严重抢白越权）。
 */
export function auditDraftContinuity({
  rawContent = '',
  memory = {},
  userMessage = '',
  playerName = '',
  departedActors = [],
  checkAgency = true
} = {}) {
  const actionParsed = extractActionEnvelope(String(rawContent || ''));
  const { content: visibleText, speaker } = parseRoleplayResponse(actionParsed.content);
  const userText = String(userMessage?.content ?? userMessage ?? '');
  const violations = [];

  const hardFactResult = validateNarrativeHardFacts(visibleText, memory);
  for (const conflict of hardFactResult.conflicts || []) {
    violations.push({
      kind: conflict.kind === 'character-secret-boundary' ? 'secret-boundary' : 'hard-fact',
      id: String(conflict.id || 'hard-fact'),
      summary: String(conflict.fact || '与已确认硬事实冲突'),
      evidence: String(conflict.matched || '')
    });
  }

  for (const actorName of Array.isArray(departedActors) ? departedActors : []) {
    const cleanName = String(actorName || '').trim();
    if (cleanName.length < 2) continue;
    const escaped = escapeRegExp(cleanName);
    const speechRegex = new RegExp(`(?:^|\\n)\\[${escaped}\\]|${escaped}[^。！？\\n“「]{0,8}(?:说道|开口|问道|笑道|冷笑|低声|喝道|叹道|答道|应道|道|说|问|笑|喝|叹)[：:]\\s*[“「][^”」]+`, 'u');
    const match = speaker === cleanName && /[「“『"]/.test(visibleText)
      ? { 0: '【' + cleanName + '】', index: visibleText.search(/[「“『"]/) }
      : visibleText.match(speechRegex);
    if (match && !hasReturned(userText + '。' + visibleText.slice(0, match.index), cleanName, departedActors)) {
      violations.push({
        kind: 'departed-actor-speech',
        id: `departed-${cleanName}`,
        summary: `角色「${cleanName}」当前不在场，不得凭空开口对话`,
        evidence: match[0].trim().slice(0, 60)
      });
    }
  }

  const cleanPlayer = String(playerName || '').trim();
  if (checkAgency && cleanPlayer.length >= 2 && !/^(?:你|我|玩家)$/u.test(cleanPlayer)) {
    const escapedPlayer = escapeRegExp(cleanPlayer);
    const hijackRegex = new RegExp(`${escapedPlayer}[^。！？\\n“「]{0,6}(?:说道|开口道|回答道|冷笑道|点头道|沉声道)[：:]\\s*[“「]([^”」]{6,})[”」]`, 'u');
    const match = visibleText.match(hijackRegex);
    if (match && !userText.includes(match[1].slice(0, 6))) {
      violations.push({
        kind: 'player-agency-hijack',
        id: 'player-speech-hijack',
        summary: `禁止替主角「${cleanPlayer}」编造未声明的直接台词`,
        evidence: match[0].trim().slice(0, 60)
      });
    }
  }

  return {
    passed: violations.length === 0,
    violations,
    hardFactResult
  };
}

/**
 * Stage 2b：检测到硬穿帮时触发最多 1 次最小手术式定点自愈重修。
 */
export async function healContinuityDraft({
  rawContent = '',
  audit = null,
  userMessage = '',
  characterName = '',
  memory = {},
  playerName = '',
  departedActors = [],
  checkAgency = true,
  provider = null,
  fallbackChain = [],
  completeFn = null,
  signal = null
} = {}) {
  signal?.throwIfAborted();
  const initialViolations = Array.isArray(audit?.violations) ? audit.violations : [];
  if (!initialViolations.length || !provider || typeof completeFn !== 'function') {
    return {
      healed: false,
      content: rawContent,
      attempts: 0,
      resolvedViolations: [],
      remainingViolations: initialViolations,
      providerResult: null,
      messages: null
    };
  }

  const issueLines = initialViolations.map((v, idx) => (
    `${idx + 1}. [${v.kind}] ${v.summary}${v.evidence ? `（触发片段：「${v.evidence}」）` : ''}`
  ));
  const messages = [
    {
      role: 'system',
      content: [
        '你是互动叙事剧场的终审校对总编。',
        '请仅针对下列硬性穿帮问题对原草稿执行最小手术式修正，完整保留原有文风、节奏、环境描写与末尾任何结构化选项/块格式。',
        '严禁输出解释、分析、 apology 或修改说明；直接输出修正后的完整回复正文。'
      ].join('\n')
    },
    {
      role: 'user',
      content: [
        characterName ? `核心角色：${characterName}` : '',
        `玩家本轮输入：${String(userMessage?.content ?? userMessage ?? '').slice(0, 320)}`,
        `必须修正的硬穿帮清单：\n${issueLines.join('\n')}`,
        `原草稿：\n${String(rawContent || '')}`
      ].filter(Boolean).join('\n\n')
    }
  ];

  try {
    const providerResult = await completeFn({
      primaryProvider: provider,
      fallbackChain,
      messages,
      taskKey: 'chat',
      signal
    });
    signal?.throwIfAborted();
    const nextContent = String(typeof providerResult === 'string' ? providerResult : (providerResult?.content || '')).trim();
    if (!nextContent) {
      return {
        healed: false,
        content: rawContent,
        attempts: 1,
        resolvedViolations: [],
        remainingViolations: initialViolations,
        providerResult: isPlainObject(providerResult) ? providerResult : null,
        messages
      };
    }

    const recheck = auditDraftContinuity({
      rawContent: nextContent,
      memory,
      userMessage,
      playerName,
      departedActors,
      checkAgency
    });
    const remainingIds = new Set(recheck.violations.map((v) => v.id));
    const resolvedViolations = initialViolations.filter((v) => !remainingIds.has(v.id));
    return {
      healed: recheck.passed,
      content: recheck.passed ? nextContent : rawContent,
      attempts: 1,
      resolvedViolations,
      remainingViolations: recheck.passed ? recheck.violations : initialViolations,
      providerResult: isPlainObject(providerResult) ? providerResult : null,
      messages
    };
  } catch (error) {
    propagateAbort(signal, error);
    return {
      healed: false,
      content: rawContent,
      attempts: 1,
      resolvedViolations: [],
      remainingViolations: initialViolations,
      providerResult: null,
      messages
    };
  }
}

function projectFlatMvuForSettlement(lightFrontendState = {}) {
  const source = isPlainObject(lightFrontendState?.values)
    ? lightFrontendState.values
    : (isPlainObject(lightFrontendState?.variables)
      ? lightFrontendState.variables
      : (isPlainObject(lightFrontendState?.state) ? lightFrontendState.state : {}));
  const out = {};
  const walk = (obj, prefix, depth) => {
    if (depth > 2 || !isPlainObject(obj)) return;
    for (const [k, v] of Object.entries(obj)) {
      if (k.startsWith('$') || k === '__meta') continue;
      const p = prefix ? `${prefix}.${k}` : k;
      if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        out[p] = v;
      } else if (isPlainObject(v)) {
        walk(v, p, depth + 1);
      }
    }
  };
  walk(source, '', 0);
  return out;
}

function parseSettlementJson(rawText = '') {
  const cleaned = stripThinkAndFences(rawText);
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Stage 3：快脑专职结算 MVU 变量增量与伏笔账本状态（不阻塞正文文风）。
 */
export async function settleTurnStateWithFastBrain({
  session = {},
  assistantMessage = {},
  userMessage = '',
  fastProvider = null,
  fallbackChain = [],
  completeFn = null,
  signal = null
} = {}) {
  signal?.throwIfAborted();
  if (!fastProvider || typeof completeFn !== 'function' || assistantMessage?.contextExcluded === true) {
    return { settled: false, mvuCount: 0, promiseCount: 0, providerResult: null, messages: null };
  }

  const mvuState = normalizeMvuSnapshot(session?.memory?.lightFrontendState);
  const canSettleMvu = Boolean(mvuState?.enabled);
  const touched = [];
  function reservePath(operation) {
    const { scope, path } = resolveStateScopePath(operation?.path);
    const key = [scope, ...path];
    if (!path.length || touched.some(other => other.slice(0, Math.min(other.length, key.length))
      .every((part, i) => part === key[i]))) return false;
    touched.push(key);
    return true;
  }
  for (const envelope of assistantMessage.mvuPatches || []) {
    for (const operation of envelope?.operations || []) reservePath(operation);
  }
  const promises = Array.isArray(session?.authoring?.promises) ? session.authoring.promises : [];
  const activePromises = promises.filter((p) => p && (p.status === 'open' || p.status === 'advanced')).slice(0, 8);

  if (!canSettleMvu && activePromises.length === 0) {
    return { settled: false, mvuCount: 0, promiseCount: 0, providerResult: null, messages: null };
  }

  const mvuSnapshot = canSettleMvu ? JSON.stringify(projectFlatMvuForSettlement(mvuState)).slice(0, 2400) : '';
  const promiseLines = activePromises.map((p) => `- [${p.id}] ${p.title}（当前：${p.status}）`).join('\n');

  const messages = [
    {
      role: 'system',
      content: [
        '你是互动叙事剧场的后台状态结算员（场记账房）。',
        '根据本轮玩家行动与已发生的助手正文，严格判定需要更新的 MVU 变量或伏笔承诺状态。',
        '若正文没有明确体现变化，必须返回空数组，严禁臆造或猜测。优先使用已有路径，数值变量保持数值类型。',
        '只看已经发生的叙述，忽略选项、假设、计划和旧账。收入增加余额，支出扣减余额，单次收支不得重复入账。',
        '仅输出单个合法 JSON 对象：',
        '{"mvuOperations":[{"op":"set"|"increment","path":"变量路径","value":数值或文本}],"promiseUpdates":[{"id":"伏笔ID","status":"advanced"|"fulfilled"}]}'
      ].join('\n')
    },
    {
      role: 'user',
      content: [
        session.memory?.worldState?.protagonist?.name ? '玩家姓名：' + session.memory.worldState.protagonist.name : '',
        canSettleMvu ? `当前 MVU 变量：\n${mvuSnapshot}` : '',
        touched.length ? '本轮已经更新，禁止再次结算的路径：' + touched.map(key => key.join('.')).join('、') : '',
        activePromises.length ? `活跃伏笔承诺：\n${promiseLines}` : '',
        `玩家本轮行动：${String(userMessage?.content ?? userMessage ?? '').slice(0, 320)}`,
        `本轮已发生正文：\n${String(assistantMessage?.content || '').slice(0, 1800)}`
      ].filter(Boolean).join('\n\n')
    }
  ];

  try {
    const providerResult = await completeFn({
      primaryProvider: fastProvider,
      fallbackChain,
      messages,
      taskKey: 'settlement',
      signal
    });
    signal?.throwIfAborted();
    const parsed = parseSettlementJson(typeof providerResult === 'string' ? providerResult : (providerResult?.content || ''));
    if (!parsed) {
      return { settled: false, error: 'INVALID_SETTLEMENT_JSON', mvuCount: 0, promiseCount: 0, providerResult: isPlainObject(providerResult) ? providerResult : null, messages };
    }

    let mvuCount = 0;
    const rawOps = Array.isArray(parsed.mvuOperations) ? parsed.mvuOperations : [];
    const validOps = rawOps.filter((op) => (
      isPlainObject(op)
      && (op.op === 'set' || op.op === 'increment')
      && String(op.path || '').trim()
      && (typeof op.value === 'string' || typeof op.value === 'boolean' || Number.isFinite(op.value))
      && (op.op !== 'increment' || Number.isFinite(op.value))
      && reservePath(op)
    )).slice(0, 16);

    if (canSettleMvu && validOps.length > 0) {
      const envelope = {
        spec: MVU_PATCH_SPEC,
        expectedRevision: mvuState.revision,
        summary: '快脑场记并行结算',
        operations: validOps
      };
      const applied = applyMvuPatchEnvelope(mvuState, envelope, { recoverRevisionConflict: true });
      session.memory = session.memory && typeof session.memory === 'object' ? session.memory : {};
      session.memory.lightFrontendBaseline ??= structuredClone(mvuState);
      session.memory.lightFrontendState = structuredClone(applied.state);
      assistantMessage.mvuPatches = [
        ...(Array.isArray(assistantMessage.mvuPatches) ? assistantMessage.mvuPatches : []),
        applied.envelope
      ];
      mvuCount = validOps.length;
    }

    const promiseUpdates = [];
    const rawPromiseUpdates = Array.isArray(parsed.promiseUpdates) ? parsed.promiseUpdates : [];
    const nowIso = new Date().toISOString();
    for (const upd of rawPromiseUpdates) {
      const targetId = String(upd?.id || '').trim();
      const nextStatus = String(upd?.status || '').trim();
      if (!targetId || !nextStatus) continue;
      if (promiseUpdates.some(update => update.id === targetId)) continue;
      const promise = activePromises.find((p) => p && String(p.id || '') === targetId);
      if (!promise) continue;
      const allowed = PROMISE_ALLOWED_TRANSITIONS[String(promise.status || 'open')];
      if (!allowed?.has(nextStatus)) continue;
      promise.status = nextStatus;
      promise.updatedAt = nowIso;
      promiseUpdates.push({ id: targetId, status: nextStatus, updatedAt: nowIso });
    }
    const promiseCount = promiseUpdates.length;
    if (promiseCount > 0 && session.authoring) {
      session.authoring.updatedAt = nowIso;
    }

    return {
      settled: mvuCount > 0 || promiseCount > 0,
      mvuCount,
      promiseCount,
      promiseUpdates,
      providerResult: isPlainObject(providerResult) ? providerResult : null,
      messages
    };
  } catch (error) {
    propagateAbort(signal, error);
    return { settled: false, error: 'SETTLEMENT_FAILED', mvuCount: 0, promiseCount: 0, providerResult: null, messages };
  }
}

export function buildPipelineReport({
  preflight = null,
  pureProseWriter = false,
  selfHeal = null,
  settlement = null
} = {}) {
  return {
    mode: String(preflight?.mode || 'standard'),
    stageGuardrailCount: Number(preflight?.guardrailCount || 0),
    preflightUsed: preflight?.preflightUsed === true,
    pureProseWriter: pureProseWriter === true,
    selfHealed: selfHeal?.healed === true,
    selfHealAttempts: Number(selfHeal?.attempts || 0),
    resolvedViolations: Array.isArray(selfHeal?.resolvedViolations)
      ? selfHeal.resolvedViolations.map((v) => ({ id: v.id, kind: v.kind, summary: v.summary }))
      : [],
    ...(selfHeal?.groundedFallback ? { groundedFallback: true } : {}),
    ...(settlement?.error ? { settlementError: settlement.error } : {}),
    ...(settlement?.promiseUpdates?.length ? { promiseUpdates: settlement.promiseUpdates } : {}),
    settledMvuCount: Number(settlement?.mvuCount || 0),
    settledPromiseCount: Number(settlement?.promiseCount || 0)
  };
}
