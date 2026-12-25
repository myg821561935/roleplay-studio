import { matchPlaybookPresets, resolveEffectivePlaybook } from './cardPlaybookView.js';
import { extractGreetingMeta } from './storyCoverFolio.js';

function normalizeModelToken(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, ' ')
    .trim();
}

export function isModelAlignedWithRecommendation(recommendedModel = '', activeProviderModel = '') {
  const rec = normalizeModelToken(recommendedModel);
  const active = normalizeModelToken(activeProviderModel);
  if (!rec || !active) return false;
  if (active.includes(rec) || rec.includes(active)) return true;
  const recTokens = rec.split(/\s+/).filter((token) => token.length >= 2);
  if (!recTokens.length) return false;
  return recTokens.every((token) => active.includes(token));
}

export function collectCardGreetingsForBuilder(character = null) {
  const card = character?.payload || character?.raw?.payload || character || {};
  const first = card.firstMessage || card.first_mes || card.data?.first_mes || '';
  const alts = Array.isArray(card.alternateGreetings)
    ? card.alternateGreetings
    : Array.isArray(card.alternate_greetings)
      ? card.alternate_greetings
      : Array.isArray(card.data?.alternate_greetings)
        ? card.data.alternate_greetings
        : [];
  const unique = [];
  for (const raw of [first, ...alts]) {
    const clean = String(raw || '').trim();
    if (clean && !unique.includes(clean)) unique.push(clean);
  }
  return unique;
}

function summarizeGreetingSnippet(text = '', maxLen = 38) {
  const compact = String(text || '').replace(/\s+/g, ' ').trim();
  if (compact.length <= maxLen) return compact;
  return `${compact.slice(0, maxLen)}…`;
}

function hasPlaybookDisplayData(playbook = {}, match = {}, worldBooks = []) {
  return Boolean(
    playbook.recommendedModel
    || match.boundPrompts?.length
    || match.matchedPrompts?.length
    || match.missingPresetNames?.length
    || worldBooks.length
  );
}

