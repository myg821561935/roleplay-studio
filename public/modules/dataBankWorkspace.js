/**
 * Data Bank（三级外部资料库 RAG）前端工作台控制器。
 */
export function createDataBankWorkspaceController({
  state = {},
  els = {},
  apiRequest = async () => ({}),
  getCurrentSessionId = () => 'main',
  setStatus = () => {},
  humanizeApiError = (error) => error?.message || String(error),
  documentObject = globalThis.document
} = {}) {
  let eventsBound = false;

  function resolveStoryId() {
    return String(
      state.session?.settings?.contentPack
      || state.session?.config?.characterCard?.extensions?.assetId
      || state.config?.characterCard?.name
      || ''
    ).trim();
  }

  function resolveScopeId(scopeType) {
    if (scopeType === 'global') return '';
    if (scopeType === 'session') return String(getCurrentSessionId() || 'main');
    return resolveStoryId();
  }

  function renderDocuments() {
    if (!els.databankDocList) return;
    const docs = Array.isArray(state.databankDocuments) ? state.databankDocuments : [];
    els.databankDocList.replaceChildren();
    if (!docs.length) {
      const empty = documentObject.createElement('div');
      empty.className = 'tool-muted';
      empty.textContent = '暂无资料文档，可导入 Markdown/TXT 设定集或剧情百科。';
      els.databankDocList.append(empty);
      return;
    }

    for (const doc of docs) {
      const row = documentObject.createElement('div');
      row.className = 'databank-doc-row';
      row.dataset.docId = doc.id;

      const label = documentObject.createElement('label');
      label.className = 'tool-field-row';
      const toggle = documentObject.createElement('input');
      toggle.type = 'checkbox';
      toggle.checked = doc.enabled !== false;
      toggle.dataset.databankToggle = doc.id;
      const scopeTag = doc.scopeType === 'global' ? '全局' : doc.scopeType === 'session' ? '会话' : '剧本';
      const span = documentObject.createElement('span');
      span.textContent = `[${scopeTag}] ${doc.title} (${doc.chunkCount} 片段${doc.hasEmbeddings ? '·混合向量' : '·BM25'})`;
      label.append(toggle, span);

      const del = documentObject.createElement('button');
      del.type = 'button';
      del.className = 'ghost-button compact danger-text';
      del.dataset.databankDelete = doc.id;
      del.textContent = '删除';

      row.append(label, del);
      els.databankDocList.append(row);
    }
  }

  async function loadDocuments() {
    if (!els.databankDocList) return null;
    try {
      const params = new URLSearchParams({
        sessionId: String(getCurrentSessionId() || 'main'),
        storyId: resolveStoryId()
      });
      const payload = await apiRequest(`/api/databank/documents?${params.toString()}`);
      state.databankDocuments = Array.isArray(payload.documents) ? payload.documents : [];
      renderDocuments();
      return state.databankDocuments;
    } catch {
      return null;
    }
  }

  async function addDocument() {
    const scopeType = String(els.databankScope?.value || 'story');
    const title = String(els.databankTitle?.value || '').trim() || '未命名设定文档';
    const content = String(els.databankContent?.value || '').trim();
    if (!content) {
      setStatus(els.databankStatus, '请先输入或导入资料正文', 'error');
      return null;
    }
    setStatus(els.databankStatus, '正在切片与建立检索索引...', 'busy');
    try {
      const payload = await apiRequest('/api/databank/documents', {
        method: 'POST',
        body: { scopeType, scopeId: resolveScopeId(scopeType), title, content }
      });
      if (els.databankTitle) els.databankTitle.value = '';
      if (els.databankContent) els.databankContent.value = '';
      setStatus(els.databankStatus, `已入库「${payload.document.title}」(${payload.document.chunkCount} 切片)`, 'ok');
      await loadDocuments();
      return payload.document;
    } catch (error) {
      setStatus(els.databankStatus, `入库失败：${humanizeApiError(error)}`, 'error');
      return null;
    }
  }

  async function runSearchTest() {
    const query = String(els.databankSearchInput?.value || '').trim();
    if (!query || !els.databankSearchResults) return null;
    els.databankSearchResults.textContent = '正在检索...';
    try {
      const payload = await apiRequest('/api/databank/search', {
        method: 'POST',
        body: {
          query,
          sessionId: String(getCurrentSessionId() || 'main'),
          storyId: resolveStoryId(),
          topK: 4
        }
      });
      const hits = Array.isArray(payload.hits) ? payload.hits : [];
      if (!hits.length) {
        els.databankSearchResults.textContent = '未命中相关资料切片。';
        return payload;
      }
      els.databankSearchResults.replaceChildren();
      hits.forEach((hit) => {
        const card = documentObject.createElement('div');
        card.className = 'tool-muted';
        card.style.marginTop = '6px';
        card.textContent = `[${hit.mode}] ${hit.title}${hit.heading ? ` · ${hit.heading}` : ''} (score ${hit.score}): ${hit.content.slice(0, 140)}`;
        els.databankSearchResults.append(card);
      });
      return payload;
    } catch (error) {
      els.databankSearchResults.textContent = `检索失败：${humanizeApiError(error)}`;
      return null;
    }
  }

  function bindEvents() {
    if (eventsBound) return;
    eventsBound = true;
    els.databankAddDoc?.addEventListener('click', () => { void addDocument(); });
    els.databankSearchBtn?.addEventListener('click', () => { void runSearchTest(); });
    els.databankFileInput?.addEventListener('change', async (event) => {
      const file = event.target?.files?.[0];
      if (!file) return;
      const text = await file.text();
      if (els.databankTitle && !els.databankTitle.value.trim()) {
        els.databankTitle.value = file.name.replace(/\.[^.]+$/, '');
      }
      if (els.databankContent) els.databankContent.value = text;
    });
    els.databankDocList?.addEventListener('change', async (event) => {
      const id = event.target?.dataset?.databankToggle;
      if (!id) return;
      await apiRequest(`/api/databank/documents/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: { enabled: event.target.checked }
      });
      await loadDocuments();
    });
    els.databankDocList?.addEventListener('click', async (event) => {
      const id = event.target?.dataset?.databankDelete;
      if (!id) return;
      await apiRequest(`/api/databank/documents/${encodeURIComponent(id)}`, { method: 'DELETE', body: {} });
      await loadDocuments();
    });
  }

  return { addDocument, bindEvents, loadDocuments, renderDocuments, runSearchTest };
}
