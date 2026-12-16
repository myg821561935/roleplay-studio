const BLOCKED_PLAYBOOK_PREFIX = /^(?:推荐|搭配|使用|适用|建议|配套|作者|模型|本|此|该|任意|通用|酒馆|提示词|默认|原版|附带)?预设$/u;

export function emptyCardPlaybook() {
  return {
    recommendedModel: '',
    recommendedPresetNames: [],
    preferredPromptIds: [],
    preferredWorldBookIds: [],
    discordUrl: '',
    playNotes: ''
  };
}

export function normalizeCardPlaybook(input = {}, fallback = null) {
  const base = fallback && typeof fallback === 'object' ? normalizeRawPlaybook(fallback) : emptyCardPlaybook();
  if (!input || typeof input !== 'object' || Array.isArray(input)) return base;
  const normalized = normalizeRawPlaybook(input);
  return {
    recommendedModel: input.recommendedModel !== undefined ? normalized.recommendedModel : base.recommendedModel,
    recommendedPresetNames: input.recommendedPresetNames !== undefined ? normalized.recommendedPresetNames : base.recommendedPresetNames,
    preferredPromptIds: input.preferredPromptIds !== undefined ? normalized.preferredPromptIds : base.preferredPromptIds,
    preferredWorldBookIds: input.preferredWorldBookIds !== undefined ? normalized.preferredWorldBookIds : base.preferredWorldBookIds,
    discordUrl: input.discordUrl !== undefined ? normalized.discordUrl : base.discordUrl,
    playNotes: input.playNotes !== undefined ? normalized.playNotes : base.playNotes
  };
}

function normalizeRawPlaybook(input = {}) {
  const discordRaw = String(input.discordUrl || '').trim().slice(0, 300);
  const discordUrl = /^https?:\/\//i.test(discordRaw) ? discordRaw : '';
  return {
    recommendedModel: String(input.recommendedModel || '').trim().slice(0, 80),
    recommendedPresetNames: uniqueCleanList(input.recommendedPresetNames, 12, 48),
    preferredPromptIds: uniqueCleanList(input.preferredPromptIds, 16, 120),
    preferredWorldBookIds: uniqueCleanList(input.preferredWorldBookIds, 16, 120),
    discordUrl,
    playNotes: String(input.playNotes || '').trim().slice(0, 2000)
  };
}

export function extractPlaybookFromText(rawText = '') {
  const text = String(rawText || '').replace(/\r\n?/g, '\n').trim();
  if (!text) return emptyCardPlaybook();
  const urlMatch = text.match(/https?:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/channels\/[^\s)）>]+/i);
  return normalizeRawPlaybook({
    recommendedModel: extractModelRecommendation(text),
    recommendedPresetNames: extractPresetRecommendations(text),
    discordUrl: urlMatch ? urlMatch[0] : '',
    playNotes: text
  });
}

export function resolveEffectivePlaybook(item = {}) {
  const rawPlaybook = item?.playbook || item?.raw?.playbook;
  if (rawPlaybook && typeof rawPlaybook === 'object') {
    const normalized = normalizeRawPlaybook(rawPlaybook);
    if (hasPlaybookContent(normalized)) return normalized;
  }
  const payload = item?.payload || item?.raw?.payload || {};
  const notes = String(
    payload.creatorNotes
    || payload.creator_notes
    || payload.creatorcomment
    || payload.data?.creator_notes
    || ''
  ).trim();
  return notes ? extractPlaybookFromText(notes) : emptyCardPlaybook();
}

