/**
 * 旁路轻量 LLM 自动剧情提词器客户端（Sidecar Suggester）。
 * 主模型漏写选项或只命中本地通用模板时，异步无阻塞拉取具象化三档选项（稳健/博弈/高危）。
 */
export function createActionSuggesterClient({
  state = {},
  els = {},
  apiRequest = async () => ({}),
  getActiveSessionId = () => state.session?.id || 'main',
  replaceSession = () => state.session,
  renderMessages = () => {},
  setStatus = () => {},
  humanizeApiError = (error) => error?.message || String(error),
  documentObject = globalThis.document
} = {}) {
  const inFlightIds = new Set();
  let eventsBound = false;

  function shouldAutoSuggest(message, session = state.session) {
    if (!message || message.role !== 'assistant' || message.aborted || message.contextExcluded) return false;
    if (session?.settings?.agentEnhancements?.actionSuggestions === false) return false;
    const source = String(message.recommendedActionPresentation?.source || '').trim();
    const hasActions = Array.isArray(message.recommendedActions) && message.recommendedActions.length >= 2;
    if (['community-choice-block', 'model-recommended-actions', 'llm-action-suggester'].includes(source) && hasActions) {
      return false;
    }
    if (hasActions && source === 'grounded-decision-fallback') return true;
    if (!hasActions) {
      const messages = Array.isArray(session?.messages) ? session.messages : [];
      const hasJourneySetup = messages.some((m) => m?.role === 'user' && /^\s*\[\s*(?:开局|命途)设定\s*[：:]/u.test(String(m.content || '')));
      return session?.settings?.promptExecutionMode !== 'faithful' || hasJourneySetup;
    }
    return false;
  }

  function setButtonLoading(messageId, loading) {
    const buttons = els.messages?.querySelectorAll?.(`[data-suggest-actions="${messageId}"]`);
    buttons?.forEach?.((btn) => {
      btn.disabled = loading;
      btn.textContent = loading ? '✨ 推演中…' : '✨ 换一批';
      btn.setAttribute?.('aria-busy', String(loading));
    });
  }

  async function suggestForMessage(messageId, { force = false, silent = false } = {}) {
    const safeId = String(messageId || '').trim();
    if (!safeId || inFlightIds.has(safeId)) return null;
    const requestSessionId = String(getActiveSessionId() || 'main');
    inFlightIds.add(safeId);
    setButtonLoading(safeId, true);
    if (!silent) setStatus(els.sessionStatus, '正在结合本幕细节推演新选项…', 'busy');
    try {
      const payload = await apiRequest(`/api/messages/${encodeURIComponent(safeId)}/suggest-actions`, {
        method: 'POST',
        body: { sessionId: requestSessionId, force }
      });
      if (String(getActiveSessionId() || 'main') !== requestSessionId) return null;
      if (payload?.suggested && payload?.session && !state.chatStreaming) {
        const draftValue = els.chatInput ? els.chatInput.value : null;
        replaceSession(payload.session, {
          fallback: state.session,
          expectedSessionId: requestSessionId
        });
        renderMessages();
        if (els.chatInput && draftValue !== null && els.chatInput.value !== draftValue) {
          els.chatInput.value = draftValue;
        }
        if (!silent) setStatus(els.appStatus, '✨ 已结合本幕细节推演新选项', 'ok');
      } else if (!silent && payload?.suggested === false) {
        setStatus(els.sessionStatus, '未产出更优选项，已保留当前建议', 'ok');
      }
      return payload;
    } catch (error) {
      if (!silent) setStatus(els.sessionStatus, `推演失败：${humanizeApiError(error)}`, 'error');
      return null;
    } finally {
      inFlightIds.delete(safeId);
      setButtonLoading(safeId, false);
    }
  }

  function maybeAutoSuggestLatest() {
    const session = state.session;
    const messages = Array.isArray(session?.messages) ? session.messages : [];
    const latestAssistant = [...messages].reverse().find((item) => item?.role === 'assistant');
    if (!latestAssistant?.id || !shouldAutoSuggest(latestAssistant, session)) return;
    void suggestForMessage(latestAssistant.id, { force: false, silent: true });
  }

  function bindEvents() {
    if (eventsBound) return;
    eventsBound = true;
    const host = els.messages || documentObject;
    host?.addEventListener?.('click', (event) => {
      const trigger = event.target?.closest?.('[data-suggest-actions]');
      if (!trigger) return;
      const messageId = trigger.dataset?.suggestActions;
      if (!messageId) return;
      void suggestForMessage(messageId, { force: true, silent: false });
    });
  }

  return {
    bindEvents,
    maybeAutoSuggestLatest,
    shouldAutoSuggest,
    suggestForMessage
  };
}
