import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import { stat } from 'node:fs/promises';
import { createDefaultMemory } from '../agent/memoryUpdater.js';
import { enrichNarrativeState } from '../config/narrativeProfiles.js';
import { createAuthoringLedger, normalizeAuthoringLedger } from '../authoring/authoringLedger.js';
import { DEFAULT_AGENT_PROFILE_ID, normalizeAgentProfileId } from '../authoring/agentProfiles.js';
import { materializeSessionOwnedConfig } from '../config/sessionScopedConfig.js';
import { normalizeResponseLengthMode } from '../agent/responseContract.js';
import { normalizeRoleplayMode } from '../agent/roleplayMode.js';
import { normalizeActivationStrategy } from '../agent/groupSpeakerSelector.js';
import { createDegradedKnowledgeGraphState } from '../knowledgeGraph/knowledgeGraphService.js';
import { GlobalMvuStore } from '../memory/globalMvuStore.js';
import { ensureEventLog, appendSessionEvents } from '../agent/sessionEventLog.js';

const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

export class SessionService {
  constructor(store, { knowledgeGraphService = null, stateTimeMachine = null } = {}) {
    this.store = store;
    this.writeTails = new Map();
    this.lockContext = new AsyncLocalStorage();
    this.summaryCache = new Map();
    this.knowledgeGraphService = knowledgeGraphService;
    this.stateTimeMachine = stateTimeMachine;
    this.globalMvuStore = new GlobalMvuStore(store);
  }

  async getSession(sessionId = 'main', { hydrateKnowledgeGraph = true } = {}) {
    const id = validateSessionId(sessionId);
    const session = await this.store.read(sessionPath(id), createSession(id));
    const enriched = enrichSessionNarrativeState(session);
    // 读同步：把跨会话 global 根合并进会话（落盘值优先，接收其他会话的更新）
    const result = hydrateKnowledgeGraph ? await this.hydrateKnowledgeGraph(enriched) : enriched;
    // 图谱层可能返回拷贝。变更基线必须绑定到调用方后续会保存的对象。
    await this.globalMvuStore.mergeIntoSession(result);
    // 影子事件日志：迁移旧会话 + 挂载基线快照（messages 仍是唯一事实源）
    ensureEventLog(result);
    return result;
  }

  withSessionLock(sessionId = 'main', work) {
    const id = validateSessionId(sessionId || 'main');
    const held = this.lockContext.getStore();
    if (held?.has(id)) return Promise.resolve().then(work);

    const nextHeld = new Set(held || []);
    nextHeld.add(id);
    const run = (this.writeTails.get(id) || Promise.resolve()).then(() => (
      this.lockContext.run(nextHeld, work)
    ));
    const tail = run.catch(() => {});
    this.writeTails.set(id, tail);
    tail.finally(() => { if (this.writeTails.get(id) === tail) this.writeTails.delete(id); });
    return run;
  }

  withWriteLock(id, work) {
    return this.withSessionLock(id, work);
  }

  async mutateSession(sessionId = 'main', mutator, { hydrateKnowledgeGraph = true } = {}) {
    const id = validateSessionId(sessionId || 'main');
    return this.withSessionLock(id, async () => {
      const session = await this.getSession(id, { hydrateKnowledgeGraph });
      const result = await mutator(session);
      const target = result && typeof result === 'object' && result.id ? result : session;
      await this.writeSession(target);
      return target;
    });
  }

  async saveSession(session, checkpointPlan) {
    return this.withWriteLock(validateSessionId(session?.id), () => this.writeSession(session, checkpointPlan));
  }

  async saveSessionIfUnchanged(session, expectedRevision, checkpointPlan) {
    return this.withWriteLock(validateSessionId(session?.id), async () => {
      const stored = await this.store.read(sessionPath(session.id), null);
      if (!stored || (stored.storageRevision || '') !== expectedRevision) return null;
      await this.globalMvuStore.mergeIntoSession(session);
      return this.writeSession(session, checkpointPlan);
    });
  }

