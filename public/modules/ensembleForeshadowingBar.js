const STRATEGY_OPTIONS = Object.freeze([
  ['natural', '自然接话'],
  ['talkativeness', '加权随机'],
  ['list-order', '顺序轮转'],
  ['manual', '仅手动']
]);

function buildLocalFallbackRadar(state = {}) {
  const authoring = state.session?.authoring || {};
  const promises = Array.isArray(authoring.promises) ? authoring.promises : [];
  const activePromises = promises.filter((p) => p && (p.status === 'open' || p.status === 'advanced'));
  const continuity = state.session?.memory?.sceneContinuity || {};
  const presentSet = new Set(
    [
      ...(Array.isArray(continuity.presentActors) ? continuity.presentActors : []),
      ...(Array.isArray(continuity.actors)
        ? continuity.actors.filter((a) => a && a.status !== 'departed' && a.status !== 'absent').map((a) => a.actor || a.name)
        : [])
    ]
      .map((name) => String(name || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const groupRaw = Array.isArray(state.config?.groupMembers) ? state.config.groupMembers : [];
  const members = groupRaw
    .filter((m) => m && m.enabled !== false && String(m.name || '').trim())
    .map((m) => {
      const name = String(m.name).trim();
      return {
        id: String(m.id || ''),
        name,
        role: String(m.role || '').trim(),
        talkativeness: Number.isFinite(Number(m.talkativeness)) ? Number(m.talkativeness) : 0.6,
        present: presentSet.has(name.toLowerCase())
      };
    });

  return {
    activePromises,
    triggeredPromises: [],
    candidatePromises: [],
    ensembleStatus: {
      mainCharacter: String(state.config?.characterCard?.name || state.session?.config?.characterCard?.name || '').trim(),
      strategy: state.config?.settings?.groupSpeakerStrategy || state.session?.settings?.groupSpeakerStrategy || 'talkativeness',
      members,
      lastSpeaker: ''
    }
  };
}

function buildCueDraft(promiseTitle = '') {
  const clean = String(promiseTitle || '').trim().replace(/[。！？!?]+$/u, '');
  if (!clean) return '';
  return `（留意伏笔：${clean}）`;
}

export function createEnsembleForeshadowingBarController({
  state = {},
  els = {},
  apiRequest = async () => ({}),
  getCurrentSessionId = () => 'main',
  replaceSession = () => state.session,
  setStatus = () => {},
  humanizeApiError = (error) => error?.message || String(error),
  onTargetSpeakerChanged = () => {},
  onOpenAuthoring = () => {},
  onOpenTimeMachine = () => {},
  documentObject = globalThis.document
} = {}) {
  let barEl = null;
  let popoverEl = null;
  let popoverOpen = false;
  let radar = null;
  let lastFetchKey = '';
  let fetchTimer = null;
  let pendingAction = false;
  let bound = false;

  function ensureBar() {
    if (typeof documentObject?.createElement !== 'function') return null;
    const composer = documentObject.querySelector?.('.composer');
    if (!composer) return null;
    const existing = composer.querySelector?.('[data-ensemble-radar-bar]');
    if (existing) {
      barEl = existing;
      return existing;
    }

    barEl = documentObject.createElement('div');
    barEl.className = 'ensemble-foreshadowing-bar';
    barEl.setAttribute('data-ensemble-radar-bar', '');
    barEl.hidden = true;

    const rail = composer.querySelector?.('.composer-command-rail');
    if (rail && typeof composer.insertBefore === 'function') {
      composer.insertBefore(barEl, rail);
    } else {
      composer.append?.(barEl);
    }
    return barEl;
  }

  function currentSnapshot() {
    return radar || { ...buildLocalFallbackRadar(state), worldInfoRecommendations: [] };
  }

  function computeFetchKey() {
    const sessionId = String(getCurrentSessionId() || 'main');
    const msgCount = Array.isArray(state.session?.messages) ? state.session.messages.length : 0;
    const updatedAt = String(state.session?.authoring?.updatedAt || '');
    const promiseCount = Array.isArray(state.session?.authoring?.promises) ? state.session.authoring.promises.length : 0;
    const groupCount = Array.isArray(state.config?.groupMembers) ? state.config.groupMembers.length : 0;
    return `${sessionId}|${msgCount}|${updatedAt}|${promiseCount}|${groupCount}`;
  }

  async function refreshRadar({ force = false } = {}) {
    const sessionId = String(getCurrentSessionId() || '').trim();
    if (!sessionId) return null;
    const key = computeFetchKey();
    if (!force && key === lastFetchKey && radar) return radar;
    lastFetchKey = key;
    try {
      const payload = await apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}/authoring/radar`);
      if (payload?.radar) {
        radar = payload.radar;
        render();
      }
      return payload?.radar || null;
    } catch {
      return null;
    }
  }

  function scheduleRefresh() {
    if (fetchTimer) clearTimeout(fetchTimer);
    const key = computeFetchKey();
    if (key === lastFetchKey) return;
    fetchTimer = setTimeout(() => {
      void refreshRadar({ force: true });
    }, 180);
  }

  function insertCueIntoComposer(promiseTitle) {
    const input = els.chatInput;
    if (!input) return;
    const cue = buildCueDraft(promiseTitle);
    const existing = String(input.value || '').trim();
    input.value = existing ? `${existing} ${cue}` : cue;
    input.dispatchEvent?.(new Event('input', { bubbles: true }));
    input.focus?.();
    popoverOpen = false;
    render();
    setStatus(els.sessionStatus, `已将伏笔线索带入草稿：${promiseTitle}`, 'ok');
  }

  async function runQuickAction({ action, promiseId = '', candidate = null }) {
    if (pendingAction) return;
    const sessionId = String(getCurrentSessionId() || 'main');
    pendingAction = true;
    render();
    try {
      const payload = await apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}/authoring/promises/quick-action`, {
        method: 'POST',
        body: { action, promiseId, candidate }
      });
      if (payload?.session) replaceSession(payload.session, { fallback: state.session });
      if (payload?.radar) radar = payload.radar;
      lastFetchKey = computeFetchKey();
      const label = action === 'adopt' ? '已记入创作账本' : action === 'advance' ? '已标记为推进中' : '已标记伏笔兑现';
      setStatus(els.sessionStatus, label, 'ok');
    } catch (error) {
      setStatus(els.sessionStatus, `伏笔操作失败：${humanizeApiError(error)}`, 'error');
    } finally {
      pendingAction = false;
      render();
    }
  }

  async function updateStrategy(nextStrategy) {
    const members = Array.isArray(state.config?.groupMembers) ? state.config.groupMembers : [];
    const sessionId = String(getCurrentSessionId() || 'main');
    try {
      await apiRequest('/api/group-members', {
        method: 'PUT',
        body: {
          groupMembers: members,
          groupSpeakerStrategy: nextStrategy,
          sessionId
        }
      });
      if (!state.config) state.config = {};
      if (!state.config.settings) state.config.settings = {};
      state.config.settings.groupSpeakerStrategy = nextStrategy;
      if (state.session?.settings) state.session.settings.groupSpeakerStrategy = nextStrategy;
      if (radar?.ensembleStatus) radar.ensembleStatus.strategy = nextStrategy;
      setStatus(els.sessionStatus, `群像发言策略已切换为「${STRATEGY_OPTIONS.find(([v]) => v === nextStrategy)?.[1] || nextStrategy}」`, 'ok');
      render();
    } catch (error) {
      setStatus(els.sessionStatus, `切换策略失败：${humanizeApiError(error)}`, 'error');
    }
  }

  async function adoptWorldInfo(candidate) {
    if (pendingAction) return;
    const sessionId = String(getCurrentSessionId() || 'main');
    pendingAction = true;
    render();
    try {
      const payload = await apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}/worldbook/recommendations/adopt`, {
        method: 'POST',
        body: { candidate }
      });
      if (payload?.session) replaceSession(payload.session, { fallback: state.session });
      if (radar && Array.isArray(payload?.recommendations)) {
        radar.worldInfoRecommendations = payload.recommendations;
      }
      setStatus(els.sessionStatus, `已将「${candidate.title}」收入当前世界书`, 'ok');
    } catch (error) {
      setStatus(els.sessionStatus, `收入世界书失败：${humanizeApiError(error)}`, 'error');
    } finally {
      pendingAction = false;
      render();
    }
  }

  async function dismissWorldInfo(dismissKey) {
    if (!dismissKey || pendingAction) return;
    const sessionId = String(getCurrentSessionId() || 'main');
    pendingAction = true;
    render();
    try {
      const payload = await apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}/worldbook/recommendations/adopt`, {
        method: 'POST',
        body: { dismissKey }
      });
      if (radar && Array.isArray(payload?.recommendations)) {
        radar.worldInfoRecommendations = payload.recommendations;
      }
    } catch {
      // ignore dismiss errors silently
    } finally {
      pendingAction = false;
      render();
    }
  }

  function resolveCurrentPipelineMode() {
    const explicit = String(state.session?.settings?.narrativePipelineMode || '').trim().toLowerCase();
    if (explicit === 'dual' || explicit === 'self-heal' || explicit === 'standard') return explicit;
    return state.session?.settings?.coDirectorPreflight === true ? 'preflight' : 'standard';
  }

  async function toggleCoDirector() {
    const sessionId = String(getCurrentSessionId() || 'main');
    const currentMode = resolveCurrentPipelineMode();
    const nextMode = currentMode === 'standard'
      ? 'self-heal'
      : currentMode === 'self-heal' || currentMode === 'preflight'
        ? 'dual'
        : 'standard';
    try {
      const nextSettings = {
        ...(state.session?.settings || {}),
        narrativePipelineMode: nextMode,
        coDirectorPreflight: nextMode === 'dual'
      };
      const payload = await apiRequest('/api/session/settings', {
        method: 'PUT',
        body: { settings: nextSettings, sessionId }
      });
      if (state.session) {
        state.session.settings = payload?.session?.settings || nextSettings;
      }
      const modeTip = nextMode === 'dual'
        ? '已切换至「🧠 快慢双脑」全管线（场记预审 + 纯文学主笔 + 穿帮自愈 + 后台变量/伏笔结算）'
        : nextMode === 'self-heal'
          ? '已切换至「🛡️ 穿帮自愈」模式（硬事实/离场幽灵说话/越权抢白自动定点重修）'
          : '已切换回「标准单脑」直出模式（仍保留零延迟场记红线）';
      setStatus(els.sessionStatus, modeTip, 'ok');
      render();
    } catch (error) {
      setStatus(els.sessionStatus, `切换叙事管线失败：${humanizeApiError(error)}`, 'error');
    }
  }

  function toggleSpeaker(name) {
    const current = String(state.targetSpeaker || '').trim();
    state.targetSpeaker = current === name ? '' : name;
    onTargetSpeakerChanged(state.targetSpeaker);
    render();
  }

  function createPopoverNode(snap) {
    const pop = documentObject.createElement('div');
    pop.className = 'foreshadowing-popover';
    pop.setAttribute('data-foreshadowing-popover', '');

    const head = documentObject.createElement('div');
    head.className = 'foreshadowing-popover-head';
    const hTitle = documentObject.createElement('strong');
    hTitle.textContent = '🔮 主动记忆与伏笔雷达';
    const headActions = documentObject.createElement('div');
    headActions.className = 'foreshadowing-popover-head-actions';
    const openLedgerBtn = documentObject.createElement('button');
    openLedgerBtn.type = 'button';
    openLedgerBtn.className = 'foreshadowing-mini-btn';
    openLedgerBtn.textContent = '打开账本';
    openLedgerBtn.addEventListener('click', () => {
      popoverOpen = false;
      render();
      onOpenAuthoring();
    });
    const closeBtn = documentObject.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'foreshadowing-mini-btn';
    closeBtn.textContent = '收起';
    closeBtn.addEventListener('click', () => {
      popoverOpen = false;
      render();
    });
    headActions.append(openLedgerBtn, closeBtn);
    head.append(hTitle, headActions);
    pop.append(head);

    const triggeredMap = new Map((snap.triggeredPromises || []).map((item) => [item.id, item]));
    const activeList = Array.isArray(snap.activePromises) ? snap.activePromises : [];
    const sortedActive = [...activeList].sort((a, b) => (
      Number(triggeredMap.get(b.id)?.score || 0) - Number(triggeredMap.get(a.id)?.score || 0)
    ));

    if (sortedActive.length) {
      const sec = documentObject.createElement('div');
      sec.className = 'foreshadowing-section';
      const label = documentObject.createElement('div');
      label.className = 'foreshadowing-section-label';
      label.textContent = `待回收伏笔（${sortedActive.length}）`;
      sec.append(label);

      sortedActive.slice(0, 6).forEach((item) => {
        const hit = triggeredMap.get(item.id);
        const row = documentObject.createElement('div');
        row.className = `foreshadowing-row${hit ? ' is-triggered' : ''}`;

        const copy = documentObject.createElement('div');
        copy.className = 'foreshadowing-row-copy';
        const titleLine = documentObject.createElement('div');
        titleLine.className = 'foreshadowing-row-title';
        const badge = documentObject.createElement('span');
        badge.className = `foreshadowing-badge is-${item.importance || 'major'}`;
        badge.textContent = hit ? '⚡ 本幕触达' : item.status === 'advanced' ? '推进中' : '待触发';
        const name = documentObject.createElement('span');
        name.textContent = item.title;
        titleLine.append(badge, name);
        copy.append(titleLine);

        if (hit?.matchReasons?.length) {
          const reason = documentObject.createElement('small');
          reason.className = 'foreshadowing-row-reason';
          reason.textContent = hit.matchReasons.join(' · ');
          copy.append(reason);
        }

        const btns = documentObject.createElement('div');
        btns.className = 'foreshadowing-row-actions';
        const cueBtn = documentObject.createElement('button');
        cueBtn.type = 'button';
        cueBtn.className = 'foreshadowing-mini-btn';
        cueBtn.textContent = '带入';
        cueBtn.title = '将该伏笔线索带入输入框';
        cueBtn.addEventListener('click', () => insertCueIntoComposer(item.title));
        btns.append(cueBtn);

        if (item.status === 'open') {
          const advBtn = documentObject.createElement('button');
          advBtn.type = 'button';
          advBtn.className = 'foreshadowing-mini-btn';
          advBtn.textContent = '推进';
          advBtn.disabled = pendingAction;
          advBtn.addEventListener('click', () => runQuickAction({ action: 'advance', promiseId: item.id }));
          btns.append(advBtn);
        }

        const doneBtn = documentObject.createElement('button');
        doneBtn.type = 'button';
        doneBtn.className = 'foreshadowing-mini-btn is-accent';
        doneBtn.textContent = '✓ 兑现';
        doneBtn.disabled = pendingAction;
        doneBtn.addEventListener('click', () => runQuickAction({ action: 'fulfill', promiseId: item.id }));
        btns.append(doneBtn);

        row.append(copy, btns);
        sec.append(row);
      });
      pop.append(sec);
    }

    const candidates = Array.isArray(snap.candidatePromises) ? snap.candidatePromises : [];
    if (candidates.length) {
      const sec = documentObject.createElement('div');
      sec.className = 'foreshadowing-section';
      const label = documentObject.createElement('div');
      label.className = 'foreshadowing-section-label';
      label.textContent = `记忆自动捕捉的潜在伏笔（${candidates.length}）`;
      sec.append(label);

      candidates.forEach((cand) => {
        const row = documentObject.createElement('div');
        row.className = 'foreshadowing-row is-candidate';
        const copy = documentObject.createElement('div');
        copy.className = 'foreshadowing-row-copy';
        const title = documentObject.createElement('div');
        title.className = 'foreshadowing-row-title';
        title.textContent = cand.title;
        const meta = documentObject.createElement('small');
        meta.className = 'foreshadowing-row-reason';
        meta.textContent = `来源：${cand.sourceLabel || '近期记忆'}`;
        copy.append(title, meta);

        const adoptBtn = documentObject.createElement('button');
        adoptBtn.type = 'button';
        adoptBtn.className = 'foreshadowing-mini-btn is-accent';
        adoptBtn.textContent = '+ 记入账本';
        adoptBtn.disabled = pendingAction;
        adoptBtn.addEventListener('click', () => runQuickAction({ action: 'adopt', candidate: cand }));
        row.append(copy, adoptBtn);
        sec.append(row);
      });
      pop.append(sec);
    }

    const loreRecs = Array.isArray(snap.worldInfoRecommendations) ? snap.worldInfoRecommendations : [];
    if (loreRecs.length) {
      const sec = documentObject.createElement('div');
      sec.className = 'foreshadowing-section';
      const label = documentObject.createElement('div');
      label.className = 'foreshadowing-section-label';
      label.textContent = `📚 动态世界书提炼建议（${loreRecs.length}）`;
      sec.append(label);

      loreRecs.forEach((rec) => {
        const row = documentObject.createElement('div');
        row.className = 'foreshadowing-row is-lore-rec';
        const copy = documentObject.createElement('div');
        copy.className = 'foreshadowing-row-copy';
        const title = documentObject.createElement('div');
        title.className = 'foreshadowing-row-title';
        const badge = documentObject.createElement('span');
        badge.className = 'foreshadowing-badge';
        badge.textContent = rec.categoryLabel || '设定';
        const name = documentObject.createElement('span');
        name.textContent = rec.title;
        title.append(badge, name);
        const meta = documentObject.createElement('small');
        meta.className = 'foreshadowing-row-reason';
        meta.textContent = `触发词：${(rec.keywords || []).join(' / ')} · ${rec.content.slice(0, 48)}${rec.content.length > 48 ? '…' : ''}`;
        copy.append(title, meta);

        const btns = documentObject.createElement('div');
        btns.className = 'foreshadowing-row-actions';
        const addBtn = documentObject.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'foreshadowing-mini-btn is-accent';
        addBtn.textContent = '+ 收入世界书';
        addBtn.disabled = pendingAction;
        addBtn.addEventListener('click', () => adoptWorldInfo(rec));
        const skipBtn = documentObject.createElement('button');
        skipBtn.type = 'button';
        skipBtn.className = 'foreshadowing-mini-btn';
        skipBtn.textContent = '忽略';
        skipBtn.disabled = pendingAction;
        skipBtn.addEventListener('click', () => dismissWorldInfo(rec.dismissKey));
        btns.append(addBtn, skipBtn);
        row.append(copy, btns);
        sec.append(row);
      });
      pop.append(sec);
    }

    if (!sortedActive.length && !candidates.length && !loreRecs.length) {
      const empty = documentObject.createElement('p');
      empty.className = 'foreshadowing-empty';
      empty.textContent = '当前暂无待回收或自动捕捉的伏笔。你可以在下方快速埋设一条，后续剧情触达相关人物或地点时会自动召回提醒。';
      pop.append(empty);
    }

    const addForm = documentObject.createElement('form');
    addForm.className = 'foreshadowing-add-form';
    const addInput = documentObject.createElement('input');
    addInput.type = 'text';
    addInput.className = 'form-input foreshadowing-add-input';
    addInput.placeholder = '快速埋设一条新伏笔（如：她袖中玉简的真正主人）';
    addInput.maxLength = 120;
    const addBtn = documentObject.createElement('button');
    addBtn.type = 'submit';
    addBtn.className = 'foreshadowing-mini-btn is-accent';
    addBtn.textContent = '+ 埋设';
    addBtn.disabled = pendingAction;
    addForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const val = String(addInput.value || '').trim();
      if (!val) return;
      void runQuickAction({
        action: 'adopt',
        candidate: { title: val, importance: 'major', sourceLabel: '剧场随手记录' }
      });
    });
    addForm.append(addInput, addBtn);
    pop.append(addForm);
    return pop;
  }

  function syncBarPlacement(host, hasCast) {
    const composer = documentObject.querySelector?.('.composer');
    const rail = composer?.querySelector?.('.composer-command-rail');
    const inlineSolo = !hasCast && Boolean(rail);
    host.classList?.toggle?.('is-inline-solo', inlineSolo);
    if (inlineSolo) {
      const stageActions = rail.querySelector?.('.stage-actions');
      if (host.parentNode !== rail) {
        if (stageActions && typeof rail.insertBefore === 'function') {
          rail.insertBefore(host, stageActions);
        } else {
          rail.append?.(host);
        }
      }
      return;
    }
    if (composer && rail && host.parentNode !== composer && typeof composer.insertBefore === 'function') {
      composer.insertBefore(host, rail);
    }
  }

  function render() {
    const host = ensureBar();
    if (!host) return;
    const snap = currentSnapshot();
    const members = snap.ensembleStatus?.members || [];
    const mainName = snap.ensembleStatus?.mainCharacter || '';
    const triggered = snap.triggeredPromises || [];
    const active = snap.activePromises || [];
    const candidates = snap.candidatePromises || [];
    const loreRecs = Array.isArray(snap.worldInfoRecommendations) ? snap.worldInfoRecommendations : [];
    const hasMessages = Array.isArray(state.session?.messages) && state.session.messages.length > 0;

    const shouldShow = members.length > 0 || triggered.length > 0 || active.length > 0 || candidates.length > 0 || loreRecs.length > 0 || hasMessages;
    host.hidden = !shouldShow;
    if (!shouldShow) {
      host.replaceChildren?.();
      popoverEl = null;
      return;
    }

    host.replaceChildren?.();
    syncBarPlacement(host, members.length > 0);

    const row = documentObject.createElement('div');
    row.className = 'ensemble-radar-row';

    if (members.length > 0) {
      const castStrip = documentObject.createElement('div');
      castStrip.className = 'ensemble-cast-strip';
      const castLabel = documentObject.createElement('span');
      castLabel.className = 'ensemble-strip-label';
      castLabel.textContent = '群像调度';
      castStrip.append(castLabel);

      const speakerNames = [];
      if (mainName) speakerNames.push({ name: mainName, present: true, isMain: true });
      members.forEach((m) => {
        if (!speakerNames.some((item) => item.name === m.name)) {
          speakerNames.push({ name: m.name, present: Boolean(m.present), isMain: false });
        }
      });

      speakerNames.forEach((item) => {
        const pill = documentObject.createElement('button');
        pill.type = 'button';
        const isActive = String(state.targetSpeaker || '').trim() === item.name;
        pill.className = `ensemble-speaker-pill${item.present ? ' is-present' : ''}${isActive ? ' is-active' : ''}`;
        pill.setAttribute('data-director-speaker', item.name);
        pill.title = isActive
          ? `已指定 ${item.name} 下一轮发言（点击取消）`
          : `点击点名 ${item.name} 下一轮发言${item.present ? ' · 当前在场' : ''}`;
        const dot = documentObject.createElement('span');
        dot.className = 'ensemble-presence-dot';
        dot.setAttribute('aria-hidden', 'true');
        const label = documentObject.createElement('span');
        label.textContent = item.name;
        pill.append(dot, label);
        pill.addEventListener('click', () => toggleSpeaker(item.name));
        castStrip.append(pill);
      });

      const strategySelect = documentObject.createElement('select');
      strategySelect.className = 'ensemble-strategy-select';
      strategySelect.setAttribute('data-director-strategy-select', '');
      strategySelect.title = '切换群聊发言调度策略';
      const currentStrategy = snap.ensembleStatus?.strategy || 'talkativeness';
      STRATEGY_OPTIONS.forEach(([value, label]) => {
        const opt = documentObject.createElement('option');
        opt.value = value;
        opt.textContent = label;
        if (value === currentStrategy) opt.selected = true;
        strategySelect.append(opt);
      });
      strategySelect.value = currentStrategy;
      strategySelect.addEventListener('change', () => updateStrategy(strategySelect.value));
      castStrip.append(strategySelect);

      row.append(castStrip);
    }

    const coDirectorBtn = documentObject.createElement('button');
    coDirectorBtn.type = 'button';
    const pipelineMode = resolveCurrentPipelineMode();
    const isLegacy = pipelineMode === 'preflight';
    const isDual = pipelineMode === 'dual';
    const isSelfHeal = pipelineMode === 'self-heal';
    coDirectorBtn.className = `foreshadowing-trigger-pill co-director-pill${isDual ? ' is-active' : ''}${isSelfHeal ? ' is-self-heal' : ''}`;
    coDirectorBtn.setAttribute('data-co-director-toggle', '');
    coDirectorBtn.setAttribute('data-pipeline-mode', pipelineMode);
    coDirectorBtn.setAttribute('aria-pressed', String(isDual || isSelfHeal || isLegacy));
    coDirectorBtn.title = isLegacy
      ? '沿用旧版副导演，仅生成分镜。点击后开启双脑模式，增加自愈和结算调用。'
      : isDual
      ? '快慢双脑全管线已开启：场记预审 → 纯文学主笔 → 自愈 → 快脑结算（点击切回标准模式）'
      : isSelfHeal
        ? '穿帮自愈已开启：自动拦截并重修硬事实/离场说话/越权抢白（点击升级至快慢双脑全管线）'
        : '当前为标准单脑直出（点击切换至穿帮自愈 / 快慢双脑全管线）';
    coDirectorBtn.textContent = isLegacy ? '🎬 副导演 · 仅分镜' : isDual
      ? '🧠 快慢双脑'
      : isSelfHeal
        ? '🛡️ 穿帮自愈'
        : '🎬 副导演';
    coDirectorBtn.addEventListener('click', () => { void toggleCoDirector(); });

    const triggerBtn = documentObject.createElement('button');
    triggerBtn.type = 'button';
    triggerBtn.className = `foreshadowing-trigger-pill${triggered.length ? ' is-triggered' : ''}${popoverOpen ? ' is-open' : ''}`;
    triggerBtn.setAttribute('data-foreshadowing-toggle', '');
    triggerBtn.setAttribute('aria-expanded', String(popoverOpen));
    if (triggered.length) {
      const topTitle = String(triggered[0].title || '').slice(0, 14);
      triggerBtn.textContent = `⚡ 伏笔触达 (${triggered.length}) · ${topTitle}${String(triggered[0].title || '').length > 14 ? '…' : ''}`;
    } else if (loreRecs.length) {
      triggerBtn.textContent = `📚 伏笔/新词条 (${active.length + loreRecs.length})`;
    } else if (active.length) {
      triggerBtn.textContent = `🔮 待回收伏笔 (${active.length})`;
    } else if (candidates.length) {
      triggerBtn.textContent = `✨ 潜在伏笔 (${candidates.length})`;
    } else {
      triggerBtn.textContent = '🔮 伏笔雷达';
    }
    triggerBtn.addEventListener('click', () => {
      popoverOpen = !popoverOpen;
      if (popoverOpen) void refreshRadar({ force: true });
      render();
    });

    const timeMachineBtn = documentObject.createElement('button');
    timeMachineBtn.type = 'button';
    timeMachineBtn.className = 'foreshadowing-trigger-pill time-machine-trigger-pill';
    timeMachineBtn.setAttribute('data-time-machine-open', '');
    timeMachineBtn.title = '打开回合级状态时光机（对比并回溯 MVU 变量、伏笔账本、时空与物品）';
    timeMachineBtn.textContent = '⏳ 时光机';
    timeMachineBtn.addEventListener('click', () => { onOpenTimeMachine(); });

    const rightControls = documentObject.createElement('div');
    rightControls.className = 'ensemble-right-controls';
    rightControls.append(coDirectorBtn, timeMachineBtn, triggerBtn);
    row.append(rightControls);

    host.append(row);

    if (popoverOpen) {
      popoverEl = createPopoverNode(snap);
      host.append(popoverEl);
    } else {
      popoverEl = null;
    }
  }

  function bind() {
    if (bound) return;
    bound = true;
    ensureBar();
    documentObject?.addEventListener?.('keydown', (event) => {
      if (event.key === 'Escape' && popoverOpen) {
        popoverOpen = false;
        render();
      }
    });
    render();
    scheduleRefresh();
  }

  function sync() {
    ensureBar();
    render();
    scheduleRefresh();
  }

  return {
    bind,
    sync,
    render,
    refreshRadar
  };
}
