import { renderGroundedLedger } from './groundedLedger.js';
import crypto from 'node:crypto';

export const ACTION_PROTOCOL_SPEC = 'lra.action/v1';
export const MAX_ACTIONS_PER_ENVELOPE = 20;

const ACTION_TYPES = new Set([
  'commitment.update',
  'item.register',
  'item.move',
  'item.transfer',
  'state.set',
  'state.increment',
  'state.append',
  'state.remove',
  'actor.move',
  'actor.status',
  'actor.knowledge.add',
  'actor.relationship.adjust',
  'quest.update',
  'clock.advance'
]);
const VISIBILITIES = new Set(['public', 'private', 'director']);
const CONDITION_OPERATORS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'includes', 'exists']);
const BLOCK_PATTERNS = [
  /```lra-actions\s*([\s\S]*?)```/gi,
  /<lra-actions>\s*([\s\S]*?)<\/lra-actions>/gi
];

export class ActionProtocolError extends Error {
  constructor(code, detail = '') {
    super(code);
    this.name = 'ActionProtocolError';
    this.code = code;
    this.detail = detail;
  }
}

export function normalizeActionEnvelope(input, { maxActions = MAX_ACTIONS_PER_ENVELOPE, rejectedActions = null } = {}) {
  const source = Array.isArray(input) ? { actions: input } : input;
  if (!isPlainObject(source)) throw new ActionProtocolError('ACTION_ENVELOPE_INVALID');

  const spec = String(source.spec || source.schema || ACTION_PROTOCOL_SPEC).trim();
  if (spec !== ACTION_PROTOCOL_SPEC) {
    throw new ActionProtocolError('ACTION_SPEC_UNSUPPORTED', spec);
  }

  const sourceActions = Array.isArray(source.actions) ? source.actions : [];
  if (!sourceActions.length) throw new ActionProtocolError('ACTION_LIST_EMPTY');
  if (sourceActions.length > maxActions) {
    throw new ActionProtocolError('ACTION_LIST_TOO_LARGE', String(sourceActions.length));
  }

  const baseRevision = source.baseRevision === undefined || source.baseRevision === null
    ? null
    : normalizeNonNegativeInteger(source.baseRevision, 'ACTION_BASE_REVISION_INVALID');

  return {
    spec: ACTION_PROTOCOL_SPEC,
    id: normalizeId(source.id, 'envelope'),
    actorId: normalizeOptionalId(source.actorId || source.actor || 'narrator') || 'narrator',
    summary: normalizeText(source.summary || source.intent, 240),
    baseRevision,
    actions: sourceActions.flatMap((action, index) => {
      try { return [normalizeAction(action, index)]; }
      catch (error) {
        if (!Array.isArray(rejectedActions)) throw error;
        rejectedActions.push({ index, code: error.code || 'ACTION_INVALID', detail: error.detail || '' });
        return [];
      }
    })
  };
}

export function extractActionEnvelope(text) {
  const source = String(text || '');
  let rawPayload = '';
  let matchedBlock = '';

  for (const pattern of BLOCK_PATTERNS) {
    pattern.lastIndex = 0;
    const match = pattern.exec(source);
    if (match) {
      matchedBlock = match[0];
      rawPayload = match[1];
      break;
    }
  }

  if (!matchedBlock) {
    return { content: source, envelope: null, error: null, rawPayload: '' };
  }

  const content = stripActionBlocks(source).trimEnd();
  try {
    const parsed = JSON.parse(String(rawPayload || '').trim());
    const rejectedActions = [];
    const envelope = normalizeActionEnvelope(parsed, { rejectedActions });
    return {
      content,
      envelope: envelope.actions.length ? envelope : null,
      error: rejectedActions.length
        ? new ActionProtocolError('ACTION_ITEMS_INVALID', JSON.stringify(rejectedActions))
        : null,
      rawPayload: String(rawPayload || '').trim()
    };
  } catch (error) {
    const protocolError = error instanceof ActionProtocolError
      ? error
      : new ActionProtocolError('ACTION_JSON_INVALID', error.message);
    return { content, envelope: null, error: protocolError, rawPayload: String(rawPayload || '').trim() };
  }
}

export function stripActionBlocks(text) {
  let result = String(text || '');
  for (const pattern of BLOCK_PATTERNS) {
    pattern.lastIndex = 0;
    result = result.replace(pattern, '');
  }
  return result;
}