export function matchPlaybookPresets(playbook = {}, resources = []) {
  const normalized = normalizeRawPlaybook(playbook);
  const promptResources = (Array.isArray(resources) ? resources : []).filter((item) => (
    item && (item.kind === 'prompt' || item.kind === 'prompt-bundle' || item.resourceKind === 'prompt-bundle')
  ));
  const promptById = new Map(promptResources.map((item) => [String(item.id || ''), item]));
  const boundIds = new Set(normalized.preferredPromptIds);
  const boundPrompts = normalized.preferredPromptIds.map((id) => promptById.get(id)).filter(Boolean);

  const matchedById = new Map();
  const missingPresetNames = [];
  for (const name of normalized.recommendedPresetNames) {
    const core = normalizePresetMatchKey(name);
    if (!core || core.length < 2) continue;
    const hit = promptResources.find((item) => presetTitleMatches(item?.title || item?.name || '', core));
    if (hit) {
      if (!boundIds.has(hit.id)) matchedById.set(hit.id, hit);
    } else {
      missingPresetNames.push(name);
    }
  }
  return { boundPrompts, matchedPrompts: [...matchedById.values()], missingPresetNames };
}

export function summarizeCardPlaybookStatus(item, catalog = []) {
  if (!item || item.kind !== 'character') return null;
  const playbook = resolveEffectivePlaybook(item);
  const match = matchPlaybookPresets(playbook, catalog);
  if (!hasPlaybookContent(playbook) && !match.boundPrompts.length) return null;
  return {
    playbook,
    boundPrompts: match.boundPrompts,
    matchedPrompts: match.matchedPrompts,
    missingPresetNames: match.missingPresetNames
  };
}