export function renderCustomStoryPlaybookBanner({
  container,
  character,
  resources = [],
  draft = {},
  activeProviderModel = '',
  insertBefore = null,
  onApplyPlaybook = () => {},
  onSelectGreetingIndex = () => {},
  onCopyMissingPresets = null,
  documentObject = globalThis.document
} = {}) {
  if (!container || typeof documentObject?.createElement !== 'function') return null;
  container.querySelectorAll?.('[data-story-playbook-banner]')?.forEach?.((node) => node.remove?.());
  if (!character) return null;

  const catalog = Array.isArray(resources) ? resources : [];
  const playbook = resolveEffectivePlaybook(character);
  const presetMatch = matchPlaybookPresets(playbook, catalog);
  const wbById = new Map(catalog.filter((item) => item?.kind === 'worldbook').map((item) => [String(item.id || ''), item]));
  const boundWorldBooks = (playbook.preferredWorldBookIds || []).map((id) => wbById.get(String(id))).filter(Boolean);
  const greetings = collectCardGreetingsForBuilder(character);

  const showPlaybook = hasPlaybookDisplayData(playbook, presetMatch, boundWorldBooks);
  const showGreetings = greetings.length >= 2;
  if (!showPlaybook && !showGreetings) return null;

  const banner = documentObject.createElement('aside');
  banner.className = 'story-playbook-banner';
  banner.setAttribute('data-story-playbook-banner', '');

  if (showPlaybook) {
    const header = documentObject.createElement('div');
    header.className = 'story-playbook-banner-head';

    const title = documentObject.createElement('strong');
    title.className = 'story-playbook-banner-title';
    title.textContent = '🎛️ 作者游玩配方联动';
    header.append(title);

    if (playbook.recommendedModel) {
      const aligned = isModelAlignedWithRecommendation(playbook.recommendedModel, activeProviderModel);
      const modelPill = documentObject.createElement('span');
      modelPill.className = `story-playbook-model-pill ${aligned ? 'is-aligned' : 'is-mismatch'}`;
      modelPill.textContent = aligned
        ? `🤖 推荐模型：${playbook.recommendedModel} · ✓ 已对齐`
        : `🤖 推荐模型：${playbook.recommendedModel}（当前：${activeProviderModel || '未配置模型'}）`;
      header.append(modelPill);
    }

    banner.append(header);

    const chips = documentObject.createElement('div');
    chips.className = 'story-playbook-banner-chips';

    presetMatch.boundPrompts.forEach((item) => {
      const chip = documentObject.createElement('span');
      chip.className = 'playbook-chip is-bound';
      chip.textContent = `🎯 已绑定预设：${item.title || item.id}`;
      chips.append(chip);
    });
    presetMatch.matchedPrompts.forEach((item) => {
      const chip = documentObject.createElement('span');
      chip.className = 'playbook-chip is-matched';
      chip.textContent = `⭐ 库内命中推荐：${item.title || item.id}`;
      chips.append(chip);
    });
    boundWorldBooks.forEach((item) => {
      const chip = documentObject.createElement('span');
      chip.className = 'playbook-chip is-bound';
      chip.textContent = `📚 绑定世界书：${item.title || item.id}`;
      chips.append(chip);
    });
    presetMatch.missingPresetNames.forEach((name) => {
      const chip = documentObject.createElement('span');
      chip.className = 'playbook-chip is-missing';
      chip.textContent = `📥 待补充下载：${name}`;
      chips.append(chip);
    });

    if (chips.childNodes?.length) {
      banner.append(chips);
    }

    const recommendedPromptIds = [...new Set([
      ...presetMatch.boundPrompts.map((item) => String(item.id)),
      ...presetMatch.matchedPrompts.map((item) => String(item.id))
    ])];
    const recommendedWbIds = [...new Set(boundWorldBooks.map((item) => String(item.id)))];
    const selectedPromptSet = new Set(Array.isArray(draft.promptResourceIds) ? draft.promptResourceIds.map(String) : []);
    const selectedWbSet = new Set(Array.isArray(draft.worldBookResourceIds) ? draft.worldBookResourceIds.map(String) : []);
    const hasMissingSelection = recommendedPromptIds.some((id) => !selectedPromptSet.has(id))
      || recommendedWbIds.some((id) => !selectedWbSet.has(id));

    if (hasMissingSelection || presetMatch.missingPresetNames.length > 0) {
      const actions = documentObject.createElement('div');
      actions.className = 'story-playbook-banner-actions';
      if (hasMissingSelection) {
        const applyBtn = documentObject.createElement('button');
        applyBtn.type = 'button';
        applyBtn.className = 'story-playbook-apply-btn';
        applyBtn.setAttribute('data-apply-playbook', '');
        applyBtn.textContent = '⚡ 一键勾选作者推荐配方';
        applyBtn.addEventListener('click', () => onApplyPlaybook({
          promptIds: recommendedPromptIds,
          worldBookIds: recommendedWbIds
        }));
        actions.append(applyBtn);
      }
      if (presetMatch.missingPresetNames.length > 0) {
        const copyBtn = documentObject.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'story-playbook-copy-missing-btn';
        copyBtn.setAttribute('data-copy-missing-presets', '');
        copyBtn.textContent = '📋 复制待下载清单';
        copyBtn.addEventListener('click', () => {
          const lines = [
            `【${character.title || character.payload?.name || '角色卡'} · 待补充推荐预设】`,
            ...presetMatch.missingPresetNames.map((name) => `- ${name}`),
            ...(playbook.discordUrl ? [`原帖：${playbook.discordUrl}`] : [])
          ];
          const checklistText = lines.join('\n');
          globalThis.navigator?.clipboard?.writeText?.(checklistText)?.catch?.(() => {});
          if (typeof onCopyMissingPresets === 'function') onCopyMissingPresets(checklistText);
          copyBtn.textContent = '✓ 已复制清单';
        });
        actions.append(copyBtn);
      }
      banner.append(actions);
    }
  }

  if (showGreetings) {
    const greetingWrap = documentObject.createElement('div');
    greetingWrap.className = 'story-playbook-greeting-box';

    const label = documentObject.createElement('label');
    label.className = 'story-playbook-greeting-label';
    const labelText = documentObject.createElement('span');
    labelText.textContent = `📜 开场卷轴预选（共 ${greetings.length} 卷）`;

    const select = documentObject.createElement('select');
    select.className = 'form-input story-playbook-greeting-select';
    select.setAttribute('data-playbook-greeting-select', '');

    const rawIndex = Number(draft.initialGreetingIndex || 0);
    const activeIndex = Number.isInteger(rawIndex) && rawIndex >= 0 && rawIndex < greetings.length ? rawIndex : 0;

    greetings.forEach((greeting, idx) => {
      const opt = documentObject.createElement('option');
      opt.value = String(idx);
      const meta = extractGreetingMeta(greeting, idx);
      const snippet = summarizeGreetingSnippet(greeting);
      opt.textContent = `${meta.fullLabel}：${snippet}`;
      if (idx === activeIndex) opt.selected = true;
      select.append(opt);
    });
    select.value = String(activeIndex);

    const preview = documentObject.createElement('p');
    preview.className = 'story-playbook-greeting-preview';
    preview.textContent = summarizeGreetingSnippet(greetings[activeIndex], 110);

    select.addEventListener('change', () => {
      const nextIdx = Math.max(0, Number(select.value) || 0);
      preview.textContent = summarizeGreetingSnippet(greetings[nextIdx] || greetings[0], 110);
      onSelectGreetingIndex(nextIdx);
    });

    label.append(labelText, select);
    greetingWrap.append(label, preview);
    banner.append(greetingWrap);
  }

  if (insertBefore && typeof container.insertBefore === 'function') {
    container.insertBefore(banner, insertBefore);
  } else {
    container.append(banner);
  }
  return banner;
}

