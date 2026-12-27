import crypto from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initialItemLedger } from '../simulation/groundedLedger.js';

const DEFAULT_MAX_CHECKPOINTS_PER_BRANCH = 160;
const BASELINE_MESSAGE_ID = '__baseline__';

const SNAPSHOT_MEMORY_KEYS = Object.freeze([
  'worldState',
  'lightFrontendState',
  'simulation',
  'memoryCards',
  'rollingSummary',
  'unsummarizedTurnCount',
  'episodicMemory',
  'sceneContinuity',
  'eventLedger',
  'worldStateBaseline',
  'simulationBaseline',
  'actionCheckpointMessageId',
  'lightFrontendBaseline',
  'lightFrontendReplayErrors',
  'lightFrontendLifecycleReports',
  'characterRegistry',
  'cardRuntime'
]);

export class SQLiteStateTimeMachine {
  constructor({
    filePath,
    now = () => new Date(),
    maxCheckpointsPerBranch = DEFAULT_MAX_CHECKPOINTS_PER_BRANCH
  } = {}) {
    if (!filePath) throw new TypeError('SQLiteStateTimeMachine filePath is required');
    this.filePath = path.resolve(filePath);
    this.now = now;
    this.maxCheckpointsPerBranch = Math.max(10, Number(maxCheckpointsPerBranch) || DEFAULT_MAX_CHECKPOINTS_PER_BRANCH);
    this.closed = true;
    this.database = null;
    this.open();
  }

  open() {
    if (!this.closed && this.database) return this;
    mkdirSync(path.dirname(this.filePath), { recursive: true });
    this.database = new DatabaseSync(this.filePath);
    this.database.exec(
      'PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;'
    );
    this.closed = false;
    this.ensureSchema();
    return this;
  }

  reopen() {
    if (!this.closed && this.database) return this;
    return this.open();
  }

  checkpointWal() {
    if (this.closed || !this.database) return false;
    try {
      const result = this.database.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
      return result.busy === 0 && result.log === result.checkpointed;
    } catch {
      return false;
    }
  }

  close() {
    if (this.closed || !this.database) return;
    this.checkpointWal();
    try {
      this.database.close();
    } finally {
      this.database = null;
      this.closed = true;
    }
  }

  getJournalMode() {
    if (this.closed || !this.database) return 'closed';
    const row = this.database.prepare('PRAGMA journal_mode').get();
    return String(row?.journal_mode || '').toLowerCase();
  }