export function createCharacterPlaybookPanel(item, catalog = [], {
  onSavePlaybook = async () => {},
  setStatus = () => {},
  documentObject = globalThis.document
} = {}) {
  const section = documentObject.createElement('section');
  section.className = 'asset-detail-section asset-playbook-panel';
  const heading = documentObject.createElement('h4');
  heading.textContent = '游玩配方 · 作者推荐与预设绑定';
  section.append(heading);

  const playbook = resolveEffectivePlaybook(item);
  const promptCatalog = catalog.filter((entry) => entry.kind === 'prompt');
  const worldbookCatalog = catalog.filter((entry) => entry.kind === 'worldbook');

  // 1. 推荐状态芯片（已就绪 / 命中可绑定 / 待下载）
  const statusChips = documentObject.createElement('div');
  statusChips.className = 'asset-playbook-status-row';
  const renderMatchChips = (currentPlaybook) => {
    statusChips.replaceChildren();
    const { boundPrompts, matchedPrompts, missingPresetNames } = matchPlaybookPresets(currentPlaybook, catalog);
    if (currentPlaybook.recommendedModel) {
      const mChip = documentObject.createElement('span');
      mChip.className = 'playbook-chip is-model';
      mChip.textContent = `🤖 推荐模型：${currentPlaybook.recommendedModel}`;
      statusChips.append(mChip);
    }
    boundPrompts.forEach((p) => {
      const chip = documentObject.createElement('span');
      chip.className = 'playbook-chip is-bound';
      chip.textContent = `🎛 已绑定：${p.title}`;
      statusChips.append(chip);
    });
    matchedPrompts.forEach((p) => {
      const chip = documentObject.createElement('span');
      chip.className = 'playbook-chip is-matched';
      chip.textContent = `✓ 库内命中：${p.title}`;
      statusChips.append(chip);
    });
    missingPresetNames.forEach((name) => {
      const chip = documentObject.createElement('span');
      chip.className = 'playbook-chip is-missing';
      chip.textContent = `📥 待下载：${name}`;
      chip.title = '当前本地素材库尚未找到该作者推荐预设，可去 Discord 下载后导入';
      statusChips.append(chip);
    });
    if (!statusChips.children.length) {
      const empty = documentObject.createElement('span');
      empty.className = 'playbook-empty-hint';
      empty.textContent = '尚未记录作者推荐模型或预设；可在下方粘贴 Discord 发卡帖自动提取，或直接勾选预设绑定。';
      statusChips.append(empty);
    }
  };
  renderMatchChips(playbook);
  section.append(statusChips);

  // 2. Discord 帖子一键粘贴提取器
  const extractorBox = documentObject.createElement('details');
  extractorBox.className = 'asset-playbook-extractor';
  extractorBox.open = !hasPlaybookContent(playbook);
  const extSummary = documentObject.createElement('summary');
  extSummary.textContent = '📋 粘贴 Discord 发卡帖 / 作者说明一键识别';
  const extBody = documentObject.createElement('div');
  extBody.className = 'asset-playbook-extractor-body';
  const extInput = documentObject.createElement('textarea');
  extInput.className = 'form-input';
  extInput.rows = 3;
  extInput.placeholder = '将 Discord 帖子中作者推荐的模型（如 Gemini 2.5 / 哈基米3.1）、推荐预设名与原帖链接粘贴到此处…';
  const extBtn = documentObject.createElement('button');
  extBtn.type = 'button';
  extBtn.className = 'asset-secondary-button';
  extBtn.textContent = '✨ 自动识别推荐预设与模型';
  extBody.append(extInput, extBtn);
  extractorBox.append(extSummary, extBody);
  section.append(extractorBox);

  // 3. 表单字段：推荐模型、作者推荐预设名、Discord 原帖链接、游玩备忘
  const fieldsGrid = documentObject.createElement('div');
  fieldsGrid.className = 'asset-playbook-fields';
  const createInputField = (labelText, value, placeholder, isTextarea = false) => {
    const label = documentObject.createElement('label');
    label.className = 'asset-metadata-field';
    const span = documentObject.createElement('span');
    span.textContent = labelText;
    const input = documentObject.createElement(isTextarea ? 'textarea' : 'input');
    if (!isTextarea) input.type = 'text';
    else input.rows = 2;
    input.className = 'form-input';
    input.value = value || '';
    input.placeholder = placeholder;
    label.append(span, input);
    return { label, input };
  };

  const modelField = createInputField('推荐模型', playbook.recommendedModel, '例如：Gemini 2.5 Pro / Claude 3.7');
  const presetsField = createInputField('作者推荐预设名（顿号分隔）', playbook.recommendedPresetNames.join('、'), '例如：明月秋青预设、梦鲸思客预设');
  const urlField = createInputField('Discord 原帖链接', playbook.discordUrl, 'https://discord.com/channels/...');
  const notesField = createInputField('游玩备忘 / 开局须知', playbook.playNotes, '记录温度设置、防偏航提醒或分支提示', true);
  fieldsGrid.append(modelField.label, presetsField.label, urlField.label, notesField.label);
  section.append(fieldsGrid);

  // 4. 绑定本地预设 & 补充世界书勾选框
  const promptIds = new Set(playbook.preferredPromptIds);
  const worldbookIds = new Set(playbook.preferredWorldBookIds);
  const matchedPromptIds = new Set(matchPlaybookPresets(playbook, catalog).matchedPrompts.map((p) => p.id));

  const createChecklist = (titleText, candidates, checkedSet, highlightIds = new Set(), emptyText = '暂无可选素材') => {
    const wrap = documentObject.createElement('div');
    wrap.className = 'asset-playbook-checklist';
    const title = documentObject.createElement('strong');
    title.className = 'asset-playbook-checklist-title';
    title.textContent = titleText;
    wrap.append(title);
    if (!candidates.length) {
      const hint = documentObject.createElement('small');
      hint.className = 'playbook-empty-hint';
      hint.textContent = emptyText;
      wrap.append(hint);
      return { wrap, inputs: [] };
    }
    const sorted = [...candidates].sort((a, b) => {
      const aScore = (checkedSet.has(a.id) ? 2 : 0) + (highlightIds.has(a.id) ? 1 : 0);
      const bScore = (checkedSet.has(b.id) ? 2 : 0) + (highlightIds.has(b.id) ? 1 : 0);
      return bScore - aScore || String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN');
    });
    const list = documentObject.createElement('div');
    list.className = 'asset-playbook-check-items';
    const inputs = [];
    sorted.forEach((candidate) => {
      const row = documentObject.createElement('label');
      row.className = `asset-playbook-check-item${highlightIds.has(candidate.id) ? ' is-recommended' : ''}`;
      const cb = documentObject.createElement('input');
      cb.type = 'checkbox';
      cb.value = candidate.id;
      cb.checked = checkedSet.has(candidate.id);
      const name = documentObject.createElement('span');
      name.textContent = highlightIds.has(candidate.id)
        ? `★ ${candidate.title}`
        : candidate.title;
      row.append(cb, name);
      list.append(row);
      inputs.push(cb);
    });
    wrap.append(list);
    return { wrap, inputs };
  };

  const promptChecklist = createChecklist(
    '绑定开局预设（快捷启航自动挂载）',
    promptCatalog,
    promptIds,
    matchedPromptIds,
    '库内暂无已导入预设；可点击左上角导入预设 .json。'
  );
  const companionBatchId = String(item.source?.importBatchId || '');
  const extraWorldbooks = worldbookCatalog.filter((wb) => (
    !companionBatchId || String(wb.source?.importBatchId || '') !== companionBatchId
  ));
  const worldbookChecklist = createChecklist(
    '额外挂载世界书（如个人防崩补丁卷）',
    extraWorldbooks,
    worldbookIds,
    new Set(),
    '暂无额外补充世界书。'
  );
  section.append(promptChecklist.wrap, worldbookChecklist.wrap);

  const collectFormPlaybook = () => normalizeRawPlaybook({
    recommendedModel: modelField.input.value,
    recommendedPresetNames: presetsField.input.value.split(/[、,，\n]+/).map((s) => s.trim()).filter(Boolean),
    preferredPromptIds: promptChecklist.inputs.filter((cb) => cb.checked).map((cb) => cb.value),
    preferredWorldBookIds: worldbookChecklist.inputs.filter((cb) => cb.checked).map((cb) => cb.value),
    discordUrl: urlField.input.value,
    playNotes: notesField.input.value
  });

  const syncLivePreview = () => renderMatchChips(collectFormPlaybook());
  modelField.input.addEventListener('input', syncLivePreview);
  presetsField.input.addEventListener('input', syncLivePreview);
  promptChecklist.inputs.forEach((cb) => cb.addEventListener('change', syncLivePreview));

  extBtn.addEventListener('click', () => {
    const pasted = String(extInput.value || '').trim();
    if (!pasted) return;
    const extracted = extractPlaybookFromText(pasted);
    if (extracted.recommendedModel) modelField.input.value = extracted.recommendedModel;
    if (extracted.recommendedPresetNames.length) {
      const mergedNames = uniqueCleanList([
        ...presetsField.input.value.split(/[、,，\n]+/).map((s) => s.trim()).filter(Boolean),
        ...extracted.recommendedPresetNames
      ], 12, 48);
      presetsField.input.value = mergedNames.join('、');
    }
    if (extracted.discordUrl && !urlField.input.value.trim()) {
      urlField.input.value = extracted.discordUrl;
    }
    if (extracted.playNotes) {
      const existingNotes = notesField.input.value.trim();
      notesField.input.value = existingNotes && !existingNotes.includes(extracted.playNotes)
        ? `${existingNotes}\n${extracted.playNotes}`.slice(0, 2000)
        : extracted.playNotes;
    }
    const autoMatched = matchPlaybookPresets(collectFormPlaybook(), catalog).matchedPrompts;
    const autoMatchedSet = new Set(autoMatched.map((p) => p.id));
    promptChecklist.inputs.forEach((cb) => {
      if (autoMatchedSet.has(cb.value)) {
        cb.checked = true;
        cb.closest?.('.asset-playbook-check-item')?.classList.add('is-recommended');
      }
    });
    syncLivePreview();
    setStatus(
      autoMatched.length
        ? `已识别推荐配置并自动勾选 ${autoMatched.length} 个库内预设，点击「保存游玩配方」即可永久绑定`
        : '已识别推荐模型与预设清单，点击「保存游玩配方」即可永久绑定',
      'ok'
    );
  });

  const actionRow = documentObject.createElement('div');
  actionRow.className = 'asset-metadata-btn-row';
  const saveBtn = documentObject.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'asset-secondary-button';
  saveBtn.textContent = '💾 保存游玩配方';
  saveBtn.addEventListener('click', async () => {
    const nextPlaybook = collectFormPlaybook();
    saveBtn.disabled = true;
    try {
      await onSavePlaybook(nextPlaybook);
      setStatus('已保存角色游玩配方，后续开新卷将自动沿用绑定预设', 'ok');
    } catch (error) {
      setStatus(`保存配方失败：${error.message}`, 'error');
    } finally {
      saveBtn.disabled = false;
    }
  });
  actionRow.append(saveBtn);
  section.append(actionRow);

  return section;
}