export function buildActionProtocolPrompt({ memory, targetSpeaker } = {}) {
  const revision = Number(memory?.simulation?.revision || 0);
  const speaker = String(targetSpeaker || '').trim();
  return [
    '# 世界动作协议',
    `当前状态修订号：${revision}。`,
    '叙事正文之后，如本回合确实造成可持续的世界变化，必须追加一个且仅一个 ```lra-actions JSON 块；没有稳定变化时不要输出该块。',
    '动作只是提议，最终由本地裁定器执行。不要在正文中解释协议，也不要把协议块当作对白。',
    '允许类型：state.set、state.increment、state.append、state.remove、actor.move、actor.status、actor.knowledge.add、actor.relationship.adjust、quest.update、clock.advance、commitment.update、item.register、item.move、item.transfer。',
    '每个动作应给出 reason；不确定的事实不要写入。私密情报使用 visibility=private，只有导演视图可见。',
    '字段约束：state.set/append/remove 使用 path 和 value；state.increment 使用 path 和数值 delta。path 的每一段只能由英文字母、数字、下划线构成，不能用中文键。flags 是对象，例如 state.set 写 flags.deposit_pending，不可直接 append flags。中文事实写在 value 内。',
    'actor.move 使用 actorId、location；actor.status 使用 actorId、status；actor.knowledge.add 使用 actorId、fact；actor.relationship.adjust 使用 actorId、targetId、数值 delta（-100 到 100），不得用文字关系替代 delta。',
    'quest.update 使用 questId、status、progress；clock.advance 使用正整数 minutes。当前时钟已结算常规耗时，不要重复推进，更不能把约定日期、对白或回忆推进为当前时间。',
    '承诺使用 commitment.update：commitmentId、status（proposed待协商/committed已承诺/executed已执行/rejected已拒绝）、title（原文中可引用的简短事项名）、terms（原文条件）、counterparty（NPC名称或ID）、evidence:{source:"user"或"assistant",quote:"本轮逐字原文"}。先记录 proposed；玩家和对方都明确接受同一方案才可 committed，完成履行后才可 executed。若一方已明确确认、另一方稍后才接受，应分别保留证据；拒绝或不确定不能当成同意。不能同时把新提议写成已承诺，不能修改旧提议条款；改价另建提议。NPC对白不能证明玩家承诺。',
    '角色提出替代方案时，完整准确地保留原话及条件，并把它与原方案分开；不要把未获同意的替代方案当作双方约定。条件分散或含糊时保持待协商，不要编造条款或替玩家选择。',
    '已有物品使用下方清单中的 itemId。移动使用 item.move：itemId、quantity、actor（实际行动者）、holder（新持有人名称，放在桌面等无持有人时为空字符串）、location（原文中确切位置，随身用“随身”）、evidence。container可注明物品仍在其中的容器，整匣移到桌面不等于丹药已经出匣。该动作只改变持有人和位置，数量自动拆分，总量及所有者不变；归还/取回沿用原itemId，不得register重复物品。',
    '只有明确赠送才使用 item.transfer，字段同move并增加owner（新所有者）；寄存、借用、代管一律不能改变owner。新增物品使用item.register：itemId、name、quantity、unit、evidence，须有玩家本轮明确携带/获得原文，不能凭模型臆造。',
    '证据必须逐字引用本轮玩家输入或正文，包含物品全名、数量与明确动作；对白中的计划/假设/转述不是实际移动。不要在正文代替玩家移动物品或接受条件。持有记录启用后禁止state.*覆盖protagonist.inventory，禁止绕过协议写itemLedger/commitments；这些记录与背包、资源账自动同步。对已纳入账本的物品不要再写自由格式resources/flags副本。',
    renderGroundedLedger(memory),
    `可用角色 ID：${JSON.stringify((memory?.simulation?.actors || []).map(actor => ({ id: actor.id, name: actor.name })))}。只能引用已有 ID。`,
    speaker ? `当前指定发言角色：${speaker}。该角色只能依据其已知信息行动。` : '',
    '格式示例：',
    '```lra-actions',
    JSON.stringify({
      spec: ACTION_PROTOCOL_SPEC,
      baseRevision: revision,
      actorId: speaker || 'narrator',
      summary: '本回合稳定变化',
      actions: [
        { type: 'item.register', itemId: 'old-key', name: '旧铜钥匙', quantity: 1, evidence: { source: 'user', quote: '我拾起旧铜钥匙' }, reason: '玩家明确拾取' }
      ]
    }),
    '```'
  ].filter(Boolean).join('\n');
}

