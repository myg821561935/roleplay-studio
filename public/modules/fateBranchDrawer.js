import { renderTimelineTopologyCanvas } from './storyTopologyCanvas.js';
import { humanizeApiError } from './utils.js';

export function extractChapterAnchors(messages = []) {
  const list = Array.isArray(messages) ? messages : [];
  const anchors = [];
  let turn = 0;

  list.forEach((msg, messageIndex) => {
    if (!msg || msg.role !== 'assistant' || msg.excluded) return;
    turn += 1;
    let label = String(msg.bookmarkLabel || '').trim();
    if (!label) {
      const content = String(msg.content || '');
      const sceneMatch = content.match(/#\s*(?:故事时间|所在地点)[^\n]*\n+(?:\*\*[^*\n]+\*\*\s*\n+)?\*\*([^*\n]+)\*\*/u);
      const bracketMatch = content.match(/^\s*【[^】\n｜|]+[｜|]([^】\n]+)】/mu);
      const speakerLoc = String(msg.speaker || '').includes('｜')
        ? String(msg.speaker || '').split(/[｜|]/u).pop()?.trim()
        : '';
      const rawLoc = sceneMatch?.[1] || bracketMatch?.[1] || speakerLoc || '';
      if (rawLoc) {
        const parts = rawLoc.replace(/\*\*/gu, '').split(/\s*[·・]\s*/u).filter(Boolean);
        label = (parts.length > 2 ? parts.slice(-2).join('·') : rawLoc).trim();
      }
    }
    if (!label) {
      const snippet = String(msg.content || '')
        .replace(/<[^>]+>/gu, ' ')
        .replace(/[#*`>【】]/gu, ' ')
        .replace(/\s+/gu, ' ')
        .trim()
        .slice(0, 14);
      label = snippet ? `${snippet}…` : `第 ${turn} 回`;
    }
    anchors.push({
      turn,
      messageIndex,
      messageId: String(msg.id || ''),
      label: label.slice(0, 18),
      bookmarked: Boolean(msg.bookmarked)
    });
  });

  return anchors;
}

export function createFateBranchDrawerController({
  state = {},
  els = {},
  apiRequest = async () => ({}),
  getCurrentSessionId = () => 'main',
  replaceSession = () => state.session,
  renderMessages = () => {},
  setStatus = () => {},
  documentObject = globalThis.document
} = {}) {
  let popoverEl = null;
  let scrubberEl = null;
  let open = false;
  let bound = false;

  function ensureElements() {
    const chatPanel = documentObject.querySelector?.('.chat-panel');
    if (!chatPanel || typeof documentObject?.createElement !== 'function') return false;
    if (!popoverEl) {
      popoverEl = documentObject.createElement('section');
      popoverEl.className = 'fate-branch-popover';
      popoverEl.hidden = true;
      popoverEl.setAttribute?.('aria-label', '平行命运分支与书签目录');
      const headerOverlay = chatPanel.querySelector?.('.chat-header-overlay');
      if (headerOverlay?.after) headerOverlay.after(popoverEl);
      else chatPanel.prepend?.(popoverEl);
    }
    if (!scrubberEl) {
      scrubberEl = documentObject.createElement('nav');
      scrubberEl.className = 'chapter-scrubber-rail';
      scrubberEl.hidden = true;
      scrubberEl.setAttribute?.('aria-label', '长卷章节刻度导航');
      chatPanel.append?.(scrubberEl);
    }
    return true;
  }

  async function switchToBranch(branchId) {
    if (!branchId) return;
    setStatus(els.sessionStatus, '正在穿梭至选定分支...', 'busy');
    try {
      const payload = await apiRequest(`/api/sessions/${encodeURIComponent(getCurrentSessionId())}/timeline/switch`, {
        method: 'POST',
        body: { branchId }
      });
      if (payload?.session) replaceSession(payload.session, { fallback: state.session });
      setOpen(false);
      renderMessages();
      setStatus(els.appStatus, '已切换至目标平行世界线', 'ok');
    } catch (error) {
      setStatus(els.sessionStatus, `分支切换失败：${humanizeApiError(error)}`, 'error');
    }
  }

  async function refreshBranchPopover() {
    if (!ensureElements() || !popoverEl || !open) return;
    popoverEl.innerHTML = '<div class="fate-branch-loading">正在读取命运分支星图...</div>';
    try {
      const payload = await apiRequest(`/api/sessions/${encodeURIComponent(getCurrentSessionId())}/timeline`);
      const branches = Array.isArray(payload?.branches) ? payload.branches : [];
      const activeBranchId = payload?.activeBranchId || 'root';
      popoverEl.innerHTML = '';

      const head = documentObject.createElement('div');
      head.className = 'fate-branch-popover-head';
      const title = documentObject.createElement('strong');
      title.textContent = `🌿 命运分岔星图（${branches.length} 条时间线）`;
      const closeBtn = documentObject.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'ghost-button compact';
      closeBtn.textContent = '收起';
      closeBtn.addEventListener?.('click', () => setOpen(false));
      head.append(title, closeBtn);

      const canvasHost = documentObject.createElement('div');
      canvasHost.className = 'fate-branch-canvas-host';
      popoverEl.append(head, canvasHost);

      if (branches.length) {
        renderTimelineTopologyCanvas({
          container: canvasHost,
          branches,
          activeBranchId,
          onSelectBranch: switchToBranch,
          documentObject
        });
      } else {
        canvasHost.innerHTML = '<div class="fate-branch-empty">当前尚无分岔支线，可在任意回复底部点击「分支」开辟平行线。</div>';
      }

      const bookmarks = extractChapterAnchors(state.session?.messages).filter((a) => a.bookmarked);
      if (bookmarks.length) {
        const bmRow = documentObject.createElement('div');
        bmRow.className = 'fate-branch-bookmarks';
        bookmarks.forEach((bm) => {
          const btn = documentObject.createElement('button');
          btn.type = 'button';
          btn.className = 'fate-bookmark-pill';
          btn.textContent = `🔖 ${bm.label}`;
          btn.addEventListener?.('click', () => {
            scrollToMessageId(bm.messageId);
            setOpen(false);
          });
          bmRow.append(btn);
        });
        popoverEl.append(bmRow);
      }
    } catch (error) {
      popoverEl.innerHTML = `<div class="fate-branch-empty">读取分支失败：${humanizeApiError(error)}</div>`;
    }
  }

  function setOpen(nextOpen) {
    open = Boolean(nextOpen);
    if (!ensureElements() || !popoverEl) return;
    popoverEl.hidden = !open;
    const btn = documentObject.getElementById?.('toggle-fate-branch-drawer');
    if (btn) {
      btn.classList?.toggle?.('active', open);
      btn.setAttribute?.('aria-expanded', String(open));
    }
    if (open) void refreshBranchPopover();
  }

  function scrollToMessageId(messageId) {
    if (!messageId || !els.messages) return;
    const articles = [...(els.messages.querySelectorAll?.('article.message.assistant') || [])];
    const anchors = extractChapterAnchors(state.session?.messages);
    const idx = anchors.findIndex((a) => a.messageId === messageId);
    const target = (idx >= 0 ? articles[idx] : null) || articles.at(-1);
    if (!target) return;
    target.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    target.classList?.add?.('is-scroll-highlighted');
    globalThis.setTimeout?.(() => target.classList?.remove?.('is-scroll-highlighted'), 1400);
  }

  function syncChapterScrubber() {
    if (!ensureElements() || !scrubberEl) return;
    const anchors = extractChapterAnchors(state.session?.messages);
    if (anchors.length < 2) {
      scrubberEl.hidden = true;
      scrubberEl.innerHTML = '';
      return;
    }
    scrubberEl.hidden = false;
    scrubberEl.innerHTML = '';
    const title = documentObject.createElement('span');
    title.className = 'chapter-scrubber-kicker';
    title.textContent = '目录';
    scrubberEl.append(title);

    anchors.forEach((anchor) => {
      const btn = documentObject.createElement('button');
      btn.type = 'button';
      btn.className = `chapter-scrubber-dot${anchor.bookmarked ? ' is-bookmarked' : ''}`;
      btn.title = `第 ${anchor.turn} 回 · ${anchor.label}`;
      btn.setAttribute?.('aria-label', `跳转至第 ${anchor.turn} 回：${anchor.label}`);

      const pip = documentObject.createElement('span');
      pip.className = 'chapter-scrubber-pip';
      const text = documentObject.createElement('span');
      text.className = 'chapter-scrubber-label';
      text.textContent = `${String(anchor.turn).padStart(2, '0')} · ${anchor.label}`;

      btn.append(pip, text);
      btn.addEventListener?.('click', () => scrollToMessageId(anchor.messageId));
      scrubberEl.append(btn);
    });
  }

  function bind() {
    if (bound) return;
    bound = true;
    ensureElements();
    documentObject.getElementById?.('toggle-fate-branch-drawer')?.addEventListener?.('click', () => {
      setOpen(!open);
    });
  }

  function sync() {
    syncChapterScrubber();
    if (open) void refreshBranchPopover();
  }

  return { bind, sync, setOpen, syncChapterScrubber };
}