export function resolvePlaybookBoundResources(character = {}, resources = []) {
  const catalog = Array.isArray(resources) ? resources : [];
  const playbook = resolveEffectivePlaybook(character);
  const promptSet = new Set(
    catalog.filter((item) => item && ['prompt', 'prompt-bundle'].includes(item.kind)).map((item) => String(item.id || ''))
  );
  const worldbookSet = new Set(
    catalog.filter((item) => item && item.kind === 'worldbook').map((item) => String(item.id || ''))
  );
  return {
    promptIds: Array.from(new Set((playbook.preferredPromptIds || []).map((id) => String(id || '').trim()).filter((id) => promptSet.has(id)))),
    worldBookIds: Array.from(new Set((playbook.preferredWorldBookIds || []).map((id) => String(id || '').trim()).filter((id) => worldbookSet.has(id))))
  };
}

export function createImportPlaybookSection(preview = {}, resources = [], documentObject = globalThis.document) {
  const cardNotes = String(preview.importData?.characterCard?.creatorNotes || '').trim();
  const box = documentObject.createElement('details');
  box.className = 'import-playbook-box';
  box.open = Boolean(cardNotes);
  const summary = documentObject.createElement('summary');
  summary.textContent = '🎛️ 记录作者推荐预设 / 模型（Discord 帖子可选粘贴，入库自动绑定）';
  const body = documentObject.createElement('div');
  body.className = 'import-playbook-box-body';
  const input = documentObject.createElement('textarea');
  input.className = 'form-input';
  input.rows = 3;
  input.dataset.importPlaybookNote = 'true';
  input.placeholder = '可直接粘贴 Discord 发卡帖中提到的推荐模型与推荐预设名（如 Gemini 2.5、梦鲸思客预设），入库后会自动记住并匹配已有预设…';
  if (cardNotes) input.value = cardNotes;
  const statusRow = documentObject.createElement('div');
  statusRow.className = 'asset-playbook-status-row';
  const refreshStatus = () => {
    statusRow.replaceChildren();
    const extracted = extractPlaybookFromText(input.value);
    const match = matchPlaybookPresets(extracted, resources);
    if (extracted.recommendedModel) {
      const chip = documentObject.createElement('span');
      chip.className = 'playbook-chip is-model';
      chip.textContent = `🤖 ${extracted.recommendedModel}`;
      statusRow.append(chip);
    }
    match.matchedPrompts.forEach((p) => {
      const chip = documentObject.createElement('span');
      chip.className = 'playbook-chip is-matched';
      chip.textContent = `✓ 入库自动绑定：${p.title}`;
      statusRow.append(chip);
    });
    match.missingPresetNames.forEach((name) => {
      const chip = documentObject.createElement('span');
      chip.className = 'playbook-chip is-missing';
      chip.textContent = `📥 待下载：${name}`;
      statusRow.append(chip);
    });
  };
  input.addEventListener('input', refreshStatus);
  refreshStatus();
  body.append(input, statusRow);
  box.append(summary, body);
  return box;
}