  async writeSession(session, checkpointPlan) {
    const id = validateSessionId(session?.id);
    session.storageRevision = crypto.randomUUID();
    // 事件日志随 spread 一起进入 next（基线即日志，不依赖对象身份）
    ensureEventLog(session);
    const next = await this.hydrateKnowledgeGraph({ ...session, id });
    Object.assign(session, next);
    // 影子事件日志：diff 基线生成事件追加（在会话锁保护区内调用）
    appendSessionEvents(next);
    // 同步回调用方持有的引用，保证同一会话对象多次 save 时增量事件持续积累
    session.eventLog = next.eventLog;
    delete next.checkpointError;
    delete session.checkpointError;
    await this.store.write(sessionPath(id), next);
    this.summaryCache.delete(id);
    try {
      // JSON 是会话事实源。写盘成功后才在同一个 SQLite 事务中更新索引和检查点。
      if (this.stateTimeMachine?.syncSession(next, summarizeSession(next), checkpointPlan) === false) {
        throw new Error('CHECKPOINT_UNAVAILABLE');
      }
    } catch (error) {
      session.checkpointError = next.checkpointError = 'CHECKPOINT_SYNC_FAILED';
      console.warn('[checkpoint] sync failed', error?.code || error?.name);
    }
    // 写传播：把会话内 global 根落盘（会话快照优先）；失败不阻塞会话保存
    try {
      await this.globalMvuStore.persistFromSession(session);
    } catch (error) {
      next.globalMvuError = String(error?.message || 'GLOBAL_MVU_PERSIST_FAILED');
    }
    return next;
  }

  // JSON 写成而 SQLite 提交中断时，在下次打开时光机时补建当前尾节点。
  // 不能拿尾节点的状态填充中间回合，更不能覆盖旧分支。
  reconcileStateIndex(session) {
    const machine = this.stateTimeMachine;
    if (!machine?.needsReconciliation?.(session)) return;
    const last = session.messages.at(-1);
    const checkpoints = last?.role === 'assistant' && !last.aborted && !last.contextExcluded && !last.excluded
      ? [{ message: last, triggerKind: 'recovered' }] : [];
    machine.syncSession(session, summarizeSession(session), { checkpoints, invalidateAfter: session.messages.length });
  }

  async listSessions() {
    const files = await this.store.list('sessions');
    return files.filter((file) => file.endsWith('.json')).map((file) => file.replace(/\.json$/, ''));
  }

  async readSessionForIndex(sessionId = 'main') {
    const id = validateSessionId(sessionId);
    const relativePath = sessionPath(id);
    let fileStat = null;
    try {
      fileStat = await stat(this.store.resolve(relativePath));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }

    if (fileStat) {
      const cached = this.summaryCache.get(id);
      if (cached && cached.mtimeMs === fileStat.mtimeMs && cached.size === fileStat.size) {
        return cached;
      }
    }

    const raw = await this.store.read(relativePath, createSession(id));
    const entry = {
      mtimeMs: fileStat?.mtimeMs ?? 0,
      size: fileStat?.size ?? 0,
      summary: summarizeSession(raw),
      usageSession: {
        id: raw.id || id,
        messages: Array.isArray(raw.messages) ? raw.messages : [],
        usageLedger: Array.isArray(raw.usageLedger) ? raw.usageLedger : []
      }
    };
    if (fileStat) {
      this.summaryCache.set(id, entry);
    }
    return entry;
  }

  async listSessionSummaries(sessionIdsOverride = null) {
    const sessionIds = Array.isArray(sessionIdsOverride) ? sessionIdsOverride : await this.listSessions();
    const entries = await Promise.all(sessionIds.map((sessionId) => this.readSessionForIndex(sessionId)));
    return entries
      .map((entry) => entry.summary)
      .sort((left, right) => String(right.updatedAt || '').localeCompare(String(left.updatedAt || '')));
  }

  async listSessionsForUsage() {
    const sessionIds = Array.from(new Set(['main', ...(await this.listSessions())]));
    const entries = await Promise.all(sessionIds.map((sessionId) => this.readSessionForIndex(sessionId)));
    return entries.map((entry) => entry.usageSession);
  }

  async createSessionWithConfig({ id, title, config, memory, storyProjectId = '', basePackId = '' }) {
    const sessionId = id ? validateSessionId(id) : crypto.randomUUID();
    const session = createSession(sessionId);
    session.title = title || session.title;
    session.config = materializeSessionOwnedConfig(config);
    session.storyProjectId = cleanSessionReference(storyProjectId);
    session.basePackId = cleanSessionReference(basePackId);
    if (memory && typeof memory === 'object' && !Array.isArray(memory)) {
      session.memory = structuredClone(memory);
    }
    await this.saveSession(session);
    return session;
  }

