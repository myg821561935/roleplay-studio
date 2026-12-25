const ASSET_EXTENSIONS = new Set(['.png', '.charx', '.json', '.yaml', '.yml']);
const NOTE_EXTENSIONS = new Set(['.txt', '.md']);

function extOf(fileName) {
  const match = String(fileName || '').toLowerCase().match(/\.[a-z0-9]+$/);
  return match ? match[0] : '';
}

function kindText(kind) {
  return {
    'character-card': '角色卡',
    'prompt-preset': 'Prompt 预设',
    'regex-preset': 'Regex 规则',
    'prompt-module': 'Prompt 模块',
    'world-book': '世界书',
    'content-pack': '内容包',
    'plugin-manifest': '扩展清单'
  }[String(kind || '')] || '素材';
}

export function createGlobalDropImportController({
  apiRequest = async () => ({}),
  inferMimeType = () => 'application/json',
  onAfterIngest = async () => {},
  onQuickLaunch = async () => {},
  setStatus = () => {},
  humanizeApiError = (error) => error?.message || String(error),
  documentObject = globalThis.document,
  windowObject = globalThis.window
} = {}) {
  const overlayEl = documentObject.querySelector?.('[data-global-drop-overlay]') || null;
  const dialogEl = documentObject.querySelector?.('[data-batch-drop-dialog]') || null;
  let dragDepth = 0;
  let bound = false;
  let stagedBatch = null;
  let playbookNote = '';
  let busy = false;

  function hasFileTransfer(event) {
    const types = Array.from(event?.dataTransfer?.types || []);
    return types.includes('Files');
  }

  function showOverlay(active) {
    if (!overlayEl) return;
    overlayEl.classList.toggle('is-hidden', !active);
    overlayEl.setAttribute('aria-hidden', String(!active));
  }

  async function handleDroppedFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;

    const noteFiles = files.filter((file) => NOTE_EXTENSIONS.has(extOf(file.name)) && file.size <= 512 * 1024);
    const assetFiles = files.filter((file) => ASSET_EXTENSIONS.has(extOf(file.name)));

    if (noteFiles.length) {
      const texts = await Promise.all(noteFiles.map((file) => file.text().catch(() => '')));
      const combined = texts.map((t) => t.trim()).filter(Boolean).join('\n\n');
      if (combined) playbookNote = combined.slice(0, 2000);
    }

    if (!assetFiles.length) {
      if (noteFiles.length) {
        setStatus('检测到纯文本文件，请连同角色卡 PNG 或预设 JSON 一起拖入即可自动识别配方。', 'warning');
      }
      return;
    }

    setStatus(`正在上传并分析拖入的 ${assetFiles.length} 份文件...`, 'busy');
    const uploadIds = [];
    const failed = [];

    for (const file of assetFiles) {
      try {
        const mimeType = file.type || inferMimeType(file.name);
        const query = new URLSearchParams({ fileName: file.name, mimeType });
        const payload = await apiRequest(`/api/import/upload?${query}`, {
          method: 'POST',
          headers: { 'content-type': mimeType },
          rawBody: file
        });
        if (payload.upload?.uploadId) uploadIds.push(payload.upload.uploadId);
      } catch (error) {
        failed.push(`${file.name} (${humanizeApiError(error)})`);
      }
    }

    if (!uploadIds.length) {
      setStatus(`拖拽导入失败：${failed[0] || '无支持的文件格式'}`, 'error');
      return;
    }

    try {
      const batch = await apiRequest('/api/inbox/stage-batch-preview', {
        method: 'POST',
        body: { uploadIds, playbookNote }
      });
      stagedBatch = { ...batch, uploadIds, failed };
      renderDialog();
      if (dialogEl && !dialogEl.open && typeof dialogEl.showModal === 'function') {
        dialogEl.showModal();
      }
      setStatus(`已解析 ${uploadIds.length} 份文件${failed.length ? `（跳过 ${failed.length} 份不支持文件）` : ''}`, 'ok');
    } catch (error) {
      setStatus(`批量预检失败：${humanizeApiError(error)}`, 'error');
    }
  }

  async function commitBatch({ launchAfter = false } = {}) {
    if (!stagedBatch || busy) return;
    const selectedUploadIds = Array.from(dialogEl?.querySelectorAll('[data-batch-item-check]:checked') || [])
      .map((input) => input.value)
      .filter(Boolean);
    if (!selectedUploadIds.length) {
      setStatus('请至少勾选一项要入库的资产。', 'warning');
      return;
    }
    busy = true;
    renderDialog();
    setStatus(launchAfter ? '正在批量入库并准备开局...' : '正在批量入库并自动绑定游玩配方...', 'busy');
    try {
      const result = await apiRequest('/api/inbox/ingest', {
        method: 'POST',
        body: {
          uploadIds: selectedUploadIds,
          playbookNote,
          autoBindPlaybook: true
        }
      });
      if (dialogEl?.open) dialogEl.close();
      stagedBatch = null;
      await onAfterIngest(result);
      const sum = result.summary || {};
      setStatus(
        `批量热入库完成：新增 ${sum.created || 0}、升级 ${sum.updated || 0}、重复 ${sum.duplicates || 0}${sum.boundCharacterIds?.length ? '，已自动绑定游玩配方' : ''}`,
        'ok'
      );
      if (launchAfter && sum.primaryCharacterResourceId) {
        await onQuickLaunch(sum.primaryCharacterResourceId);
      }
    } catch (error) {
      setStatus(`批量入库失败：${humanizeApiError(error)}`, 'error');
    } finally {
      busy = false;
      if (stagedBatch) renderDialog();
    }
  }

  function renderDialog() {
    if (!dialogEl || !stagedBatch) return;
    const items = Array.isArray(stagedBatch.items) ? stagedBatch.items : [];
    const bundles = Array.isArray(stagedBatch.bundles) ? stagedBatch.bundles : [];
    const hasCharacter = items.some((item) => item.kind === 'character-card' && item.status !== 'blocked');

    dialogEl.innerHTML = '';
    const shell = documentObject.createElement('div');
    shell.className = 'batch-drop-shell';

    const header = documentObject.createElement('header');
    header.className = 'batch-drop-header';
    header.innerHTML = `
      <div>
        <span class="workspace-view-kicker">HOT INGEST · BATCH PAIRING</span>
        <h3>批量热入库与配方配对（${items.length} 份文件）</h3>
      </div>
    `;
    const closeBtn = documentObject.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'icon-button';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => dialogEl.close());
    header.append(closeBtn);

    const body = documentObject.createElement('div');
    body.className = 'batch-drop-body';

    if (stagedBatch.failed?.length) {
      const warn = documentObject.createElement('p');
      warn.className = 'batch-drop-warn';
      warn.textContent = `已跳过无效文件：${stagedBatch.failed.join('；')}`;
      body.append(warn);
    }

    if (bundles.length) {
      const pairBanner = documentObject.createElement('div');
      pairBanner.className = 'batch-drop-pair-banner';
      pairBanner.textContent = `🧩 已自动识别 ${bundles.length} 组「角色卡 + 配套预设/世界书」配对，入库时将先写预设再自动绑定游玩配方。`;
      body.append(pairBanner);
    }

    const list = documentObject.createElement('div');
    list.className = 'batch-drop-list';
    items.forEach((item) => {
      const row = documentObject.createElement('label');
      row.className = `batch-drop-item${item.status === 'blocked' ? ' is-blocked' : ''}`;
      const cb = documentObject.createElement('input');
      cb.type = 'checkbox';
      cb.dataset.batchItemCheck = 'true';
      cb.value = item.uploadId;
      cb.checked = item.status !== 'blocked';
      cb.disabled = item.status === 'blocked' || busy;

      const copy = documentObject.createElement('div');
      copy.className = 'batch-drop-item-copy';
      const title = documentObject.createElement('strong');
      title.textContent = `[${kindText(item.kind)}] ${item.title || item.fileName}`;
      const sub = documentObject.createElement('small');
      const notes = [item.fileName];
      if (item.status === 'upgrade') notes.push('⬆️ 识别为既有系列新版本');
      if (item.recommendedModel) notes.push(`推荐 ${item.recommendedModel}`);
      if (item.securityRequired) notes.push('含外联特征（保持沙箱隔离）');
      sub.textContent = notes.join(' · ');
      copy.append(title, sub);
      row.append(cb, copy);
      list.append(row);
    });

    const noteField = documentObject.createElement('label');
    noteField.className = 'batch-drop-note-field';
    const noteLabel = documentObject.createElement('span');
    noteLabel.textContent = 'Discord 发卡帖说明（可选，入库时自动提取推荐模型、预设名与原文链接）';
    const noteInput = documentObject.createElement('textarea');
    noteInput.rows = 3;
    noteInput.className = 'form-input';
    noteInput.value = playbookNote;
    noteInput.placeholder = '如果刚才一并拖入了 .txt 笔记已自动填入；也可以直接在这里粘贴发卡帖说明...';
    noteInput.addEventListener('input', () => { playbookNote = noteInput.value; });
    noteField.append(noteLabel, noteInput);

    body.append(list, noteField);

    const footer = documentObject.createElement('footer');
    footer.className = 'batch-drop-footer';
    const cancelBtn = documentObject.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'ghost-button';
    cancelBtn.textContent = '取消';
    cancelBtn.disabled = busy;
    cancelBtn.addEventListener('click', () => dialogEl.close());

    const commitBtn = documentObject.createElement('button');
    commitBtn.type = 'button';
    commitBtn.className = hasCharacter ? 'ghost-button' : 'primary-button';
    commitBtn.textContent = '⚡ 一键入库并绑定配方';
    commitBtn.disabled = busy;
    commitBtn.addEventListener('click', () => commitBatch({ launchAfter: false }));

    footer.append(cancelBtn, commitBtn);
    if (hasCharacter) {
      const launchBtn = documentObject.createElement('button');
      launchBtn.type = 'button';
      launchBtn.className = 'primary-button';
      launchBtn.textContent = '🚀 入库并立即开启新卷';
      launchBtn.disabled = busy;
      launchBtn.addEventListener('click', () => commitBatch({ launchAfter: true }));
      footer.append(launchBtn);
    }

    shell.append(header, body, footer);
    dialogEl.append(shell);
  }

  function bindEvents() {
    if (bound || !windowObject?.addEventListener) return;
    bound = true;

    windowObject.addEventListener('dragenter', (event) => {
      if (!hasFileTransfer(event)) return;
      event.preventDefault();
      dragDepth += 1;
      showOverlay(true);
    });

    windowObject.addEventListener('dragover', (event) => {
      if (!hasFileTransfer(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    });

    windowObject.addEventListener('dragleave', (event) => {
      if (!hasFileTransfer(event)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) showOverlay(false);
    });

    windowObject.addEventListener('drop', (event) => {
      if (!hasFileTransfer(event)) return;
      event.preventDefault();
      dragDepth = 0;
      showOverlay(false);
      handleDroppedFiles(event.dataTransfer?.files);
    });
  }

  return {
    bindEvents,
    handleDroppedFiles
  };
}
