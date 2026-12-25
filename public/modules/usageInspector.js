import {
  formatTokenCount,
  normalizeTokenNumber
} from './utils.js';

export const USAGE_REFRESH_INTERVAL_MS = 30000;

export function buildUsageBadgePresentation(usage, formatCount = formatTokenCount) {
  if (!usage || typeof usage !== 'object') return null;
  const promptTokens = Number(usage.promptTokens || 0);
  const totalTokens = Number(usage.totalTokens || 0);
  const cachedPromptTokens = Number(usage.cachedPromptTokens || 0);
  const reasoningTokens = Number(usage.reasoningTokens || 0);
  const injectedCards = Number(usage.injectedCards || 0);
  const worldBookSavedTokens = Number(usage.worldBookSavedTokens || 0);
  const promptModules = Number(usage.promptModules || 0);
  const requestedModules = Number(usage.promptModuleRuntime?.requested || 0);
  const isHeavy = promptTokens >= 25000 || totalTokens >= 25000;
  return {
    text: `${usage.estimated === false ? '' : '约 '}${formatCount(usage.totalTokens)} tokens`,
    isHeavy,
    hasCache: cachedPromptTokens > 0,
    title: [
      usage.providerId ? `Provider: ${usage.providerId}` : '',
      usage.model ? `Model: ${usage.model}` : '',
      `统计来源: ${usage.estimated === false ? '接口精确返回' : '本地估算（流式接口未返回 usage）'}`,
      `输入上下文 (Prompt): ${formatCount(usage.promptTokens)} tokens`,
      `本轮生成 (Completion): ${formatCount(usage.completionTokens)} tokens`,
      cachedPromptTokens > 0 ? `缓存命中 (Cached): ${formatCount(cachedPromptTokens)} tokens` : '',
      reasoningTokens > 0 ? `思考消耗 (Reasoning): ${formatCount(reasoningTokens)} tokens` : '',
      (injectedCards > 0 || promptModules > 0)
        ? `上下文构成: 世界书/记忆 ${injectedCards} 条 · 预设模块 ${promptModules}${requestedModules ? `/${requestedModules}` : ''} 个` : '',
      worldBookSavedTokens > 0 ? `智能世界书瘦身: 本轮自动省流 ${formatCount(worldBookSavedTokens)} tokens（核心与在场设定完整保留）` : '',
      usage.promptModuleRuntime?.status === 'budget-reduced' ? '预算裁剪: 已按会话上下文预算精简部分低优先级模块' : '',
      Number(usage.durationMs || 0) > 0 ? `响应耗时: ${(Number(usage.durationMs) / 1000).toFixed(1)}s` : '',
      isHeavy ? '优化提示: 常驻上下文较高（≥25k），长局建议开启 Prompt KV 缓存或下调右上「本局参数」上下文预算' : ''
    ].filter(Boolean).join('\n')
  };
}

export function formatUsageTask(taskKey) {
  return ({
    chat: '叙事对话',
    rewrite: '文本改写',
    impersonate: '灵犀代写',
    suggest: '天机提词',
    fact: '事实提取',
    summary: '记忆总结'
  })[String(taskKey || '')] || String(taskKey || '其他任务');
}

export function getAssistantUsageRows(messages = []) {
  return (Array.isArray(messages) ? messages : [])
    .filter((message) => message?.role === 'assistant' && message.usage)
    .map((message) => ({
      providerId: String(message.usage.providerId || ''),
      model: String(message.usage.model || ''),
      promptTokens: normalizeTokenNumber(message.usage.promptTokens),
      completionTokens: normalizeTokenNumber(message.usage.completionTokens),
      totalTokens: normalizeTokenNumber(message.usage.totalTokens),
      injectedCards: normalizeTokenNumber(message.usage.injectedCards),
      estimated: message.usage.estimated !== false
    }));
}

export function summarizeUsageFromMessages(messages = [], sessionId = 'main') {
  const rows = getAssistantUsageRows(messages).map((row, index) => ({
    ...row,
    sessionId,
    messageId: `local-${index}`,
    createdAt: ''
  })).reverse();
  const totals = rows.reduce((acc, row) => {
    acc.calls += 1;
    acc.promptTokens += row.promptTokens;
    acc.completionTokens += row.completionTokens;
    acc.totalTokens += row.totalTokens;
    if (row.estimated) acc.estimatedCalls += 1;
    else acc.providerReportedCalls += 1;
    return acc;
  }, {
    calls: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    estimatedCalls: 0,
    providerReportedCalls: 0
  });
  return {
    scope: 'session',
    sessionId,
    totals,
    byTask: [],
    byProvider: [],
    recent: rows.slice(0, 20)
  };
}