  ensureSchema() {
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS session_snapshots (
        session_id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        story_project_id TEXT NOT NULL DEFAULT '',
        base_pack_id TEXT NOT NULL DEFAULT '',
        pack_id TEXT NOT NULL DEFAULT '',
        message_count INTEGER NOT NULL DEFAULT 0,
        active_branch_id TEXT NOT NULL DEFAULT 'root',
        storage_revision TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL,
        summary_json TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS turn_checkpoints (
        checkpoint_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        swipe_index INTEGER NOT NULL DEFAULT 0,
        floor_number INTEGER NOT NULL DEFAULT 0,
        role TEXT NOT NULL DEFAULT 'assistant',
        speaker TEXT NOT NULL DEFAULT '',
        message_preview TEXT NOT NULL DEFAULT '',
        location TEXT NOT NULL DEFAULT '',
        world_clock_label TEXT NOT NULL DEFAULT '',
        trigger_kind TEXT NOT NULL DEFAULT 'turn-commit',
        state_json TEXT NOT NULL,
        metrics_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(session_id, branch_id, message_id, swipe_index)
      );

      CREATE INDEX IF NOT EXISTS turn_checkpoints_session_branch_idx
        ON turn_checkpoints(session_id, branch_id, floor_number DESC, created_at DESC);
    `);
  }

  captureSnapshotPayload(session = {}) {
    const memory = isPlainObject(session.memory) ? session.memory : {};
    const snapshotMemory = {};
    for (const key of SNAPSHOT_MEMORY_KEYS) {
      if (memory[key] !== undefined) {
        snapshotMemory[key] = safeClone(memory[key]);
      }
    }
    // 跨会话变量属于全局存储，回溯及分叉都不能写回历史值。
    for (const state of [snapshotMemory.lightFrontendState, snapshotMemory.lightFrontendBaseline]) {
      if (isPlainObject(state?.values)) delete state.values.global;
    }
    const authoring = isPlainObject(session.authoring) ? safeClone(session.authoring) : {};
    return {
      schemaVersion: 2,
      memory: snapshotMemory,
      authoring
    };
  }

  extractCheckpointMetrics(session = {}, snapshot = null) {
    const payload = snapshot || this.captureSnapshotPayload(session);
    const memory = isPlainObject(payload.memory) ? payload.memory : {};
    const worldState = isPlainObject(memory.worldState) ? memory.worldState : {};
    const simulation = isPlainObject(memory.simulation) ? memory.simulation : {};
    const authoring = isPlainObject(payload.authoring) ? payload.authoring : {};
    const promises = Array.isArray(authoring.promises) ? authoring.promises : [];

    const mvuVars = flattenMvuVariables(memory.lightFrontendState);
    const mvuKeys = Object.keys(mvuVars);
    const mvuPreview = {};
    for (const key of mvuKeys.slice(0, 24)) {
      mvuPreview[key] = mvuVars[key];
    }

    const location = extractLocationLabel(worldState);
    const worldClockLabel = extractWorldClockLabel(simulation, worldState);
    const openPromiseCount = promises.filter((p) => p && (p.status === 'open' || p.status === 'advanced')).length;
    const fulfilledPromiseCount = promises.filter((p) => p && p.status === 'fulfilled').length;
    const itemCount = normalizeNamedEntries(checkpointItems(worldState), true).size;
    const characterCount = countNamedEntries(worldState.characters);
    const rollingSummaryLength = String(memory.rollingSummary || '').length;

    return {
      location,
      worldClockLabel,
      mvuVars: mvuPreview,
      mvuKeyCount: mvuKeys.length,
      openPromiseCount,
      fulfilledPromiseCount,
      itemCount,
      characterCount,
      rollingSummaryLength
    };
  }

  needsReconciliation(session) {
    if (this.closed || !this.database || !session?.id) return false;
    const row = this.database.prepare('SELECT storage_revision FROM session_snapshots WHERE session_id = ?').get(session.id);
    return !!row && row.storage_revision !== (session.storageRevision || '');
  }

  syncSession(session = {}, summary = {}, { checkpoints = [], invalidateAfter, removedBranch, fork } = {}) {
    if (this.closed || !this.database || !session?.id) return false;
    const sessionId = String(session.id);
    const branchId = resolveBranchId(session);
    const messages = Array.isArray(session.messages) ? session.messages : [];
    const updatedAt = String(session.updatedAt || this.now().toISOString());

    const compactSummary = isPlainObject(summary) ? summary : {};
    const payload = {
      id: sessionId,
      title: String(session.title || sessionId),
      storyProjectId: String(session.storyProjectId || compactSummary.storyProjectId || ''),
      basePackId: String(session.basePackId || compactSummary.basePackId || ''),
      packId: String(compactSummary.packId || session.basePackId || ''),
      activeBranchId: branchId,
      messageCount: messages.length,
      updatedAt,
      metrics: this.extractCheckpointMetrics(session)
    };

    this.database.exec('BEGIN IMMEDIATE');
    try {
      this.database.prepare(`
        INSERT INTO session_snapshots (
          session_id, title, story_project_id, base_pack_id, pack_id,
          message_count, active_branch_id, storage_revision, updated_at,
          summary_json, payload_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET
          title = excluded.title,
          story_project_id = excluded.story_project_id,
          base_pack_id = excluded.base_pack_id,
          pack_id = excluded.pack_id,
          message_count = excluded.message_count,
          active_branch_id = excluded.active_branch_id,
          storage_revision = excluded.storage_revision,
          updated_at = excluded.updated_at,
          summary_json = excluded.summary_json,
          payload_json = excluded.payload_json
      `).run(
        sessionId,
        payload.title,
        payload.storyProjectId,
        payload.basePackId,
        payload.packId,
        messages.length,
        branchId,
        String(session.storageRevision || ''),
        updatedAt,
        JSON.stringify(compactSummary),
        JSON.stringify(payload)
      );

      if (fork) this._cloneCheckpoints({ ...fork, sessionId });
      if (removedBranch) {
        this.database.prepare('DELETE FROM turn_checkpoints WHERE session_id = ? AND branch_id = ?')
          .run(sessionId, removedBranch);
      }
      // 只清理当前分支的失效后缀。同一幕其他版本仍可独立恢复。
      if (Number.isInteger(invalidateAfter)) {
        this.database.prepare('DELETE FROM turn_checkpoints WHERE session_id = ? AND branch_id = ? AND floor_number > ?')
          .run(sessionId, branchId, Math.max(0, invalidateAfter));
      }
      for (const entry of checkpoints) {
        this._writeCheckpoint({ ...entry, session: entry.session || session, branchId });
      }

      // 会话初始化或仅含开场白时，自动建立基线锚点（若尚未存在）
      if (messages.length <= 1) {
        const hasBaseline = this.database.prepare(
          'SELECT 1 FROM turn_checkpoints WHERE session_id = ? AND branch_id = ? AND message_id = ? LIMIT 1'
        ).get(sessionId, branchId, BASELINE_MESSAGE_ID);
        if (!hasBaseline || (!messages.length && !fork && invalidateAfter === undefined)) {
          this._upsertCheckpointRow({
            session,
            branchId,
            messageId: BASELINE_MESSAGE_ID,
            swipeIndex: 0,
            floorNumber: 0,
            role: 'system',
            speaker: '',
            messagePreview: '开局初始基线状态',
            triggerKind: 'session-init'
          });
        }
        if (messages.length === 1 && messages[0]?.id && messages[0]?.role === 'assistant') {
          const opening = messages[0];
          const openingSwipe = normalizeSwipeIndex(opening.activeSwipeIndex);
          const hasOpening = this.database.prepare(
            'SELECT 1 FROM turn_checkpoints WHERE session_id = ? AND branch_id = ? AND message_id = ? AND swipe_index = ? LIMIT 1'
          ).get(sessionId, branchId, String(opening.id), openingSwipe);
          if (!hasOpening) {
            this._upsertCheckpointRow({
              session,
              branchId,
              messageId: String(opening.id),
              swipeIndex: openingSwipe,
              floorNumber: 1,
              role: 'assistant',
              speaker: String(opening.speaker || ''),
              messagePreview: compactPreview(opening.content),
              triggerKind: 'opening'
            });
          }
        }
      }

      this.database.exec('COMMIT');
      return true;
    } catch (error) {
      try { this.database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  recordCheckpoint(options = {}) {
    if (this.closed || !this.database || !options.session?.id) return null;
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const checkpoint = this._writeCheckpoint(options);
      this.database.exec('COMMIT');
      return checkpoint;
    } catch (error) {
      try { this.database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  _writeCheckpoint({
    session,
    message = null,
    messageId = '',
    swipeIndex = null,
    triggerKind = 'turn-commit',
    branchId = ''
  } = {}) {
    if (this.closed || !this.database || !session?.id) return null;
    const resolvedBranchId = String(branchId || resolveBranchId(session));
    const messages = Array.isArray(session.messages) ? session.messages : [];

    let targetMessage = message && typeof message === 'object' ? message : null;
    const requestedId = String(messageId || targetMessage?.id || '').trim();
    if (!targetMessage && requestedId && requestedId !== BASELINE_MESSAGE_ID) {
      targetMessage = messages.find((item) => String(item?.id || '') === requestedId) || null;
    }

    const resolvedMessageId = requestedId || BASELINE_MESSAGE_ID;
    const indexInMessages = resolvedMessageId === BASELINE_MESSAGE_ID
      ? -1
      : messages.findIndex((item) => String(item?.id || '') === resolvedMessageId);
    if (indexInMessages < 0 && resolvedMessageId !== BASELINE_MESSAGE_ID) throw new Error('CHECKPOINT_MESSAGE_NOT_IN_BRANCH');
    const floorNumber = indexInMessages + 1;
    const resolvedSwipeIndex = Number.isInteger(swipeIndex)
      ? Math.max(0, swipeIndex)
      : normalizeSwipeIndex(targetMessage?.activeSwipeIndex);
    const role = resolvedMessageId === BASELINE_MESSAGE_ID
      ? 'system'
      : String(targetMessage?.role || 'assistant');
    const speaker = resolvedMessageId === BASELINE_MESSAGE_ID
      ? ''
      : String(targetMessage?.speaker || '');
    const messagePreview = resolvedMessageId === BASELINE_MESSAGE_ID
      ? '开局初始基线状态'
      : compactPreview(targetMessage?.content || '');

    const checkpoint = this._upsertCheckpointRow({
      session,
      branchId: resolvedBranchId,
      messageId: resolvedMessageId,
      swipeIndex: resolvedSwipeIndex,
      floorNumber,
      role,
      speaker,
      messagePreview,
      triggerKind: String(triggerKind || 'turn-commit')
    });
    this._pruneBranchCheckpoints(String(session.id), resolvedBranchId);
    return checkpoint;
  }

  _upsertCheckpointRow({
    session,
    branchId,
    messageId,
    swipeIndex,
    floorNumber,
    role,
    speaker,
    messagePreview,
    triggerKind
  }) {
    const sessionId = String(session.id);
    const snapshot = this.captureSnapshotPayload(session);
    snapshot.historyDigest = historyDigest(session.messages || [], floorNumber, swipeIndex);
    const metrics = this.extractCheckpointMetrics(session, snapshot);
    const nowIso = this.now().toISOString();

    const existing = this.database.prepare(
      'SELECT checkpoint_id FROM turn_checkpoints WHERE session_id = ? AND branch_id = ? AND message_id = ? AND swipe_index = ?'
    ).get(sessionId, branchId, messageId, swipeIndex);
    const checkpointId = existing?.checkpoint_id || `cp_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;

    this.database.prepare(`
      INSERT INTO turn_checkpoints (
        checkpoint_id, session_id, branch_id, message_id, swipe_index,
        floor_number, role, speaker, message_preview, location,
        world_clock_label, trigger_kind, state_json, metrics_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id, branch_id, message_id, swipe_index) DO UPDATE SET
        floor_number = excluded.floor_number,
        role = excluded.role,
        speaker = excluded.speaker,
        message_preview = excluded.message_preview,
        location = excluded.location,
        world_clock_label = excluded.world_clock_label,
        trigger_kind = excluded.trigger_kind,
        state_json = excluded.state_json,
        metrics_json = excluded.metrics_json,
        created_at = excluded.created_at
    `).run(
      checkpointId,
      sessionId,
      branchId,
      messageId,
      swipeIndex,
      floorNumber,
      role,
      speaker,
      messagePreview,
      metrics.location,
      metrics.worldClockLabel,
      triggerKind,
      JSON.stringify(snapshot),
      JSON.stringify(metrics),
      nowIso
    );

    return {
      checkpointId,
      sessionId,
      branchId,
      messageId,
      swipeIndex,
      floorNumber,
      role,
      speaker,
      messagePreview,
      location: metrics.location,
      worldClockLabel: metrics.worldClockLabel,
      triggerKind,
      metrics,
      state: snapshot,
      createdAt: nowIso
    };
  }

  _pruneBranchCheckpoints(sessionId, branchId) {
    const rows = this.database.prepare(`
      SELECT checkpoint_id
      FROM turn_checkpoints
      WHERE session_id = ? AND branch_id = ? AND message_id != ?
      ORDER BY floor_number DESC, created_at DESC
    `).all(sessionId, branchId, BASELINE_MESSAGE_ID);
    if (rows.length <= this.maxCheckpointsPerBranch) return 0;
    const toDelete = rows.slice(this.maxCheckpointsPerBranch);
    const stmt = this.database.prepare('DELETE FROM turn_checkpoints WHERE checkpoint_id = ?');
    for (const row of toDelete) {
      stmt.run(row.checkpoint_id);
    }
    return toDelete.length;
  }

  findCheckpoint({ sessionId, branchId = 'root', messageId, swipeIndex = 0 } = {}) {
    if (this.closed || !this.database || !sessionId || !messageId) return null;
    const row = this.database.prepare(`
      SELECT *
      FROM turn_checkpoints
      WHERE session_id = ? AND branch_id = ? AND message_id = ? AND swipe_index = ?
      LIMIT 1
    `).get(String(sessionId), String(branchId || 'root'), String(messageId), normalizeSwipeIndex(swipeIndex));
    return row ? deserializeCheckpointRow(row, { includeState: true }) : null;
  }

  findNearestAncestorCheckpoint({ sessionId, branchId = 'root', survivingMessages = [] } = {}) {
    if (this.closed || !this.database || !sessionId) return null;
    const sid = String(sessionId);
    const bid = String(branchId || 'root');
    const messages = Array.isArray(survivingMessages) ? survivingMessages : [];

    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const msg = messages[index];
      const msgId = String(msg?.id || '').trim();
      if (!msgId) continue;
      const swipeIdx = normalizeSwipeIndex(msg?.activeSwipeIndex);
      const exact = this.findCheckpoint({ sessionId: sid, branchId: bid, messageId: msgId, swipeIndex: swipeIdx });
      if (exact && matchesCheckpoint(messages, exact)) {
        return { checkpoint: exact, matchedIndex: index, matchKind: 'exact-swipe' };
      }
    }

    const branchBaseline = this.findCheckpoint({
      sessionId: sid,
      branchId: bid,
      messageId: BASELINE_MESSAGE_ID,
      swipeIndex: 0
    });
    if (branchBaseline && matchesCheckpoint(messages, branchBaseline)) return { checkpoint: branchBaseline, matchedIndex: -1, matchKind: 'baseline' };

    if (bid !== 'root') {
      const rootBaseline = this.findCheckpoint({
        sessionId: sid,
        branchId: 'root',
        messageId: BASELINE_MESSAGE_ID,
        swipeIndex: 0
      });
      if (rootBaseline && matchesCheckpoint(messages, rootBaseline)) return { checkpoint: rootBaseline, matchedIndex: -1, matchKind: 'root-baseline' };
    }

    return null;
  }

  cloneCheckpointsToBranch(options = {}) {
    if (this.closed || !this.database) return 0;
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const count = this._cloneCheckpoints(options);
      this.database.exec('COMMIT');
      return count;
    } catch (error) {
      try { this.database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  _cloneCheckpoints({ sessionId, fromBranchId = 'root', toBranchId, upToMessages = [] } = {}) {
    if (this.closed || !this.database || !sessionId || !toBranchId || fromBranchId === toBranchId) return 0;
    const sid = String(sessionId);
    const sourceBranch = String(fromBranchId || 'root');
    const targetBranch = String(toBranchId);
    const allowedIds = new Set([BASELINE_MESSAGE_ID]);
    for (const msg of Array.isArray(upToMessages) ? upToMessages : []) {
      const id = String(msg?.id || '').trim();
      if (id) allowedIds.add(id);
    }

    const rows = this.database.prepare(`
      SELECT *
      FROM turn_checkpoints
      WHERE session_id = ? AND branch_id = ?
      ORDER BY floor_number ASC, swipe_index ASC
    `).all(sid, sourceBranch);

    const eligible = rows.filter((row) => allowedIds.has(String(row.message_id || '')));
    if (!eligible.length) return 0;

    const insertStmt = this.database.prepare(`
      INSERT INTO turn_checkpoints (
        checkpoint_id, session_id, branch_id, message_id, swipe_index,
        floor_number, role, speaker, message_preview, location,
        world_clock_label, trigger_kind, state_json, metrics_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id, branch_id, message_id, swipe_index) DO UPDATE SET
        state_json = excluded.state_json,
        metrics_json = excluded.metrics_json,
        location = excluded.location,
        world_clock_label = excluded.world_clock_label,
        message_preview = excluded.message_preview,
        floor_number = excluded.floor_number
    `);

    for (const row of eligible) {
      insertStmt.run(
        'cp_' + crypto.randomUUID().replace(/-/g, '').slice(0, 14),
        sid, targetBranch, row.message_id, row.swipe_index, row.floor_number,
        row.role, row.speaker, row.message_preview, row.location, row.world_clock_label,
        row.trigger_kind, row.state_json, row.metrics_json, row.created_at
      );
    }
    return eligible.length;
  }

  applyCheckpointToSession(session, checkpoint) {
    if (!session || !checkpoint) return session;
    const state = isPlainObject(checkpoint.state)
      ? checkpoint.state
      : safeParseJson(checkpoint.state_json, null);
    if (!state || typeof state !== 'object') return session;

    const savedMemory = isPlainObject(state.memory) ? state.memory : {};
    const nextMemory = isPlainObject(session.memory) ? { ...session.memory } : {};
    for (const key of SNAPSHOT_MEMORY_KEYS) {
      if (Object.prototype.hasOwnProperty.call(savedMemory, key)) {
        nextMemory[key] = safeClone(savedMemory[key]);
      } else {
        delete nextMemory[key];
      }
    }
    // 老快照没有事件账本。按保留的消息及回复版本重建，避免混入未来的交接。
    if (!Array.isArray(savedMemory.eventLedger)) {
      nextMemory.eventLedger = (session.memory?.eventLedger || []).filter(event => event?.kind !== 'turn');
      for (const key of ['worldStateBaseline', 'simulationBaseline', 'lightFrontendBaseline', 'actionCheckpointMessageId']) {
        if (session.memory?.[key] !== undefined) nextMemory[key] = safeClone(session.memory[key]);
      }
    }
    for (const key of ['lightFrontendState', 'lightFrontendBaseline']) {
      const values = nextMemory[key]?.values;
      if (isPlainObject(values) && (isPlainObject(values.chat) || isPlainObject(values.global))) {
        values.global = safeClone(session.memory?.lightFrontendState?.values?.global || {});
      }
    }
    session.memory = nextMemory;

    if (isPlainObject(state.authoring)) {
      session.authoring = safeClone(state.authoring);
    }
    return session;
  }

  listCheckpoints(sessionId, { branchId = '' } = {}) {
    if (this.closed || !this.database || !sessionId) return [];
    const sid = String(sessionId);
    const rows = branchId
      ? this.database.prepare(`
        SELECT checkpoint_id, session_id, branch_id, message_id, swipe_index,
               floor_number, role, speaker, message_preview, location,
               world_clock_label, trigger_kind, metrics_json, created_at
        FROM turn_checkpoints
        WHERE session_id = ? AND branch_id = ?
        ORDER BY floor_number DESC, swipe_index DESC, created_at DESC
      `).all(sid, String(branchId))
      : this.database.prepare(`
        SELECT checkpoint_id, session_id, branch_id, message_id, swipe_index,
               floor_number, role, speaker, message_preview, location,
               world_clock_label, trigger_kind, metrics_json, created_at
        FROM turn_checkpoints
        WHERE session_id = ?
        ORDER BY floor_number DESC, swipe_index DESC, created_at DESC
      `).all(sid);
    return rows.map((row) => deserializeCheckpointRow(row, { includeState: false }));
  }

  getCheckpoint(sessionId, checkpointId) {
    if (this.closed || !this.database || !sessionId || !checkpointId) return null;
    const row = this.database.prepare(`
      SELECT *
      FROM turn_checkpoints
      WHERE session_id = ? AND checkpoint_id = ?
      LIMIT 1
    `).get(String(sessionId), String(checkpointId));
    return row ? deserializeCheckpointRow(row, { includeState: true }) : null;
  }

  diffSessionAgainstCheckpoint(session = {}, checkpoint) {
    const currentSnapshot = this.captureSnapshotPayload(session);
    const targetSnapshot = isPlainObject(checkpoint?.state)
      ? checkpoint.state
      : safeParseJson(checkpoint?.state_json, { memory: {}, authoring: {} });
    const messages = Array.isArray(session.messages) ? session.messages : [];
    const targetMsgId = String(checkpoint?.messageId || '');

    let targetIndex = -1;
    if (targetMsgId === BASELINE_MESSAGE_ID) {
      targetIndex = -1;
    } else if (targetMsgId) {
      targetIndex = messages.findIndex((msg) => String(msg?.id || '') === targetMsgId);
    }
    const droppedFloors = targetMsgId === BASELINE_MESSAGE_ID
      ? messages.length
      : (targetIndex >= 0 ? Math.max(0, messages.length - (targetIndex + 1)) : 0);

    const currentMetrics = this.extractCheckpointMetrics(session, currentSnapshot);
    const targetMetrics = this.extractCheckpointMetrics(session, targetSnapshot);

    const locationDiff = {
      current: currentMetrics.location || '未记录',
      target: targetMetrics.location || '未记录',
      changed: (currentMetrics.location || '') !== (targetMetrics.location || '')
    };

    const clockDiff = {
      current: currentMetrics.worldClockLabel || '未记录',
      target: targetMetrics.worldClockLabel || '未记录',
      changed: (currentMetrics.worldClockLabel || '') !== (targetMetrics.worldClockLabel || '')
    };

    const currentMvu = flattenMvuVariables(currentSnapshot.memory?.lightFrontendState);
    const targetMvu = flattenMvuVariables(targetSnapshot.memory?.lightFrontendState);
    const mvuKeys = [...new Set([...Object.keys(currentMvu), ...Object.keys(targetMvu)])];
    const mvuDiffs = [];
    for (const key of mvuKeys) {
      const hasCurr = Object.prototype.hasOwnProperty.call(currentMvu, key);
      const hasTarget = Object.prototype.hasOwnProperty.call(targetMvu, key);
      const currVal = hasCurr ? formatScalar(currentMvu[key]) : '';
      const targetVal = hasTarget ? formatScalar(targetMvu[key]) : '';
      if (hasCurr && !hasTarget) {
        mvuDiffs.push({ key, currentValue: currVal, targetValue: '（回拨移除）', kind: 'removed' });
      } else if (!hasCurr && hasTarget) {
        mvuDiffs.push({ key, currentValue: '（当前无）', targetValue: targetVal, kind: 'added' });
      } else if (currVal !== targetVal) {
        mvuDiffs.push({ key, currentValue: currVal, targetValue: targetVal, kind: 'changed' });
      }
    }

    const currentPromises = Array.isArray(currentSnapshot.authoring?.promises) ? currentSnapshot.authoring.promises : [];
    const targetPromises = Array.isArray(targetSnapshot.authoring?.promises) ? targetSnapshot.authoring.promises : [];
    const currPromiseMap = new Map(currentPromises.map((p) => [String(p.id || p.title || ''), p]));
    const targetPromiseMap = new Map(targetPromises.map((p) => [String(p.id || p.title || ''), p]));
    const promiseDiffs = [];
    for (const [key, curr] of currPromiseMap.entries()) {
      if (!key) continue;
      const target = targetPromiseMap.get(key);
      if (!target) {
        promiseDiffs.push({
          id: key,
          title: String(curr.title || key),
          currentStatus: String(curr.status || 'open'),
          targetStatus: 'removed'
        });
      } else if (String(curr.status || 'open') !== String(target.status || 'open')) {
        promiseDiffs.push({
          id: key,
          title: String(curr.title || target.title || key),
          currentStatus: String(curr.status || 'open'),
          targetStatus: String(target.status || 'open')
        });
      }
    }
    for (const [key, target] of targetPromiseMap.entries()) {
      if (!key || currPromiseMap.has(key)) continue;
      promiseDiffs.push({
        id: key,
        title: String(target.title || key),
        currentStatus: 'missing',
        targetStatus: String(target.status || 'open')
      });
    }

    const itemDiffs = computeNamedStateDiffs(
      checkpointItems(currentSnapshot.memory?.worldState),
      checkpointItems(targetSnapshot.memory?.worldState),
      (item) => [
        item.holder ? '持有 ' + item.holder : '无人持有',
        item.owner && '所有 ' + item.owner,
        item.custodian && '保管 ' + item.custodian,
        item.location, item.container,
        item.quantity != null && '×' + item.quantity
      ].filter(Boolean).join('|'),
      true
    ).map((entry) => ({
      name: entry.name,
      currentHolder: entry.currentSummary || '未持有',
      targetHolder: entry.targetSummary || '未持有',
      kind: entry.kind
    }));

    const characterDiffs = computeNamedStateDiffs(
      currentSnapshot.memory?.worldState?.characters,
      targetSnapshot.memory?.worldState?.characters,
      (char) => `${char?.location || ''}|${char?.status || char?.mood || ''}`
    ).map((entry) => ({
      name: entry.name,
      currentStatus: entry.currentSummary || '正常',
      targetStatus: entry.targetSummary || '正常',
      kind: entry.kind
    }));

    const totalChanges = mvuDiffs.length
      + promiseDiffs.length
      + itemDiffs.length
      + characterDiffs.length
      + (locationDiff.changed ? 1 : 0)
      + (clockDiff.changed ? 1 : 0);

    return {
      targetMessageInBranch: checkpoint?.branchId === resolveBranchId(session) && matchesCheckpoint(messages, checkpoint),
      storageRevision: session.storageRevision || '',
      branchId: resolveBranchId(session),
      targetFloor: targetMsgId === BASELINE_MESSAGE_ID ? 0 : (targetIndex >= 0 ? targetIndex + 1 : checkpoint?.floorNumber || 0),
      currentFloor: messages.length,
      droppedFloors,
      locationDiff,
      clockDiff,
      mvuDiffs,
      promiseDiffs,
      itemDiffs,
      characterDiffs,
      totalChanges
    };
  }

  deleteSession(sessionId) {
    if (this.closed || !this.database || !sessionId) return 0;
    const sid = String(sessionId);
    this.database.exec('BEGIN IMMEDIATE');
    try {
      this.database.prepare('DELETE FROM session_snapshots WHERE session_id = ?').run(sid);
      const info = this.database.prepare('DELETE FROM turn_checkpoints WHERE session_id = ?').run(sid);
      this.database.exec('COMMIT');
      return Number(info?.changes || 0);
    } catch (error) {
      try { this.database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }
}

export { BASELINE_MESSAGE_ID, SNAPSHOT_MEMORY_KEYS };

function deserializeCheckpointRow(row, { includeState = false } = {}) {
  const item = {
    checkpointId: String(row.checkpoint_id || ''),
    sessionId: String(row.session_id || ''),
    branchId: String(row.branch_id || 'root'),
    messageId: String(row.message_id || ''),
    swipeIndex: Number(row.swipe_index || 0),
    floorNumber: Number(row.floor_number || 0),
    role: String(row.role || 'assistant'),
    speaker: String(row.speaker || ''),
    messagePreview: String(row.message_preview || ''),
    location: String(row.location || ''),
    worldClockLabel: String(row.world_clock_label || ''),
    triggerKind: String(row.trigger_kind || 'turn-commit'),
    metrics: safeParseJson(row.metrics_json, {}),
    createdAt: String(row.created_at || '')
  };
  if (includeState) {
    item.state = safeParseJson(row.state_json, null);
  }
  return item;
}

function resolveBranchId(session = {}) {
  const id = String(session?.timeline?.activeBranchId || 'root').trim();
  return id || 'root';
}

function normalizeSwipeIndex(value) {
  const num = Number(value);
  return Number.isInteger(num) && num >= 0 ? num : 0;
}

function compactPreview(text = '') {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 96);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function safeClone(value) {
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value));
  }
}

function safeParseJson(raw, fallback) {
  try {
    return JSON.parse(String(raw || ''));
  } catch {
    return fallback;
  }
}

function extractLocationLabel(worldState = {}) {
  const loc = worldState.currentLocation ?? worldState.location;
  if (typeof loc === 'string') return loc.trim();
  if (isPlainObject(loc)) return String(loc.current || loc.name || loc.label || '').trim();
  return '';
}

function extractWorldClockLabel(simulation = {}, worldState = {}) {
  const clock = simulation.clock;
  if (isPlainObject(clock)) {
    const label = String(clock.label || clock.formatted || clock.display || '').trim();
    if (label) return label;
    if (clock.day !== undefined || clock.hour !== undefined) {
      const parts = [];
      if (clock.day !== undefined) parts.push(`第${clock.day}日`);
      if (clock.hour !== undefined) {
        const minute = String(clock.minute ?? 0).padStart(2, '0');
        parts.push(`${String(clock.hour).padStart(2, '0')}:${minute}`);
      }
      return parts.join(' ');
    }
    if (clock.totalMinutes !== undefined) return `${clock.totalMinutes} 分钟`;
  }
  const timeField = worldState.time || worldState.currentTime;
  if (typeof timeField === 'string') return timeField.trim();
  return '';
}

function flattenMvuVariables(lightFrontendState) {
  const out = {};
  if (!isPlainObject(lightFrontendState)) return out;
  const source = isPlainObject(lightFrontendState.values)
    ? lightFrontendState.values
    : (isPlainObject(lightFrontendState.variables)
      ? lightFrontendState.variables
      : (isPlainObject(lightFrontendState.stat_data) ? lightFrontendState.stat_data : lightFrontendState.state));
  if (!isPlainObject(source)) return out;

  const visit = (node, prefix, depth) => {
    if (depth > 3 || !isPlainObject(node)) return;
    for (const [key, val] of Object.entries(node)) {
      if (key.startsWith('$') || key === '__meta' || (!prefix && key === 'global')) continue;
      const pathKey = prefix ? `${prefix}.${key}` : key;
      if (val === null || val === undefined || typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
        out[pathKey] = val;
      } else if (Array.isArray(val) && val.length <= 2) {
        out[pathKey] = val[0];
      } else if (isPlainObject(val)) {
        visit(val, pathKey, depth + 1);
      }
    }
  };
  visit(source, '', 0);
  return out;
}

function formatScalar(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? '是' : '否';
  return String(value);
}

function checkpointItems(worldState = {}) {
  return Array.isArray(worldState.itemLedger) || !worldState.items
    ? initialItemLedger({ worldState }) : worldState.items;
}

// 快照与选中的历史前缀绑定。书签、显示用标签、额外的候选回复不参与判断。
function historyDigest(messages, floor, swipe) {
  const hash = crypto.createHash('sha256');
  for (let i = 0; i < floor; i++) {
    const m = messages[i];
    if (!m) return '';
    const version = i === floor - 1 ? swipe : normalizeSwipeIndex(m.activeSwipeIndex);
    const content = version === normalizeSwipeIndex(m.activeSwipeIndex) ? m.content : m.swipes?.[version];
    hash.update(JSON.stringify([m.id, m.role, version, content, Boolean(m.excluded), Boolean(m.contextExcluded)]));
  }
  return hash.digest('hex');
}

export function matchesCheckpoint(messages, checkpoint) {
  if (!isPlainObject(checkpoint?.state?.memory)) return false;
  if (checkpoint.messageId === BASELINE_MESSAGE_ID) return checkpoint.floorNumber === 0;
  const { floorNumber, messageId, swipeIndex, state } = checkpoint;
  const target = messages[floorNumber - 1];
  if (!target || target.id !== messageId || target.aborted) return false;
  const candidate = target.swipes?.[swipeIndex] ?? (swipeIndex === 0 ? target.content : undefined);
  if (typeof candidate !== 'string' || (swipeIndex === normalizeSwipeIndex(target.activeSwipeIndex) && candidate !== target.content)) return false;
  if (!state.historyDigest) return state.schemaVersion !== 2 && compactPreview(candidate) === checkpoint.messagePreview;
  return state.historyDigest === historyDigest(messages, floorNumber, swipeIndex);
}

function normalizeNamedEntries(collection, byId = false) {
  const map = new Map();
  if (Array.isArray(collection)) {
    for (const entry of collection) {
      if (typeof entry === 'string' && entry.trim()) {
        map.set(entry.trim(), { name: entry.trim() });
      } else if (isPlainObject(entry)) {
        const name = String(entry.name || entry.label || entry.id || '').trim();
        if (name) map.set(byId && entry.id ? String(entry.id) : name, entry);
      }
    }
  } else if (isPlainObject(collection)) {
    for (const [key, entry] of Object.entries(collection)) {
      const name = String((isPlainObject(entry) ? (entry.name || key) : key) || '').trim();
      if (!name) continue;
      map.set(name, isPlainObject(entry) ? entry : { name, status: formatScalar(entry) });
    }
  }
  return map;
}

function countNamedEntries(collection) {
  return normalizeNamedEntries(collection).size;
}

function computeNamedStateDiffs(currCollection, targetCollection, summarize, byId = false) {
  const currMap = normalizeNamedEntries(currCollection, byId);
  const targetMap = normalizeNamedEntries(targetCollection, byId);
  const diffs = [];
  for (const [key, curr] of currMap.entries()) {
    const name = curr.name || key;
    const target = targetMap.get(key);
    const currSummary = cleanSummaryPipe(summarize(curr));
    if (!target) {
      diffs.push({ name, currentSummary: currSummary || '存在', targetSummary: '（回拨移除）', kind: 'removed' });
    } else {
      const targetSummary = cleanSummaryPipe(summarize(target));
      if (currSummary !== targetSummary) {
        diffs.push({ name, currentSummary: currSummary, targetSummary, kind: 'changed' });
      }
    }
  }
  for (const [key, target] of targetMap.entries()) {
    if (currMap.has(key)) continue;
    const name = target.name || key;
    const targetSummary = cleanSummaryPipe(summarize(target));
    diffs.push({ name, currentSummary: '（当前无）', targetSummary: targetSummary || '存在', kind: 'added' });
  }
  return diffs;
}

function cleanSummaryPipe(raw = '') {
  return String(raw || '').split('|').map((s) => s.trim()).filter(Boolean).join(' · ');
}
