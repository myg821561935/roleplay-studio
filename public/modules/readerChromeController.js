import { getCharacterPortraitUrl } from './characterPresentation.js';

export function createReaderChromeController({
  state,
  els,
  getCurrentSessionId,
  getSessionDisplayTitle,
  getAppliedContentPackId,
  getContentPackTitle,
  activateWorkMode,
  openImmersiveSidebarTab = () => {},
  setWorkspacePanelExpanded,
  activateTab,
  scrollInspectorIntoViewOnNarrowScreens,
  documentObject = globalThis.document
}) {
  let activeReaderTab = null;

  function syncReaderChrome() {
    const nameEl = documentObject.getElementById('reader-card-name');
    const chapterEl = documentObject.getElementById('reader-card-chapter');
    const tagsEl = documentObject.getElementById('reader-card-tags');
    const dividerEl = documentObject.querySelector('.reader-card-divider');
    const hexEl = documentObject.querySelector?.('.reader-card-hex');
    const currentSessionId = getCurrentSessionId();
    const sessionTitle = String(getSessionDisplayTitle(currentSessionId, state.sessionSummaries) || '').trim();
    if (nameEl) {
      nameEl.textContent = sessionTitle || '灵枢';
    }
    const arc = String(state.session?.memory?.narrativeState?.activeArc || '').trim();
    if (chapterEl) {
      chapterEl.textContent = arc;
      chapterEl.style.display = arc ? '' : 'none';
    }
    if (dividerEl) dividerEl.style.display = arc ? '' : 'none';
    if (tagsEl) {
      const packId = getAppliedContentPackId();
      const packTitle = String(packId ? getContentPackTitle(packId, '') : '').trim();
      const badgeLabel = packTitle && !isDuplicatePackTitle(sessionTitle, packTitle)
        ? packTitle
        : resolveSecondarySessionBadge(state.session);
      tagsEl.textContent = badgeLabel;
      tagsEl.style.display = badgeLabel ? '' : 'none';
    }
    syncHeaderHexPortrait(hexEl, state.config?.characterCard || state.session?.config?.characterCard, documentObject);

    const personaNameEl = documentObject.getElementById('topbar-persona-name');
    const personaShortcutEl = documentObject.getElementById('topbar-persona-shortcut');
    const personaCircleEl = personaShortcutEl?.querySelector('.user-avatar-circle');
    const rawPersonaName = String(
      state.config?.persona?.name
      || state.session?.config?.persona?.name
      || state.session?.memory?.worldState?.protagonist?.name
      || ''
    ).trim();
    const hasCustomPersona = Boolean(rawPersonaName) && rawPersonaName !== '玩家人设';
    const personaName = hasCustomPersona ? rawPersonaName : '玩家人设';
    if (personaNameEl) personaNameEl.textContent = personaName;
    if (personaShortcutEl) personaShortcutEl.title = `玩家化身：${personaName}（点击编辑）`;
    if (personaCircleEl) {
      personaCircleEl.classList?.toggle?.('is-default-persona', !hasCustomPersona);
      if (personaCircleEl.dataset) {
        personaCircleEl.dataset.initial = hasCustomPersona ? (Array.from(rawPersonaName)[0] || '我') : '';
      }
    }

    const healthBtn = documentObject.getElementById('topbar-health-shortcut');
    if (healthBtn) {
      const checks = Array.isArray(state.sessionHealth?.checks) ? state.sessionHealth.checks : [];
      const hasAlert = checks.some((item) => (
        item?.status === 'error'
        || (item?.status === 'warning' && item.requiresAttention !== false)
      ));
      const hasNoticeOnly = !hasAlert && checks.some((item) => item?.status === 'warning');
      healthBtn.classList.toggle('has-alert', hasAlert);
      healthBtn.title = hasAlert
        ? '会话健康：存在待处理诊断项（点击查看）'
        : hasNoticeOnly
          ? '会话健康：本地兼容模式运行正常（点击查看详情）'
          : '会话健康：全部检查通过';
    }

    const appStatusEl = documentObject.getElementById('app-status');
    if (appStatusEl?.dataset) {
      const txt = String(appStatusEl.textContent || '').trim();
      appStatusEl.dataset.quietIdle = (!txt || /^(?:工作台已就绪|对话已更新|已继续生成|正在载入本地状态)/.test(txt)) ? 'true' : 'false';
    }
  }

  function syncActiveRailBtn(tabId) {
    activeReaderTab = tabId;
    const buttons = documentObject.querySelectorAll('.reader-rail-btn');
    buttons.forEach((btn) => {
      const buttonKey = btn.dataset.readerTab || (btn.dataset.readerInteraction
        ? `interaction-${btn.dataset.readerInteraction}`
        : '');
      const isMatch = buttonKey === tabId;
      btn.classList.toggle('active', isMatch);
      btn.setAttribute('aria-current', isMatch ? 'page' : 'false');
    });
  }

  function openReaderTab(tab) {
    const mode = ['memory', 'health', 'status', 'timeline', 'facts', 'usage'].includes(tab) ? 'debug' : 'settings';
    activateWorkMode(mode, { activateDefaultTab: false });
    setWorkspacePanelExpanded('inspector', true, { syncActiveView: true });
    activateTab(tab);
    scrollInspectorIntoViewOnNarrowScreens();
    syncActiveRailBtn(tab);
  }

  function openReaderInteraction(interaction) {
    const labels = {
      characters: '角色档案',
      relationships: '人物网络',
      clues: '决策线索',
      state: '当前态势',
      protagonist: '成长轨迹',
      'world-rules': '世界规则',
      memory: '叙事记忆',
      progress: '成长轨迹'
    };
    const label = labels[interaction];
    if (!label) return;

    const isOpen = openImmersiveSidebarTab(label);
    syncActiveRailBtn(isOpen === false ? '' : `interaction-${interaction}`);
  }

  function bindReaderRail() {
    const rail = documentObject.querySelector('.reader-rail');
    if (rail && rail.dataset.bound !== 'true') {
      rail.dataset.bound = 'true';
      rail.addEventListener('click', (event) => {
        const button = event.target.closest('.reader-rail-btn');
        if (!button) return;
        const tab = button.dataset.readerTab;
        const action = button.dataset.readerAction;
        const interaction = button.dataset.readerInteraction;
        if (tab) {
          openReaderTab(tab);
          return;
        }
        if (interaction) {
          openReaderInteraction(interaction);
          return;
        }
        if (action === 'open-story') {
          els.openStoryLauncher?.click();
        } else if (action === 'background') {
          els.toggleBackground?.click();
        }
      });
    }

    const healthShortcut = documentObject.getElementById('topbar-health-shortcut');
    if (healthShortcut && healthShortcut.dataset.bound !== 'true') {
      healthShortcut.dataset.bound = 'true';
      healthShortcut.addEventListener('click', () => openReaderTab('health'));
    }

    const personaShortcut = documentObject.getElementById('topbar-persona-shortcut');
    if (personaShortcut && personaShortcut.dataset.bound !== 'true') {
      personaShortcut.dataset.bound = 'true';
      personaShortcut.addEventListener('click', () => openReaderTab('persona'));
    }

    const toggleBtn = documentObject.getElementById('toggle-session-settings');
    const wrapper = documentObject.querySelector('.chat-header-controls-wrapper');
    if (toggleBtn && wrapper && toggleBtn.dataset.bound !== 'true') {
      toggleBtn.dataset.bound = 'true';
      toggleBtn.addEventListener('click', () => {
        const collapsed = wrapper.classList.toggle('collapsed');
        toggleBtn.classList.toggle('active', !collapsed);
        toggleBtn.setAttribute('aria-expanded', String(!collapsed));
      });
    }
  }

  return {
    syncReaderChrome,
    bindReaderRail,
    syncActiveRailBtn
  };
}