function hasPlaybookContent(playbook = {}) {
  return Boolean(
    playbook.recommendedModel
    || playbook.recommendedPresetNames?.length
    || playbook.preferredPromptIds?.length
    || playbook.preferredWorldBookIds?.length
    || playbook.discordUrl
    || playbook.playNotes
  );
}

function extractModelRecommendation(text) {
  const hakimi = text.match(/哈基米\s*(\d+(?:\.\d+)*)?/iu);
  if (hakimi) return `Gemini${hakimi[1] ? ` ${hakimi[1]}` : ''}`;
  const claudeZh = text.match(/克劳德\s*(\d+(?:\.\d+)*[A-Za-z-]*)?/iu);
  if (claudeZh) return `Claude${claudeZh[1] ? ` ${claudeZh[1]}` : ''}`;
  const explicit = text.match(/\b(Gemini(?:\s*\d+(?:\.\d+)*)?(?:\s*(?:Pro|Flash))?|Claude(?:\s*\d+(?:\.\d+)*)?(?:\s*(?:Sonnet|Opus|Haiku))?|DeepSeek(?:[\s-]*[VR]?\d+(?:\.\d+)*)?|GPT-[\w.-]+|GLM-[\w.-]+|Grok[\s-]*[\d.]*)\b/i);
  return explicit ? explicit[1].replace(/\s+/g, ' ').trim() : '';
}