export function createUsageInspectorController({
  state = {},
  els = {},
  apiRequest = async () => ({}),
  getCurrentSessionId = () => 'main',
  setStatus = () => {},
  humanizeApiError = (error) => error?.message || String(error),
  formatTime = () => '',
  documentObject = globalThis.document,
  visibilityDocument = documentObject,
  setIntervalImpl = globalThis.setInterval,
  clearIntervalImpl = globalThis.clearInterval,
  refreshIntervalMs = USAGE_REFRESH_INTERVAL_MS
} = {}) {
  let eventsBound = false;
  let refreshTimer = null;
  let loadRevision = 0;

  function createUsageMetric(label, value) {
    const item = documentObject.createElement('div');
    item.className = 'usage-metric';
    const key = documentObject.createElement('span');
    key.textContent = label;
    const number = documentObject.createElement('strong');
    number.textContent = value;
    item.append(key, number);
    return item;
  }

  function renderUsageView() {
    if (!els.usageView) return;
    const currentSessionId = String(getCurrentSessionId() || 'main');
    const usage = state.usage || summarizeUsageFromMessages(
      state.session?.messages,
      currentSessionId
    );
    els.usageView.replaceChildren?.();
    if (typeof els.usageView.replaceChildren !== 'function') {
      els.usageView.innerHTML = '';
    }

    if (!usage?.totals?.calls) {
      const empty = documentObject.createElement('div');
      empty.className = 'compact-empty';
      empty.textContent = '暂无用量记录。发送一轮消息后会显示本轮 prompt、回复和总 token。';
      els.usageView.append(empty);
      return;
    }

    const summary = documentObject.createElement('div');
    summary.className = 'usage-summary';
    summary.append(
      createUsageMetric('总量', formatTokenCount(usage.totals.totalTokens)),
      createUsageMetric('Prompt', formatTokenCount(usage.totals.promptTokens)),
      createUsageMetric('回复', formatTokenCount(usage.totals.completionTokens)),
      ...(usage.totals.cachedPromptTokens ? [createUsageMetric('缓存命中', formatTokenCount(usage.totals.cachedPromptTokens))] : []),
      ...(usage.totals.reasoningTokens ? [createUsageMetric('思考', formatTokenCount(usage.totals.reasoningTokens))] : []),
      createUsageMetric('调用', String(usage.totals.calls))
    );

    const taskList = documentObject.createElement('div');
    taskList.className = 'usage-provider-list';
    (usage.byTask || []).forEach((row) => {
      const item = documentObject.createElement('article');
      item.className = 'usage-row';
      const title = documentObject.createElement('div');
      title.className = 'usage-row-title';
      title.textContent = `任务 · ${formatUsageTask(row.taskKey)}`;
      const detail = documentObject.createElement('div');
      detail.className = 'usage-row-detail';
      detail.textContent = [
        `调用 ${row.calls}`,
        `总 ${formatTokenCount(row.totalTokens)}`,
        row.fallbackCalls ? `回退 ${row.fallbackCalls}` : ''
      ].filter(Boolean).join(' · ');
      item.append(title, detail);
      taskList.append(item);
    });

    const sessionList = documentObject.createElement('div');
    sessionList.className = 'usage-provider-list usage-session-list';
    (usage.bySession || []).forEach((row) => {
      const item = documentObject.createElement('article');
      item.className = 'usage-row';
      const title = documentObject.createElement('div');
      title.className = 'usage-row-title';
      const label = row.title ? `${row.title}（${row.sessionId}）` : row.sessionId;
      title.textContent = `会话 · ${label}`;
      const detail = documentObject.createElement('div');
      detail.className = 'usage-row-detail';
      detail.textContent = [
        `调用 ${row.calls}`,
        `总 ${formatTokenCount(row.totalTokens)}`,
        `Prompt ${formatTokenCount(row.promptTokens)}`,
        `回复 ${formatTokenCount(row.completionTokens)}`
      ].filter(Boolean).join(' · ');
      item.append(title, detail);
      sessionList.append(item);
    });

    const providerList = documentObject.createElement('div');
    providerList.className = 'usage-provider-list';
    (usage.byProvider || []).forEach((row) => {
      const item = documentObject.createElement('article');
      item.className = 'usage-row';
      const title = documentObject.createElement('div');
      title.className = 'usage-row-title';
      title.textContent = `${row.providerId || 'provider'} · ${row.model || 'model'}`;
      const detail = documentObject.createElement('div');
      detail.className = 'usage-row-detail';
      detail.textContent = [
        `调用 ${row.calls}`,
        `总 ${formatTokenCount(row.totalTokens)}`,
        `Prompt ${formatTokenCount(row.promptTokens)}`,
        `回复 ${formatTokenCount(row.completionTokens)}`,
        row.estimatedCalls ? `估算 ${row.estimatedCalls}` : '',
        row.providerReportedCalls ? `服务商 ${row.providerReportedCalls}` : ''
      ].filter(Boolean).join(' · ');
      item.append(title, detail);
      providerList.append(item);
    });

    const list = documentObject.createElement('div');
    list.className = 'usage-list';
    (usage.recent || []).forEach((row, index) => {
      const item = documentObject.createElement('article');
      item.className = 'usage-row';
      const title = documentObject.createElement('div');
      title.className = 'usage-row-title';
      title.textContent = `${row.sessionId || currentSessionId} · ${formatUsageTask(row.taskKey)} · ${row.providerId || 'provider'} · ${row.model || 'model'}`;
      const detail = documentObject.createElement('div');
      detail.className = 'usage-row-detail';
      detail.textContent = [
        `总 ${formatTokenCount(row.totalTokens)}`,
        `Prompt ${formatTokenCount(row.promptTokens)}`,
        `回复 ${formatTokenCount(row.completionTokens)}`,
        row.cachedPromptTokens ? `缓存命中 ${formatTokenCount(row.cachedPromptTokens)}` : '',
        row.reasoningTokens ? `思考 ${formatTokenCount(row.reasoningTokens)}` : '',
        row.injectedCards ? `注入 ${row.injectedCards} 条` : '',
        row.fallbackUsed ? `已从 ${row.requestedProviderId || '主模型'} 回退` : '',
        row.durationMs ? `${row.durationMs} ms` : '',
        row.estimated === false ? '服务商返回' : '本地估算'
      ].filter(Boolean).join(' · ');
      const turn = documentObject.createElement('span');
      turn.className = 'usage-row-turn';
      turn.textContent = `#${index + 1}`;
      item.append(title, detail, turn);
      list.append(item);
    });

    const sections = [summary];
    if (sessionList.children.length) sections.push(sessionList);
    sections.push(taskList, providerList, list);
    els.usageView.append(...sections);
  }

  async function loadUsageStats({ silent = false } = {}) {
    if (!els.usageView) return null;
    const revision = ++loadRevision;
    const scope = els.usageScope?.value || 'session';
    const sessionId = String(getCurrentSessionId() || 'main');
    const params = new URLSearchParams({ scope });
    if (scope !== 'all') params.set('sessionId', sessionId);
    if (!silent) {
      setStatus(els.usageStatus, '正在刷新用量...', 'busy');
      if (els.refreshUsage) els.refreshUsage.disabled = true;
    }
    try {
      const payload = await apiRequest(`/api/usage?${params.toString()}`);
      if (revision !== loadRevision) return null;
      state.usage = payload.usage || null;
      renderUsageView();
      const updatedAt = state.usage?.generatedAt ? formatTime(state.usage.generatedAt) : '';
      setStatus(els.usageStatus, updatedAt ? `已更新 ${updatedAt}` : '用量已更新', 'ok');
      return state.usage;
    } catch (error) {
      if (revision === loadRevision && !silent) {
        setStatus(els.usageStatus, `刷新失败：${humanizeApiError(error)}`, 'error');
      }
      return null;
    } finally {
      if (revision === loadRevision && els.refreshUsage) {
        els.refreshUsage.disabled = false;
      }
    }
  }

  function stopPolling() {
    if (refreshTimer == null) return;
    clearIntervalImpl(refreshTimer);
    refreshTimer = null;
  }

  function startPolling() {
    stopPolling();
    if (typeof setIntervalImpl !== 'function' || !(Number(refreshIntervalMs) > 0)) {
      return null;
    }
    refreshTimer = setIntervalImpl(() => {
      if (visibilityDocument?.hidden) return;
      void loadUsageStats({ silent: true });
    }, Number(refreshIntervalMs));
    return refreshTimer;
  }

  function bindEvents() {
    if (eventsBound) return;
    eventsBound = true;
    els.refreshUsage?.addEventListener('click', () => {
      void loadUsageStats();
    });
    els.usageScope?.addEventListener('change', () => {
      void loadUsageStats();
    });
  }

  return {
    bindEvents,
    loadUsageStats,
    renderUsageView,
    startPolling,
    stopPolling
  };
}