function normalizeAction(input, index) {
  if (!isPlainObject(input)) throw new ActionProtocolError('ACTION_INVALID', String(index));
  const type = String(input.type || '').trim();
  if (!ACTION_TYPES.has(type)) throw new ActionProtocolError('ACTION_TYPE_UNSUPPORTED', type || String(index));

  const base = {
    id: normalizeId(input.id, `action-${index + 1}`),
    type,
    visibility: normalizeVisibility(input.visibility),
    reason: normalizeText(input.reason, 300),
    conditions: normalizeConditions(input.conditions)
  };

  if (type === 'commitment.update' || type.startsWith('item.')) {
    const evidence = input.evidence || {};
    if (!['user', 'assistant'].includes(evidence.source)) throw new ActionProtocolError('LEDGER_EVIDENCE_SOURCE_INVALID');
    const grounded = { ...base, evidence: { source: evidence.source, quote: requiredText(evidence.quote, 'LEDGER_EVIDENCE_REQUIRED', 1000) } };
    if (type === 'commitment.update') {
      if (!['proposed', 'committed', 'executed', 'rejected'].includes(input.status)) throw new ActionProtocolError('LEDGER_STATUS_INVALID');
      return { ...grounded, commitmentId: requiredId(input.commitmentId || input.commitment || input.id || input.title), status: input.status,
        title: normalizeText(input.title, 80), terms: normalizeText(input.terms, 600), counterparty: normalizeOptionalId(input.counterparty) };
    }
    const quantity = Number(input.quantity);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000000) throw new ActionProtocolError('LEDGER_QUANTITY_INVALID');
    return { ...grounded, itemId: requiredId(input.itemId || input.item || input.id || input.name), quantity,
      name: normalizeText(input.name, 80), unit: normalizeText(input.unit, 8), actor: normalizeOptionalId(input.actor),
      owner: normalizeOptionalId(input.owner), holder: normalizeOptionalId(input.holder), location: normalizeText(input.location, 160), container: normalizeText(input.container, 40) };
  }

  if (type.startsWith('state.')) {
    base.path = normalizePath(input.path);
    if (type === 'state.increment') {
      const delta = parseFiniteNumericDelta(input.delta ?? input.amount ?? input.value);
      if (!Number.isFinite(delta) || Math.abs(delta) > 1_000_000) {
        throw new ActionProtocolError('ACTION_DELTA_INVALID', base.path);
      }
      base.delta = delta;
    } else {
      base.value = cloneSerializable(input.value);
    }
    return base;
  }

  if (type === 'actor.move') {
    return { ...base, actorId: requiredActorId(input), location: requiredText(input.location || input.to || input.value, 'ACTION_LOCATION_REQUIRED', 160) };
  }
  if (type === 'actor.status') {
    return { ...base, actorId: requiredActorId(input), status: requiredText(input.status || input.value, 'ACTION_STATUS_REQUIRED', 240) };
  }
  if (type === 'actor.knowledge.add') {
    return { ...base, actorId: requiredActorId(input), fact: requiredText(input.fact || input.value || input.knowledge || input.content || input.text || input.note, 'ACTION_FACT_REQUIRED', 500) };
  }
  if (type === 'actor.relationship.adjust') {
    const delta = parseFiniteNumericDelta(input.delta ?? input.amount ?? input.value);
    if (!Number.isFinite(delta) || delta < -100 || delta > 100) {
      throw new ActionProtocolError('ACTION_RELATIONSHIP_DELTA_INVALID');
    }
    return {
      ...base,
      actorId: requiredActorId(input),
      targetId: requiredTargetId(input),
      delta
    };
  }
  if (type === 'quest.update') {
    const progress = input.progress === undefined ? null : Number(input.progress);
    if (progress !== null && (!Number.isFinite(progress) || progress < 0 || progress > 100)) {
      throw new ActionProtocolError('ACTION_QUEST_PROGRESS_INVALID');
    }
    return {
      ...base,
      questId: requiredId(input.questId || input.quest || input.id || input.title),
      title: normalizeText(input.title, 160),
      status: normalizeQuestStatus(input.status),
      progress,
      note: normalizeText(input.note, 500)
    };
  }

  const minutes = parseClockMinutes(input.minutes ?? input.duration ?? input.amount ?? input.value);
  if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 10080) {
    throw new ActionProtocolError('ACTION_CLOCK_MINUTES_INVALID');
  }
  return { ...base, minutes };
}

