import { readSseResponse } from './streamingTransport.js';
import { parseSseEvent } from './sseProtocol.js';
import { renderNarrativeMarkdown } from './narrativeText.js';
import { buildSpeakerPortraitMap } from './characterPresentation.js';
import { renderStreamingAgentPulse, markAgentPulseStreaming } from './agentPulseView.js';

export function createBackgroundStreamReconnectController({
  state = {},
  els = {},
  apiRequest = async () => ({}),
  fetchImpl = globalThis.fetch,
  getCurrentSessionId = () => 'main',
  replaceSession = () => state.session,
  renderMessages = () => {},
  refreshInspector = () => {},
  setStreamingState = () => {},
  setStatus = () => {},
  documentObject = globalThis.document
} = {}) {
  let bound = false;
  let activeRunId = '';
  let reconnectAbort = null;
  let lastProbedSessionId = '';

  function createPreviewNode() {
    if (!els.messages || typeof documentObject?.createElement !== 'function') return null;
    const article = documentObject.createElement('article');
    article.className = 'message assistant is-streaming';
    article.setAttribute('data-background-reconnect', '');
    const meta = documentObject.createElement('div');
    meta.className = 'message-meta';
    const roleText = documentObject.createElement('span');
    roleText.className = 'message-role';
    roleText.textContent = '旁白 · 后台续生中';
    meta.append(roleText);
    const body = documentObject.createElement('div');
    body.className = 'message-content';
    article.append(meta, body);
    els.messages.append?.(article);
    return { node: article, contentNode: body, content: '' };
  }

  async function probeAndReconnect(sessionId = getCurrentSessionId()) {
    const cleanSessionId = String(sessionId || '').trim();
    if (!cleanSessionId || state.chatStreaming) return false;
    lastProbedSessionId = cleanSessionId;

    let status;
    try {
      status = await apiRequest(`/api/chat/active?sessionId=${encodeURIComponent(cleanSessionId)}`);
    } catch {
      return false;
    }
    if (!status?.active || !status.runId || status.runId === activeRunId) return false;
    if (String(getCurrentSessionId() || '') !== cleanSessionId || state.chatStreaming) return false;

    activeRunId = status.runId;
    reconnectAbort?.abort?.();
    const controller = new AbortController();
    reconnectAbort = controller;
    let preview = null;
    let committed = false;

    try {
      setStreamingState(true, '🔄 已恢复后台续生中的回复…');
      const response = await fetchImpl(`/api/chat/active/events?sessionId=${encodeURIComponent(cleanSessionId)}&runId=${encodeURIComponent(status.runId)}`, {
        method: 'GET',
        signal: controller.signal
      });
      if (!response?.ok || controller.signal.aborted || reconnectAbort !== controller) return false;

      preview = createPreviewNode();
      await readSseResponse(response, (rawEvent) => {
        if (controller.signal.aborted || reconnectAbort !== controller || getCurrentSessionId() !== cleanSessionId) return;
        const parsed = parseSseEvent(rawEvent);
        if (!parsed) return;
        const { event, data } = parsed;
        if (event === 'error') {
          setStatus(els.appStatus, data?.error === 'GENERATION_ABORTED' ? '后台生成已停止' : '后台生成中断，请重试', 'error');
        } else if (event === 'trace' && preview) {
          renderStreamingAgentPulse(preview, data, documentObject);
        } else if (event === 'token' && preview) {
          markAgentPulseStreaming(preview);
          preview.content += String(data?.content || '');
          preview.contentNode.innerHTML = renderNarrativeMarkdown(preview.content, {
            role: 'assistant',
            portraitBySpeaker: buildSpeakerPortraitMap(state.config)
          });
          if (els.messages) els.messages.scrollTop = els.messages.scrollHeight;
        } else if (event === 'turn' && data?.session) {
          replaceSession(data.session, { fallback: state.session, expectedSessionId: cleanSessionId });
          committed = true;
          renderMessages();
          refreshInspector();
        } else if (event === 'done' && data?.session) {
          replaceSession(data.session, { fallback: state.session, expectedSessionId: cleanSessionId });
          if (!committed) renderMessages();
          refreshInspector();
          setStatus(els.appStatus, '后台续生已完成并同步', 'ok');
        }
      });
      return true;
    } catch {
      return false;
    } finally {
      preview?.node?.remove?.();
      if (reconnectAbort === controller) {
        reconnectAbort = null;
        activeRunId = '';
        setStreamingState(false);
      }
    }
  }

  async function requestServerAbort() {
    const runId = activeRunId;
    if (reconnectAbort) {
      reconnectAbort.abort();
      reconnectAbort = null;
      activeRunId = '';
      setStreamingState(false);
    }
    const sessionId = String(getCurrentSessionId() || 'main');
    try {
      return await apiRequest('/api/chat/abort', {
        method: 'POST',
        body: { sessionId, ...(runId ? { runId } : {}) }
      });
    } catch {
      return null;
    }
  }

  function bind() {
    if (bound) return;
    bound = true;
    documentObject?.addEventListener?.('visibilitychange', () => {
      if (documentObject.visibilityState === 'visible') {
        void probeAndReconnect();
      }
    });
    setTimeout(() => { void probeAndReconnect(); }, 250);
  }

  function sync() {
    const current = String(getCurrentSessionId() || '');
    if (current && current !== lastProbedSessionId && !state.chatStreaming) {
      void probeAndReconnect(current);
    }
  }

  return {
    bind,
    sync,
    probeAndReconnect,
    requestServerAbort
  };
}