  async hydrateKnowledgeGraph(session) {
    if (!this.knowledgeGraphService) return session;
    try {
      return this.knowledgeGraphService.synchronizeSession(session);
    } catch (error) {
      return createDegradedKnowledgeGraphState(session, error);
    }
  }

  async deleteSession(sessionId) {
    const id = validateSessionId(sessionId);
    if (id === 'main') throw new Error('CANNOT_DELETE_MAIN_SESSION');
    return this.withWriteLock(id, async () => {
      const session = await this.store.read(sessionPath(id), null);
      if (!session) return null;
      await this.store.remove(sessionPath(id));
      this.summaryCache.delete(id);
      try {
        this.stateTimeMachine?.deleteSession(id);
      } catch {}
      return { id, storyProjectId: cleanSessionReference(session.storyProjectId) || '' };
    });
  }
}

function sessionPath(sessionId) {
  return `sessions/${validateSessionId(sessionId)}.json`;
}

function validateSessionId(sessionId) {
  const id = String(sessionId ?? '');
  if (!SESSION_ID_PATTERN.test(id)) throw new Error('Invalid session id');
  return id;
}

function createSession(id) {
  return {
    id,
    title: '新的江湖',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    messages: [],
    usageLedger: [],
    memory: createDefaultMemory(),
    authoring: createAuthoringLedger(),
    settings: {
      providerId: '',
      fastTaskProviderId: '',
      taskProviderOverrides: {},
      taskFallbackOverrides: {},
      recentPairs: 8,
      maxPromptTokens: 8000,
      maxInjectedCards: 5,
      narrativeMode: 'stable',
      roleplayMode: 'dm',
      responseLength: 'balanced',
      worldBookIncludeNames: true,
      worldBookCaseSensitive: false,
      worldBookMatchWholeWords: false,
      worldBookMinActivations: 0,
      worldBookMinActivationsDepthMax: 0,
      activeAgentProfileId: DEFAULT_AGENT_PROFILE_ID,
      theme: '',
      backgroundImage: '',
      visualContentPack: ''
    }
  };
}

function enrichSessionNarrativeState(session) {
  const next = structuredClone(session);
  next.usageLedger = Array.isArray(next.usageLedger) ? next.usageLedger : [];
  next.authoring = normalizeAuthoringLedger(next.authoring);
  next.settings = next.settings && typeof next.settings === 'object' ? next.settings : {};
  next.settings.activeAgentProfileId = normalizeAgentProfileId(next.settings.activeAgentProfileId);
  next.settings.roleplayMode = normalizeRoleplayMode(next.settings.roleplayMode);
  next.settings.responseLength = normalizeResponseLengthMode(next.settings.responseLength);
  // 群聊发言者策略（p2-03b）：非法值回落 talkativeness（与选择器内核默认一致）
  next.settings.groupSpeakerStrategy = normalizeActivationStrategy(next.settings.groupSpeakerStrategy);
  const memory = next.memory && typeof next.memory === 'object' ? next.memory : createDefaultMemory();
  const packId = String(
    memory.narrativeState?.lockedGenre
    || memory.ruleSystem?.contentPackId
    || memory.worldState?.flags?.genre
    || ''
  ).trim();
  const narrativeState = enrichNarrativeState(packId, memory.narrativeState);
  next.memory = narrativeState ? { ...memory, narrativeState } : memory;
  return next;
}

function summarizeSession(session) {
  const messages = Array.isArray(session.messages) ? session.messages : [];
  const lastMessage = messages.at(-1);
  const memory = session.memory && typeof session.memory === 'object' ? session.memory : {};
  const packId = String(
    session.basePackId
    || memory.resourcePackId
    || memory.ruleSystem?.contentPackId
    || memory.worldState?.flags?.genre
    || ''
  ).trim();
  return {
    id: session.id,
    title: session.title || session.id,
    storyProjectId: cleanSessionReference(session.storyProjectId),
    basePackId: cleanSessionReference(session.basePackId) || packId,
    packId,
    messageCount: messages.length,
    lastMessagePreview: String(lastMessage?.content || '').replace(/\s+/g, ' ').trim().slice(0, 120),
    createdAt: session.createdAt || '',
    updatedAt: session.updatedAt || session.createdAt || ''
  };
}

function cleanSessionReference(value) {
  const id = String(value || '').trim();
  return SESSION_ID_PATTERN.test(id) ? id : '';
}
