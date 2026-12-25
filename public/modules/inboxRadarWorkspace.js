function kindLabel(kind) {
  return {
    'character-card': '角色卡',
    character: '角色卡',
    'prompt-preset': 'Prompt 预设',
    'regex-preset': 'Regex 规则',
    'prompt-module': 'Prompt 模块',
    'world-book': '世界书',
    worldbook: '世界书',
    'content-pack': '内容包',
    'plugin-manifest': '扩展清单'
  }[String(kind || '')] || '素材';
}

function statusPillInfo(status) {
  if (status === 'upgrade') return { label: '⬆️ 可升级版本', cls: 'is-upgrade' };
  if (status === 'imported') return { label: '✓ 已入库', cls: 'is-imported' };
  if (status === 'dismissed') return { label: '已忽略', cls: 'is-dismissed' };
  if (status === 'blocked') return { label: '需审核/阻断', cls: 'is-blocked' };
  return { label: '🆕 新发现', cls: 'is-new' };
}

function formatSize(bytes) {
  const num = Number(bytes || 0);
  if (num >= 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(1)} MB`;
  if (num >= 1024) return `${Math.round(num / 1024)} KB`;
  return `${num} B`;
}

function formatRelativeDate(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function createInboxRadarWorkspaceController({
  root,
  apiRequest = async () => ({}),
  onAfterIngest = async () => {},
  onQuickLaunch = async () => {},
  setStatus = () => {},
  humanizeApiError = (error) => error?.message || String(error),
  documentObject = globalThis.document
} = {}) {
  const workspaceEl = root?.querySelector?.('[data-inbox-workspace]') || null;
  let lastScan = null;
  let includeImported = false;
  let busy = false;
  let playbookNote = '';

  function syncBadges(summary = {}) {
    const count = Number(summary.actionableCount || 0);
    const label = count > 99 ? '99+' : String(count);
    [
      documentObject.querySelector('[data-inbox-topbar-badge]'),
      documentObject.querySelector('[data-inbox-tab-badge]')
    ].forEach((badge) => {
      if (!badge) return;
      badge.textContent = label;
      badge.classList.toggle('is-hidden', count <= 0);
    });
  }

  async function scan({ silent = false, forceIncludeImported } = {}) {
    if (forceIncludeImported !== undefined) includeImported = Boolean(forceIncludeImported);
    if (!silent) setStatus('正在扫描本地收件箱...');
    try {
      const query = includeImported ? '?includeImported=1' : '';
      const payload = await apiRequest(`/api/inbox/scan${query}`);
      lastScan = payload;
      syncBadges(payload.summary);
      render();
      if (!silent) {
        const actionable = Number(payload.summary?.actionableCount || 0);
        setStatus(
          payload.available
            ? (actionable ? `收件箱发现 ${actionable} 项待入库新资产` : '收件箱扫描完成，暂无待处理新资产')
            : `收件箱目录不可用：${payload.reason || '请检查路径'}`,
          payload.available ? 'ok' : 'warning'
        );
      }
      return payload;
    } catch (error) {
      if (!silent) setStatus(`收件箱扫描失败：${humanizeApiError(error)}`, 'error');
      return null;
    }
  }

  async function updateWatchDir(watchDir) {
    if (busy) return;
    busy = true;
    render();
    try {
      const payload = await apiRequest('/api/inbox/config', {
        method: 'PUT',
        body: { watchDir }
      });
      lastScan = payload;
      syncBadges(payload.summary);
      setStatus(`已切换扫描目录：${payload.config?.watchDir || watchDir}`, 'ok');
    } catch (error) {
      setStatus(`目录设置失败：${humanizeApiError(error)}`, 'error');
    } finally {
      busy = false;
      render();
    }
  }

  async function ingestFiles(fileNames = [], { launchAfter = false, note = playbookNote } = {}) {
    const cleanFiles = [...new Set(fileNames.map(String).filter(Boolean))];
    if (!cleanFiles.length || busy) return null;
    busy = true;
    render();
    setStatus(launchAfter ? '正在成套入库并准备开局...' : `正在入库 ${cleanFiles.length} 份资产并绑定游玩配方...`);
    try {
      const result = await apiRequest('/api/inbox/ingest', {
        method: 'POST',
        body: {
          fileNames: cleanFiles,
          playbookNote: String(note || '').trim(),
          autoBindPlaybook: true
        }
      });
      await onAfterIngest(result);
      await scan({ silent: true });
      const sum = result.summary || {};
      const msg = `入库完成：新增 ${sum.created || 0}、升级 ${sum.updated || 0}、重复 ${sum.duplicates || 0}${sum.boundCharacterIds?.length ? '，已自动绑定游玩配方' : ''}`;
      setStatus(msg, 'ok');
      if (launchAfter && sum.primaryCharacterResourceId) {
        await onQuickLaunch(sum.primaryCharacterResourceId);
      }
      return result;
    } catch (error) {
      setStatus(`入库失败：${humanizeApiError(error)}`, 'error');
      return null;
    } finally {
      busy = false;
      render();
    }
  }

  async function dismissKeys(keys = [], { clearAll = false, restoreKeys = [] } = {}) {
    if (busy) return;
    busy = true;
    render();
    try {
      const payload = await apiRequest('/api/inbox/dismiss', {
        method: 'POST',
        body: { keys, restoreKeys, clearAll }
      });
      lastScan = payload;
      syncBadges(payload.summary);
      setStatus(clearAll ? '已恢复全部忽略项' : '已从收件箱忽略选中项', 'ok');
    } catch (error) {
      setStatus(`操作失败：${humanizeApiError(error)}`, 'error');
    } finally {
      busy = false;
      render();
    }
  }

  function render() {
    if (!workspaceEl) return;
    workspaceEl.innerHTML = '';

    const data = lastScan || {
      config: { watchDir: '~/Downloads', resolvedDir: '' },
      available: true,
      summary: { actionableCount: 0, newCount: 0, upgradeCount: 0, bundleCount: 0, importedCount: 0, dismissedCount: 0 },
      bundles: [],
      unbundledItems: [],
      items: []
    };

    const toolbar = documentObject.createElement('section');
    toolbar.className = 'inbox-radar-toolbar';

    const dirForm = documentObject.createElement('form');
    dirForm.className = 'inbox-dir-form';
    const dirLabel = documentObject.createElement('label');
    dirLabel.className = 'inbox-dir-field';
    const dirSpan = documentObject.createElement('span');
    dirSpan.textContent = '监听目录';
    const dirInput = documentObject.createElement('input');
    dirInput.type = 'text';
    dirInput.value = data.config?.watchDir || '~/Downloads';
    dirInput.placeholder = '~/Downloads 或自定义绝对路径';
    dirLabel.append(dirSpan, dirInput);

    const applyDirBtn = documentObject.createElement('button');
    applyDirBtn.type = 'submit';
    applyDirBtn.className = 'asset-secondary-button';
    applyDirBtn.textContent = '切换并扫描';
    applyDirBtn.disabled = busy;
    dirForm.append(dirLabel, applyDirBtn);
    dirForm.addEventListener('submit', (event) => {
      event.preventDefault();
      updateWatchDir(dirInput.value);
    });

    const controls = documentObject.createElement('div');
    controls.className = 'inbox-toolbar-actions';

    const rescanBtn = documentObject.createElement('button');
    rescanBtn.type = 'button';
    rescanBtn.className = 'asset-secondary-button';
    rescanBtn.textContent = busy ? '处理中...' : '重新扫描';
    rescanBtn.disabled = busy;
    rescanBtn.addEventListener('click', () => scan({ silent: false }));

    const toggleLabel = documentObject.createElement('label');
    toggleLabel.className = 'inbox-toggle-check';
    const toggleCb = documentObject.createElement('input');
    toggleCb.type = 'checkbox';
    toggleCb.checked = includeImported;
    toggleCb.addEventListener('change', () => scan({ silent: true, forceIncludeImported: toggleCb.checked }));
    const toggleText = documentObject.createElement('span');
    toggleText.textContent = `显示已入库/已忽略 (${Number(data.summary?.importedCount || 0) + Number(data.summary?.dismissedCount || 0)})`;
    toggleLabel.append(toggleCb, toggleText);

    controls.append(rescanBtn, toggleLabel);

    if (Number(data.summary?.dismissedCount || 0) > 0) {
      const restoreBtn = documentObject.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.className = 'asset-secondary-button';
      restoreBtn.textContent = '恢复已忽略';
      restoreBtn.disabled = busy;
      restoreBtn.addEventListener('click', () => dismissKeys([], { clearAll: true }));
      controls.append(restoreBtn);
    }

    const actionableItems = (data.bundles || []).flatMap((b) => [b.character, ...(b.companions || [])])
      .concat(data.unbundledItems || []);
    const allActionableFiles = [...new Set(actionableItems.map((i) => i.fileName).filter(Boolean))];
    if (allActionableFiles.length > 0) {
      const ingestAllBtn = documentObject.createElement('button');
      ingestAllBtn.type = 'button';
      ingestAllBtn.className = 'asset-primary-button';
      ingestAllBtn.textContent = `⚡ 一键入库全部新发现 (${allActionableFiles.length})`;
      ingestAllBtn.disabled = busy;
      ingestAllBtn.addEventListener('click', () => ingestFiles(allActionableFiles));
      controls.append(ingestAllBtn);
    }

    toolbar.append(dirForm, controls);

    const summaryBar = documentObject.createElement('div');
    summaryBar.className = 'inbox-summary-strip';
    summaryBar.innerHTML = `
      <span>📁 <b>${escapeHtml(data.config?.resolvedDir || data.config?.watchDir || '~/Downloads')}</b></span>
      <span>🆕 新发现 <b>${Number(data.summary?.newCount || 0)}</b></span>
      <span>⬆️ 版本升级 <b>${Number(data.summary?.upgradeCount || 0)}</b></span>
      <span>🧩 智能套组 <b>${Number(data.summary?.bundleCount || 0)}</b></span>
      <span>✓ 已入库 <b>${Number(data.summary?.importedCount || 0)}</b></span>
    `;

    const noteDetails = documentObject.createElement('details');
    noteDetails.className = 'inbox-playbook-note-panel';
    const noteSummary = documentObject.createElement('summary');
    noteSummary.textContent = '可选：粘贴 Discord 发卡帖原文（成套入库时自动补充识别推荐模型与预设）';
    const noteArea = documentObject.createElement('textarea');
    noteArea.rows = 3;
    noteArea.className = 'form-input';
    noteArea.placeholder = '例如：推荐预设《暗夜长卷》或《纯白破限》，推荐模型 Gemini 3.1 / Claude 3.7...';
    noteArea.value = playbookNote;
    noteArea.addEventListener('input', () => { playbookNote = noteArea.value; });
    noteDetails.append(noteSummary, noteArea);

    workspaceEl.append(toolbar, summaryBar, noteDetails);

    if (!data.available) {
      const empty = documentObject.createElement('div');
      empty.className = 'inbox-empty-state';
      empty.innerHTML = `<strong>无法读取目录</strong><p>${escapeHtml(data.reason || '请填写正确的本机下载目录路径，例如 ~/Downloads')}</p>`;
      workspaceEl.append(empty);
      return;
    }

    const bundles = Array.isArray(data.bundles) ? data.bundles : [];
    const unbundled = Array.isArray(data.unbundledItems) ? data.unbundledItems : [];
    const historyItems = includeImported
      ? (data.items || []).filter((item) => item.status === 'imported' || item.status === 'dismissed' || item.status === 'blocked')
      : [];

    if (!bundles.length && !unbundled.length && !historyItems.length) {
      const empty = documentObject.createElement('div');
      empty.className = 'inbox-empty-state';
      empty.innerHTML = `
        <strong>${Number(data.summary?.importedCount || 0) ? '下载目录中的角色卡与预设已全部入库' : '暂未在下载目录发现新的角色卡、世界书或预设'}</strong>
        <p>把角色卡 PNG / CharX、世界书或预设 JSON 下载到 <code>${escapeHtml(data.config?.watchDir || '~/Downloads')}</code> 后点击「重新扫描」，也可以直接把文件拖进「灵枢」任意页面触发批量热入库。</p>
      `;
      workspaceEl.append(empty);
      return;
    }

    if (bundles.length) {
      const section = documentObject.createElement('section');
      section.className = 'inbox-section';
      const heading = documentObject.createElement('h3');
      heading.className = 'inbox-section-title';
      heading.textContent = `智能配对组合包（${bundles.length}）`;
      const grid = documentObject.createElement('div');
      grid.className = 'inbox-bundles-grid';
      bundles.forEach((bundle) => grid.append(createBundleCard(bundle)));
      section.append(heading, grid);
      workspaceEl.append(section);
    }

    if (unbundled.length) {
      const section = documentObject.createElement('section');
      section.className = 'inbox-section';
      const heading = documentObject.createElement('h3');
      heading.className = 'inbox-section-title';
      heading.textContent = `待入库独立资产（${unbundled.length}）`;
      const grid = documentObject.createElement('div');
      grid.className = 'inbox-items-grid';
      unbundled.forEach((item) => grid.append(createStandaloneItemCard(item)));
      section.append(heading, grid);
      workspaceEl.append(section);
    }

    if (historyItems.length) {
      const section = documentObject.createElement('section');
      section.className = 'inbox-section';
      const heading = documentObject.createElement('h3');
      heading.className = 'inbox-section-title';
      heading.textContent = `已入库 / 已忽略历史项（${historyItems.length}）`;
      const grid = documentObject.createElement('div');
      grid.className = 'inbox-items-grid';
      historyItems.forEach((item) => grid.append(createStandaloneItemCard(item)));
      section.append(heading, grid);
      workspaceEl.append(section);
    }
  }

  function createBundleCard(bundle) {
    const char = bundle.character || {};
    const status = statusPillInfo(char.status);
    const card = documentObject.createElement('article');
    card.className = `inbox-bundle-card${bundle.isUpgrade ? ' is-upgrade' : ''}`;

    const top = documentObject.createElement('div');
    top.className = 'inbox-bundle-top';

    const thumb = documentObject.createElement('div');
    thumb.className = 'inbox-bundle-thumb';
    if (char.thumbnailUrl) {
      const img = documentObject.createElement('img');
      img.src = char.thumbnailUrl;
      img.alt = char.title || '';
      img.loading = 'lazy';
      thumb.append(img);
    } else {
      thumb.textContent = (char.title || '卡').slice(0, 1);
    }

    const info = documentObject.createElement('div');
    info.className = 'inbox-bundle-info';
    const titleRow = documentObject.createElement('div');
    titleRow.className = 'inbox-bundle-title-row';
    const h4 = documentObject.createElement('h4');
    h4.textContent = char.title || char.fileName || '未命名角色卡';
    const pill = documentObject.createElement('span');
    pill.className = `inbox-status-pill ${status.cls}`;
    pill.textContent = status.label;
    titleRow.append(h4, pill);

    const meta = documentObject.createElement('p');
    meta.className = 'inbox-bundle-meta';
    const parts = [char.fileName, formatSize(char.size), formatRelativeDate(char.modifiedAt)];
    if (char.worldBookCount) parts.push(`${char.worldBookCount} 条内置世界书`);
    if (char.recommendedModel) parts.push(`推荐 ${char.recommendedModel}`);
    meta.textContent = parts.filter(Boolean).join(' · ');

    info.append(titleRow, meta);
    if (Array.isArray(bundle.reasons) && bundle.reasons.length) {
      const reasons = documentObject.createElement('div');
      reasons.className = 'inbox-reason-tags';
      bundle.reasons.forEach((reason) => {
        const tag = documentObject.createElement('span');
        tag.className = 'inbox-reason-tag';
        tag.textContent = reason;
        reasons.append(tag);
      });
      info.append(reasons);
    }

    top.append(thumb, info);
    card.append(top);

    const companions = Array.isArray(bundle.companions) ? bundle.companions : [];
    const companionCheckboxes = [];
    if (companions.length || bundle.matchedLibraryPrompts?.length || bundle.missingPresetNames?.length) {
      const listBox = documentObject.createElement('div');
      listBox.className = 'inbox-bundle-companions';

      companions.forEach((comp) => {
        const row = documentObject.createElement('label');
        row.className = 'inbox-companion-row';
        const cb = documentObject.createElement('input');
        cb.type = 'checkbox';
        cb.checked = comp.autoSelect !== undefined ? Boolean(comp.autoSelect) : true;
        cb.value = comp.fileName;
        companionCheckboxes.push(cb);
        const label = documentObject.createElement('span');
        label.innerHTML = `<strong>[${escapeHtml(kindLabel(comp.kind))}] ${escapeHtml(comp.title || comp.fileName)}</strong><small>${escapeHtml(comp.matchReason || comp.fileName)}</small>`;
        row.append(cb, label);
        listBox.append(row);
      });

      if (bundle.matchedLibraryPrompts?.length) {
        const libNote = documentObject.createElement('div');
        libNote.className = 'inbox-library-hit-note';
        libNote.textContent = `✓ 本地库已命中推荐预设（入库自动挂载）：${bundle.matchedLibraryPrompts.map((p) => p.title).join('、')}`;
        listBox.append(libNote);
      }
      if (bundle.missingPresetNames?.length) {
        const missNote = documentObject.createElement('div');
        missNote.className = 'inbox-library-miss-note';
        missNote.textContent = `待补充预设：${bundle.missingPresetNames.join('、')}`;
        listBox.append(missNote);
      }
      card.append(listBox);
    }

    const actions = documentObject.createElement('div');
    actions.className = 'inbox-bundle-actions';

    const getSelectedFiles = () => [
      char.fileName,
      ...companionCheckboxes.filter((cb) => cb.checked).map((cb) => cb.value)
    ].filter(Boolean);

    const ingestBtn = documentObject.createElement('button');
    ingestBtn.type = 'button';
    ingestBtn.className = 'asset-secondary-button';
    ingestBtn.textContent = bundle.isUpgrade ? '⬆️ 升级版本并继承配方' : '⚡ 成套入库并绑定';
    ingestBtn.disabled = busy;
    ingestBtn.addEventListener('click', () => ingestFiles(getSelectedFiles()));

    const launchBtn = documentObject.createElement('button');
    launchBtn.type = 'button';
    launchBtn.className = 'asset-primary-button';
    launchBtn.textContent = '🚀 入库并直接开局';
    launchBtn.disabled = busy;
    launchBtn.addEventListener('click', () => ingestFiles(getSelectedFiles(), { launchAfter: true }));

    const dismissBtn = documentObject.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'asset-secondary-button';
    dismissBtn.textContent = '忽略';
    dismissBtn.disabled = busy;
    dismissBtn.addEventListener('click', () => dismissKeys([char.dismissKey, ...companionCheckboxes.map((_, idx) => companions[idx]?.dismissKey)].filter(Boolean)));

    actions.append(ingestBtn, launchBtn, dismissBtn);
    card.append(actions);
    return card;
  }

  function createStandaloneItemCard(item) {
    const status = statusPillInfo(item.status);
    const card = documentObject.createElement('article');
    card.className = 'inbox-item-card';

    const head = documentObject.createElement('div');
    head.className = 'inbox-item-head';
    const title = documentObject.createElement('strong');
    title.textContent = item.title || item.fileName;
    const pill = documentObject.createElement('span');
    pill.className = `inbox-status-pill ${status.cls}`;
    pill.textContent = status.label;
    head.append(title, pill);

    const meta = documentObject.createElement('p');
    meta.className = 'inbox-item-meta';
    meta.textContent = [kindLabel(item.kind), item.fileName, formatSize(item.size), formatRelativeDate(item.modifiedAt)].filter(Boolean).join(' · ');

    const actions = documentObject.createElement('div');
    actions.className = 'inbox-item-actions';

    if (item.status === 'dismissed') {
      const restoreBtn = documentObject.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.className = 'asset-secondary-button';
      restoreBtn.textContent = '恢复关注';
      restoreBtn.disabled = busy;
      restoreBtn.addEventListener('click', () => dismissKeys([], { restoreKeys: [item.dismissKey] }));
      actions.append(restoreBtn);
    } else if (item.status !== 'blocked') {
      const ingestBtn = documentObject.createElement('button');
      ingestBtn.type = 'button';
      ingestBtn.className = 'asset-secondary-button';
      ingestBtn.textContent = item.status === 'imported' ? '重新入库/核对' : item.status === 'upgrade' ? '⬆️ 升级入库' : '⚡ 一键入库';
      ingestBtn.disabled = busy;
      ingestBtn.addEventListener('click', () => ingestFiles([item.fileName]));
      actions.append(ingestBtn);

      if (item.kind === 'character-card' || item.kind === 'character') {
        const launchBtn = documentObject.createElement('button');
        launchBtn.type = 'button';
        launchBtn.className = 'asset-primary-button';
        launchBtn.textContent = '🚀 入库并直接开局';
        launchBtn.disabled = busy;
        launchBtn.addEventListener('click', () => ingestFiles([item.fileName], { launchAfter: true }));
        actions.append(launchBtn);
      }

      if (item.status !== 'imported') {
        const dismissBtn = documentObject.createElement('button');
        dismissBtn.type = 'button';
        dismissBtn.className = 'asset-secondary-button';
        dismissBtn.textContent = '忽略';
        dismissBtn.disabled = busy;
        dismissBtn.addEventListener('click', () => dismissKeys([item.dismissKey]));
        actions.append(dismissBtn);
      }
    }

    card.append(head, meta, actions);
    return card;
  }

  return {
    render,
    scan,
    syncBadges
  };
}

function escapeHtml(value) {
  return String(value || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