function extractPresetRecommendations(text) {
  const found = [];
  const pushCandidate = (raw) => {
    const clean = String(raw || '')
      .replace(/^[\s《「【("']+|[\s》」】)"'模型]+$/gu, '')
      .replace(/^.*?(?:推荐(?:搭配|使用|用)?|建议(?:搭配|使用|用)?|搭配(?:使用)?|适用(?:于)?|配套|首选|绑定|挂载|可用|自用|改用|使用|或者|以及)\s*/u, '')
      .replace(/^(?:或|和|与|及|并|再)+\s*/u, '')
      .trim();
    if (!clean || clean.length < 2 || clean.length > 36) return;
    if (BLOCKED_PLAYBOOK_PREFIX.test(clean)) return;
    if (/(?:模型|API|温度|temperature|top_?p|禁二传|禁止商用|跑图)/iu.test(clean)) return;
    const normalizedName = /预设$/u.test(clean) ? clean : `${clean}预设`;
    if (BLOCKED_PLAYBOOK_PREFIX.test(normalizedName)) return;
    if (!found.includes(normalizedName)) found.push(normalizedName);
  };
  for (const match of text.matchAll(/《([^》\n]{2,28})》\s*(?:预设|破限)/gu)) {
    pushCandidate(`${match[1]}预设`);
  }
  for (const match of text.matchAll(/([A-Za-z0-9\u4e00-\u9fff×._-]{1,24}?预设)/gu)) {
    pushCandidate(match[1]);
  }
  for (const match of text.matchAll(/(?:(?:推荐|搭配|适用|建议(?:使用)?|配套)\s*预设|预设\s*(?:推荐|搭配|建议)?)\s*[：:]\s*([^\n。；;!！]+)/gu)) {
    String(match[1] || '').split(/[、,，\/｜|]+|(?:或者|以及)|(?<=预设)\s*(?:或|和|与|及)\s*|\s+(?:和|或|与|及)\s+/u).forEach(pushCandidate);
  }
  return found.slice(0, 12);
}

function normalizePresetMatchKey(name) {
  return String(name || '')
    .replace(/(?:推荐|配套|作者)?预设$/u, '')
    .replace(/(?:[_\s.-]*(?:v(?:er)?\s*\d+(?:\.\d+)*|V\d+[^\s]*))$/iu, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

function presetTitleMatches(title, needleCore) {
  const hay = String(title || '').replace(/\s+/g, '').toLowerCase();
  if (!hay || !needleCore) return false;
  return hay.includes(needleCore) || (hay.length >= 2 && needleCore.includes(hay));
}

function uniqueCleanList(values, maxItems, maxLength) {
  const list = Array.isArray(values) ? values : (values === undefined || values === null ? [] : [values]);
  const out = [];
  for (const item of list) {
    const clean = String(item || '').trim().slice(0, maxLength);
    if (clean && !out.includes(clean)) out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}
