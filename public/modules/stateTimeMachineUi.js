const TRIGGER_LABELS = Object.freeze({
  'session-init': '开局基线',
  opening: '初幕开篇',
  'turn-commit': '回合落盘',
  'memory-enriched': '记忆提炼',
  'regenerate-swipe': '重掷新幕',
  'edit-assistant': '修订回复',
  'partial-rewrite': '局部改写'
});

const PROMISE_STATUS_LABELS = Object.freeze({
  open: '待回收',
  advanced: '推进中',
  fulfilled: '已兑现',
  abandoned: '已放弃',
  removed: '回拨移除',
  missing: '当前缺失'
});

function formatClockTime(iso = '') {
  const raw = String(iso || '');
  if (!raw) return '';
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return '';
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function el(documentObject, tag, className = '', text = '') {
  const node = documentObject.createElement(tag);
  if (className) node.className = className;
  if (text !== '') node.textContent = text;
  return node;
}

export function createStateTimeMachineController({
  state = {},
  els = {},
  apiRequest = async () => ({}),
  getCurrentSessionId = () => 'main',
  replaceSession = () => state.session,
  renderMessages = () => {},
  refreshInspector = () => {},
  setStatus = () => {},
  humanizeApiError = (error) => error?.message || String(error),
  documentObject = globalThis.document
} = {}) {
  let backdropEl = null;
  let isOpen = false;
  let loading = false;
  let loadingDiff = false;
  let pendingRestore = false;
  let confirmRewindId = '';
  let checkpoints = [];
  let activeBranchId = 'root';
  let journalMode = 'wal';
  let selectedId = '';
  let currentDiff = null;
  let errorMessage = '';
  let keydownBound = false;

  function ensureBackdrop() {
    if (backdropEl) return backdropEl;
    if (typeof documentObject?.createElement !== 'function') return null;
    backdropEl = el(documentObject, 'div', 'time-machine-modal-backdrop');
    backdropEl.setAttribute('data-time-machine-modal', '');
    backdropEl.setAttribute('role', 'dialog');
    backdropEl.setAttribute('aria-modal', 'true');
    backdropEl.setAttribute('aria-label', '回合级状态时光机');
    backdropEl.hidden = true;
    backdropEl.addEventListener('click', (event) => {
      if (event.target === backdropEl) close();
    });
    documentObject.body?.append?.(backdropEl);
    if (!keydownBound) {
      keydownBound = true;
      documentObject.addEventListener?.('keydown', (event) => {
        if (event.key === 'Escape' && isOpen) close();
      });
    }
    return backdropEl;
  }

  function close() {
    isOpen = false;
    confirmRewindId = '';
    if (backdropEl) backdropEl.hidden = true;
  }

  async function selectCheckpoint(checkpointId) {
    if (!checkpointId) return;
    selectedId = checkpointId;
    confirmRewindId = '';
    currentDiff = null;
    loadingDiff = true;
    errorMessage = '';
    render();
    try {
      const sessionId = String(getCurrentSessionId() || 'main');
      const payload = await apiRequest(
        `/api/sessions/${encodeURIComponent(sessionId)}/checkpoints/${encodeURIComponent(checkpointId)}/diff`
      );
      if (selectedId === checkpointId) {
        currentDiff = payload?.diff || null;
      }
    } catch (error) {
      if (selectedId === checkpointId) {
        errorMessage = `读取状态差异失败：${humanizeApiError(error)}`;
      }
    } finally {
      if (selectedId === checkpointId) {
        loadingDiff = false;
        render();
      }
    }
  }

  async function restoreSelected(mode = 'fork') {
    if (!selectedId || pendingRestore || loadingDiff || !currentDiff || currentDiff.targetMessageInBranch === false) return;
    const selected = checkpoints.find((item) => item.checkpointId === selectedId);
    if (!selected) return;

    if (mode === 'rewind' && (currentDiff?.droppedFloors || 0) > 0 && confirmRewindId !== selectedId) {
      confirmRewindId = selectedId;
      render();
      return;
    }

    pendingRestore = true;
    errorMessage = '';
    render();
    try {
      const sessionId = String(getCurrentSessionId() || 'main');
      const payload = await apiRequest(
        `/api/sessions/${encodeURIComponent(sessionId)}/checkpoints/${encodeURIComponent(selectedId)}/restore`,
        {
          method: 'POST',
          body: {
            mode,
            expectedBranchId: currentDiff?.branchId ?? activeBranchId,
            expectedRevision: currentDiff?.storageRevision,
            label: mode === 'fork'
              ? `时光分叉 · ${selected.floorNumber === 0 ? '初始基线' : `第 ${selected.floorNumber} 幕`}`
              : ''
          }
        }
      );
      if (String(getCurrentSessionId() || 'main') !== sessionId) return;
      if (payload?.session) {
        replaceSession(payload.session, { fallback: state.session, expectedSessionId: sessionId });
        renderMessages();
        refreshInspector?.();
      }
      const floorText = selected.floorNumber === 0 ? '初始基线' : `第 ${selected.floorNumber} 幕`;
      setStatus(
        els.sessionStatus,
        mode === 'fork'
          ? `已从「${floorText}」分叉出平行时间线，并完整还原该幕状态`
          : `已将正文与全部状态（MVU / 伏笔 / 时空 / 物品）回溯至「${floorText}」`,
        'ok'
      );
      close();
    } catch (error) {
      errorMessage = `${mode === 'fork' ? '分叉失败' : '回溯失败'}：${humanizeApiError(error)}`;
      pendingRestore = false;
      confirmRewindId = '';
      render();
    } finally {
      pendingRestore = false;
    }
  }

  async function open({ focusMessageId = '' } = {}) {
    const host = ensureBackdrop();
    if (!host) return;
    isOpen = true;
    loading = true;
    loadingDiff = false;
    confirmRewindId = '';
    errorMessage = '';
    checkpoints = [];
    selectedId = '';
    currentDiff = null;
    host.hidden = false;
    render();

    try {
      const sessionId = String(getCurrentSessionId() || 'main');
      const payload = await apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}/checkpoints`);
      checkpoints = Array.isArray(payload?.checkpoints) ? payload.checkpoints : [];
      activeBranchId = String(payload?.activeBranchId || 'root');
      journalMode = String(payload?.journalMode || 'wal');
      const target = focusMessageId
        ? checkpoints.find((cp) => cp.messageId === String(focusMessageId))
        : null;
      const initial = target || checkpoints[0] || null;
      loading = false;
      render();
      if (initial) {
        await selectCheckpoint(initial.checkpointId);
      }
    } catch (error) {
      loading = false;
      errorMessage = `加载时光机快照失败：${humanizeApiError(error)}`;
      render();
    }
  }

  function renderDiffSection(title, rows, renderRow) {
    if (!rows.length) return null;
    const card = el(documentObject, 'section', 'time-machine-diff-card');
    const heading = el(documentObject, 'div', 'time-machine-diff-heading');
    heading.append(
      el(documentObject, 'span', '', title),
      el(documentObject, 'span', 'time-machine-diff-count', `${rows.length}`)
    );
    const list = el(documentObject, 'div', 'time-machine-diff-list');
    rows.forEach((row) => list.append(renderRow(row)));
    card.append(heading, list);
    return card;
  }

  function renderRightPane(selected) {
    const pane = el(documentObject, 'div', 'time-machine-detail-pane');
    if (!selected) {
      pane.append(el(documentObject, 'p', 'time-machine-empty', '请先在左侧选择一个回合快照节点。'));
      return pane;
    }

    const head = el(documentObject, 'div', 'time-machine-detail-head');
    const titleText = selected.floorNumber === 0
      ? '开局初始基线状态'
      : `第 ${selected.floorNumber} 幕${selected.swipeIndex > 0 ? ` · 分支 #${selected.swipeIndex + 1}` : ''}`;
    head.append(
      el(documentObject, 'h4', 'time-machine-detail-title', titleText),
      el(documentObject, 'span', 'time-machine-badge', TRIGGER_LABELS[selected.triggerKind] || selected.triggerKind)
    );
    pane.append(head);

    if (selected.messagePreview) {
      pane.append(el(documentObject, 'blockquote', 'time-machine-preview', selected.messagePreview));
    }

    const metaRow = el(documentObject, 'div', 'time-machine-meta-row');
    if (selected.location) metaRow.append(el(documentObject, 'span', 'time-machine-meta-pill', `📍 ${selected.location}`));
    if (selected.worldClockLabel) metaRow.append(el(documentObject, 'span', 'time-machine-meta-pill', `🕰 ${selected.worldClockLabel}`));
    const metrics = selected.metrics || {};
    metaRow.append(el(documentObject, 'span', 'time-machine-meta-pill', `📊 变量 ${Number(metrics.mvuKeyCount || 0)}`));
    metaRow.append(el(documentObject, 'span', 'time-machine-meta-pill', `🔮 伏笔 ${Number(metrics.openPromiseCount || 0)}/${Number(metrics.fulfilledPromiseCount || 0)}`));
    pane.append(metaRow);

    if (loadingDiff) {
      pane.append(el(documentObject, 'p', 'time-machine-empty', '正在计算与当前状态的因果回拨差异…'));
      return pane;
    }

    if (currentDiff) {
      const summary = el(documentObject, 'div', 'time-machine-summary-banner');
      if (currentDiff.droppedFloors === 0 && currentDiff.totalChanges === 0) {
        summary.textContent = '当前正处于此状态节点，可安心从此节点分叉一条平行时间线继续探索。';
      } else {
        summary.classList.add('is-changed');
        summary.textContent = `回到此幕将回退 ${currentDiff.droppedFloors} 条消息，并精准回拨 ${currentDiff.totalChanges} 项叙事状态（不再残留未来变量/伏笔/物品）。`;
      }
      pane.append(summary);

      const mvuCard = renderDiffSection('📊 MVU / 轻前端变量回拨', currentDiff.mvuDiffs || [], (item) => {
        const row = el(documentObject, 'div', 'time-machine-diff-row');
        row.append(
          el(documentObject, 'span', 'time-machine-diff-key', item.key),
          el(documentObject, 'span', 'time-machine-diff-val', `${item.currentValue || '空'} → ${item.targetValue || '空'}`)
        );
        return row;
      });
      if (mvuCard) pane.append(mvuCard);

      const promiseCard = renderDiffSection('🔮 伏笔与创作承诺回拨', currentDiff.promiseDiffs || [], (item) => {
        const row = el(documentObject, 'div', 'time-machine-diff-row');
        const from = PROMISE_STATUS_LABELS[item.currentStatus] || item.currentStatus;
        const to = PROMISE_STATUS_LABELS[item.targetStatus] || item.targetStatus;
        row.append(
          el(documentObject, 'span', 'time-machine-diff-key', item.title),
          el(documentObject, 'span', 'time-machine-diff-val', `${from} → ${to}`)
        );
        return row;
      });
      if (promiseCard) pane.append(promiseCard);

      const spaceRows = [];
      if (currentDiff.locationDiff?.changed) {
        spaceRows.push({ label: '所在地点', from: currentDiff.locationDiff.current, to: currentDiff.locationDiff.target });
      }
      if (currentDiff.clockDiff?.changed) {
        spaceRows.push({ label: '世界时钟', from: currentDiff.clockDiff.current, to: currentDiff.clockDiff.target });
      }
      const spaceCard = renderDiffSection('🧭 时空与场景锚点回拨', spaceRows, (item) => {
        const row = el(documentObject, 'div', 'time-machine-diff-row');
        row.append(
          el(documentObject, 'span', 'time-machine-diff-key', item.label),
          el(documentObject, 'span', 'time-machine-diff-val', `${item.from} → ${item.to}`)
        );
        return row;
      });
      if (spaceCard) pane.append(spaceCard);

      const entityRows = [
        ...(currentDiff.itemDiffs || []).map((item) => ({
          label: `物品 · ${item.name}`,
          from: item.currentHolder,
          to: item.targetHolder
        })),
        ...(currentDiff.characterDiffs || []).map((item) => ({
          label: `人物 · ${item.name}`,
          from: item.currentStatus,
          to: item.targetStatus
        }))
      ];
      const entityCard = renderDiffSection('🎒 物品归属与人物状态回拨', entityRows, (item) => {
        const row = el(documentObject, 'div', 'time-machine-diff-row');
        row.append(
          el(documentObject, 'span', 'time-machine-diff-key', item.label),
          el(documentObject, 'span', 'time-machine-diff-val', `${item.from} → ${item.to}`)
        );
        return row;
      });
      if (entityCard) pane.append(entityCard);

      if (currentDiff.totalChanges === 0 && currentDiff.droppedFloors > 0) {
        pane.append(el(documentObject, 'p', 'time-machine-empty', '此幕与当前时刻的结构化变量/伏笔完全一致，仅将截断后续正文消息。'));
      }
    }

    const actions = el(documentObject, 'div', 'time-machine-actions');
    const forkBtn = el(documentObject, 'button', 'primary-button compact', '🌿 从此幕分叉平行时间线');
    forkBtn.type = 'button';
    forkBtn.setAttribute('data-time-machine-fork', '');
    forkBtn.disabled = pendingRestore || !currentDiff?.targetMessageInBranch;
    forkBtn.addEventListener('click', () => { void restoreSelected('fork'); });

    const isConfirming = confirmRewindId === selected.checkpointId;
    const rewindLabel = pendingRestore
      ? '正在回溯…'
      : isConfirming
        ? `⚠️ 再次点击确认回退 ${currentDiff?.droppedFloors || 0} 条并还原状态`
        : '⏪ 原地回溯正文与状态至此幕';
    const rewindBtn = el(
      documentObject,
      'button',
      `ghost-button compact time-machine-rewind-btn${isConfirming ? ' is-confirming' : ''}`,
      rewindLabel
    );
    rewindBtn.type = 'button';
    rewindBtn.setAttribute('data-time-machine-rewind', '');
    rewindBtn.disabled = pendingRestore || !currentDiff?.targetMessageInBranch;
    rewindBtn.addEventListener('click', () => { void restoreSelected('rewind'); });

    actions.append(forkBtn, rewindBtn);
    pane.append(actions);
    return pane;
  }

  function render() {
    if (!backdropEl) return;
    backdropEl.replaceChildren?.();

    const dialog = el(documentObject, 'div', 'time-machine-dialog');
    dialog.addEventListener('click', (event) => event.stopPropagation());

    const header = el(documentObject, 'header', 'time-machine-header');
    const headerInfo = el(documentObject, 'div', 'time-machine-header-info');
    headerInfo.append(el(documentObject, 'h3', 'time-machine-title', '⏳ 状态时光机'));
    const badges = el(documentObject, 'div', 'time-machine-header-badges');
    badges.append(
      el(documentObject, 'span', 'time-machine-engine-pill', `SQLite ${journalMode.toUpperCase()}`),
      el(documentObject, 'span', 'time-machine-branch-pill', `分支: ${activeBranchId === 'root' ? '主线' : activeBranchId}`)
    );
    headerInfo.append(badges);

    const closeBtn = el(documentObject, 'button', 'ghost-button compact time-machine-close', '×');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', '关闭状态时光机');
    closeBtn.setAttribute('data-time-machine-close', '');
    closeBtn.addEventListener('click', close);
    header.append(headerInfo, closeBtn);
    dialog.append(header);

    if (errorMessage) {
      dialog.append(el(documentObject, 'div', 'time-machine-error', errorMessage));
    }

    const body = el(documentObject, 'div', 'time-machine-body');
    const listPane = el(documentObject, 'aside', 'time-machine-list-pane');

    if (loading) {
      listPane.append(el(documentObject, 'p', 'time-machine-empty', '正在读取回合事务快照…'));
    } else if (!checkpoints.length) {
      listPane.append(el(documentObject, 'p', 'time-machine-empty', '当前会话尚无快照记录，发送或推进一幕后会自动沉淀回合级状态快照。'));
    } else {
      checkpoints.forEach((cp) => {
        const item = el(
          documentObject,
          'button',
          `time-machine-item${cp.checkpointId === selectedId ? ' is-active' : ''}`
        );
        item.type = 'button';
        item.setAttribute('data-time-machine-item', cp.checkpointId);

        const top = el(documentObject, 'div', 'time-machine-item-top');
        const floorText = cp.floorNumber === 0
          ? '#0 基线'
          : `#${cp.floorNumber}${cp.swipeIndex > 0 ? ` · B${cp.swipeIndex + 1}` : ''}`;
        top.append(
          el(documentObject, 'strong', 'time-machine-item-floor', floorText),
          el(documentObject, 'span', 'time-machine-item-trigger', TRIGGER_LABELS[cp.triggerKind] || cp.triggerKind)
        );
        const ts = formatClockTime(cp.createdAt);
        if (ts) top.append(el(documentObject, 'span', 'time-machine-item-time', ts));

        const snippet = el(documentObject, 'p', 'time-machine-item-preview', cp.messagePreview || '（无正文摘要）');
        const stats = el(documentObject, 'div', 'time-machine-item-stats');
        const metrics = cp.metrics || {};
        if (cp.location) stats.append(el(documentObject, 'span', '', `📍 ${cp.location}`));
        stats.append(el(documentObject, 'span', '', `变量 ${Number(metrics.mvuKeyCount || 0)}`));
        stats.append(el(documentObject, 'span', '', `伏笔 ${Number(metrics.openPromiseCount || 0)}`));

        item.append(top, snippet, stats);
        item.addEventListener('click', () => { void selectCheckpoint(cp.checkpointId); });
        listPane.append(item);
      });
    }

    const selected = checkpoints.find((cp) => cp.checkpointId === selectedId) || null;
    body.append(listPane, renderRightPane(selected));
    dialog.append(body);
    backdropEl.append(dialog);
  }

  return {
    open,
    close,
    isOpen: () => isOpen,
    getCheckpoints: () => [...checkpoints]
  };
}