export function syncCustomStoryPlaybookBanners({
  els = {},
  state = {},
  selectedCharacter = null,
  resources = [],
  invalidateInspection = () => {},
  persistDraft = () => {},
  renderBuilder = () => {},
  setStatus = () => {}
} = {}) {
  const onApplyPlaybook = ({ promptIds = [], worldBookIds = [] } = {}) => {
    state.customStoryDraft.promptResourceIds = Array.from(new Set([
      ...state.customStoryDraft.promptResourceIds,
      ...promptIds.map(String)
    ]));
    state.customStoryDraft.worldBookResourceIds = Array.from(new Set([
      ...state.customStoryDraft.worldBookResourceIds,
      ...worldBookIds.map(String)
    ]));
    if (promptIds.length) state.customStoryDraft.promptSelectionConfirmed = true;
    invalidateInspection();
    persistDraft();
    renderBuilder();
    setStatus(els.storyCustomStatus, `已一键勾选作者推荐配方（${promptIds.length} 份预设 / ${worldBookIds.length} 本世界书）。`, 'ok');
  };
  const onSelectGreetingIndex = (greetingIndex) => {
    state.customStoryDraft.initialGreetingIndex = Math.max(0, Number(greetingIndex) || 0);
    persistDraft();
  };
  const bannerOptions = {
    character: selectedCharacter,
    resources,
    draft: state.customStoryDraft,
    activeProviderModel: state.config?.provider?.model || '',
    onApplyPlaybook,
    onSelectGreetingIndex
  };
  renderCustomStoryPlaybookBanner({
    container: els.storyCustomCharacter?.closest?.('[data-story-custom-panel="character"]'),
    ...bannerOptions
  });
  renderCustomStoryPlaybookBanner({
    container: els.storyCustomPromptList?.closest?.('[data-story-custom-panel="prompt"]'),
    insertBefore: els.storyCustomPromptList?.closest?.('fieldset') || null,
    ...bannerOptions
  });
}