function normalizeConditions(input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input) || input.length > 5) throw new ActionProtocolError('ACTION_CONDITIONS_INVALID');
  return input.map((condition) => {
    if (!isPlainObject(condition)) throw new ActionProtocolError('ACTION_CONDITION_INVALID');
    const operator = String(condition.operator || condition.op || 'eq').trim().toLowerCase();
    if (!CONDITION_OPERATORS.has(operator)) throw new ActionProtocolError('ACTION_CONDITION_OPERATOR_INVALID', operator);
    return {
      path: normalizePath(condition.path),
      operator,
      value: operator === 'exists' ? Boolean(condition.value ?? true) : cloneSerializable(condition.value)
    };
  });
}

function normalizePath(value) {
  let raw = String(value || '').trim();
  raw = raw
    .replace(/^\$\.?/, '')
    .replace(/^(?:worldState|state)\./, '')
    .replace(/\[([^\]]+)\]/g, '.$1')
    .replace(/\//g, '.');
  const segments = raw.split('.').map((s) => s.trim()).filter(Boolean);
  if (!segments.length || segments.length > 8) throw new ActionProtocolError('ACTION_PATH_INVALID', String(value || ''));
  if (segments.some((segment) => (
    !/^[\p{L}_][\p{L}\p{N}_-]{0,63}$/u.test(segment)
    || ['__proto__', 'prototype', 'constructor'].includes(segment)
  ))) {
    throw new ActionProtocolError('ACTION_PATH_INVALID', String(value || ''));
  }
  return segments.join('.');
}

function requiredActorId(input = {}) {
  return requiredId(
    input.actorId ?? input.actor ?? input.characterId ?? input.character ?? input.npcId ?? input.npc ?? input.from ?? input.speaker ?? input.name
  );
}

function requiredTargetId(input = {}) {
  return requiredId(input.targetId ?? input.target ?? input.to ?? input.targetName ?? input.otherId);
}

function parseFiniteNumericDelta(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
  if (typeof raw !== 'string') return NaN;
  const trimmed = raw.trim();
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) return NaN;
  return Number(trimmed);
}

function parseClockMinutes(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.round(raw) : NaN;
  if (typeof raw !== 'string') return NaN;
  const trimmed = raw.trim();
  if (/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) return Math.round(Number(trimmed));
  const unitMatch = trimmed.match(/^([+-]?\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes|分|分钟|h|hr|hrs|hour|hours|小时|个?时辰|d|day|days|天|日)$/iu);
  if (!unitMatch) return NaN;
  const num = Number(unitMatch[1]);
  const unitText = trimmed.slice(unitMatch[1].length).trim().toLowerCase();
  if (/^(?:h|hr|hrs|hour|hours|小时)$/.test(unitText)) return Math.round(num * 60);
  if (/^个?时辰$/.test(unitText)) return Math.round(num * 120);
  if (/^(?:d|day|days|天|日)$/.test(unitText)) return Math.round(num * 1440);
  return Math.round(num);
}

function normalizeQuestStatus(value) {
  const status = String(value || '').trim().toLowerCase();
  if (!status) return '';
  if (!['inactive', 'active', 'blocked', 'completed', 'failed'].includes(status)) {
    throw new ActionProtocolError('ACTION_QUEST_STATUS_INVALID', status);
  }
  return status;
}

function normalizeVisibility(value) {
  const visibility = String(value || 'public').trim().toLowerCase();
  return VISIBILITIES.has(visibility) ? visibility : 'public';
}

function normalizeId(value, prefix) {
  const normalized = normalizeOptionalId(value);
  return normalized || `${prefix}-${crypto.randomUUID()}`;
}

function requiredId(value) {
  const id = normalizeOptionalId(value);
  if (!id) throw new ActionProtocolError('ACTION_ACTOR_ID_REQUIRED');
  return id;
}

function normalizeOptionalId(value) {
  const id = String(value || '').trim();
  if (!id) return '';
  if (!/^[A-Za-z0-9_.:\-\u4e00-\u9fff]{1,100}$/.test(id)) throw new ActionProtocolError('ACTION_ID_INVALID', id);
  return id;
}

function requiredText(value, code, limit) {
  const text = normalizeText(value, limit);
  if (!text) throw new ActionProtocolError(code);
  return text;
}

function normalizeText(value, limit) {
  return String(value || '').trim().slice(0, limit);
}

function normalizeNonNegativeInteger(value, code) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) throw new ActionProtocolError(code);
  return number;
}

function cloneSerializable(value) {
  if (value === undefined) return null;
  let serialized;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new ActionProtocolError('ACTION_VALUE_NOT_SERIALIZABLE');
  }
  if (serialized === undefined || serialized.length > 16000) {
    throw new ActionProtocolError('ACTION_VALUE_INVALID');
  }
  return JSON.parse(serialized);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