function isDuplicatePackTitle(sessionTitle, packTitle) {
  const sessionCore = String(sessionTitle || '')
    .replace(/\s*[·・-]\s*新卷$/u, '')
    .replace(/\s+/gu, '')
    .trim();
  const packCore = String(packTitle || '')
    .replace(/\s*[·・-]\s*新卷$/u, '')
    .replace(/\s+/gu, '')
    .trim();
  if (!packCore) return false;
  return sessionCore === packCore || String(sessionTitle || '').trim() === String(packTitle || '').trim();
}

function resolveSecondarySessionBadge(session) {
  const location = extractSessionLocationBadge(session);
  if (location) return location;
  const messages = Array.isArray(session?.messages) ? session.messages : [];
  const turnCount = messages.filter((item) => item?.role === 'assistant').length;
  return turnCount > 0 ? `第 ${turnCount} 回` : '';
}

function extractSessionLocationBadge(session) {
  const worldState = session?.memory?.worldState || {};
  const rawLocation = worldState.currentLocation ?? worldState.location?.current ?? worldState.location;
  const explicitLocation = typeof rawLocation === 'string' ? rawLocation.trim() : '';
  if (explicitLocation) return compactLocationLabel(explicitLocation);

  const messages = Array.isArray(session?.messages) ? session.messages : [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.role !== 'assistant') continue;
    const speaker = String(msg.speaker || '').trim();
    if (/[｜|]/u.test(speaker)) {
      const right = speaker.split(/[｜|]/u).pop()?.trim();
      if (right) return compactLocationLabel(right);
    }
    const content = String(msg.content || '');
    const sceneMatch = content.match(/#\s*(?:故事时间|所在地点)[^\n]*\n+(?:\*\*[^*\n]+\*\*\s*\n+)?\*\*([^*\n]+)\*\*/u);
    if (sceneMatch?.[1]) {
      return compactLocationLabel(sceneMatch[1]);
    }
    const bracketMatch = content.match(/^\s*【[^】\n｜|]+[｜|]([^】\n]+)】/mu);
    if (bracketMatch?.[1]) {
      return compactLocationLabel(bracketMatch[1]);
    }
  }
  return '';
}

function compactLocationLabel(value) {
  const cleaned = String(value || '').replace(/\*\*/gu, '').trim();
  if (!cleaned) return '';
  const parts = cleaned.split(/\s*[·・]\s*/u).filter(Boolean);
  const compact = parts.length > 2 ? parts.slice(-2).join(' · ') : cleaned;
  return compact.length > 20 ? `${compact.slice(0, 19)}…` : compact;
}

function syncHeaderHexPortrait(hexEl, characterCard, documentObject) {
  if (!hexEl) return;
  const portraitUrl = getCharacterPortraitUrl(characterCard);
  hexEl.classList?.toggle?.('has-portrait', Boolean(portraitUrl));
  const existing = hexEl.querySelector?.('.reader-card-hex-img');
  if (portraitUrl) {
    if (existing) {
      existing.src = portraitUrl;
      return;
    }
    if (typeof documentObject?.createElement === 'function' && typeof hexEl.append === 'function') {
      const img = documentObject.createElement('img');
      img.className = 'reader-card-hex-img';
      img.src = portraitUrl;
      img.alt = '';
      hexEl.append(img);
    }
    return;
  }
  existing?.remove?.();
}
