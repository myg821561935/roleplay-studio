const SAFE_IMAGE_URL_PATTERN = /^\/api\/character-images\/[a-f0-9]{64}\.(?:png|jpg|webp|gif)$/u;

export function collectCharacterGreetings(state = {}) {
  const card = state.session?.config?.characterCard?.name
    ? state.session.config.characterCard
    : (state.config?.characterCard || {});
  const list = [
    card.firstMessage,
    ...(Array.isArray(card.alternateGreetings) ? card.alternateGreetings : [])
  ]
    .map((item) => String(item || '').trim())
    .filter(Boolean);
  return [...new Set(list)];
}

export function canSwitchOpeningGreeting(session = {}, state = {}) {
  const greetings = collectCharacterGreetings(state);
  if (greetings.length < 2) return false;
  const messages = Array.isArray(session?.messages) ? session.messages : [];
  const hasFollowUpTurns = messages.some((m) => m?.role === 'user' && m.kind !== 'journey-setup');
  const assistantMessages = messages.filter((m) => m?.role === 'assistant');
  return !hasFollowUpTurns && assistantMessages.length === 1;
}

export function createGreetingCarouselNode({
  session = {},
  state = {},
  greetings = collectCharacterGreetings(state),
  documentObject = globalThis.document
} = {}) {
  if (!canSwitchOpeningGreeting(session, state) || typeof documentObject?.createElement !== 'function') {
    return null;
  }
  const firstAssistant = (session.messages || []).find((m) => m?.role === 'assistant');
  const total = Math.max(greetings.length, Array.isArray(firstAssistant?.swipes) ? firstAssistant.swipes.length : 0);
  const rawIdx = Number(firstAssistant?.activeSwipeIndex || 0);
  const currentIdx = Number.isInteger(rawIdx) && rawIdx >= 0 && rawIdx < total ? rawIdx : 0;

  const bar = documentObject.createElement('div');
  bar.className = 'greeting-carousel-bar';

  const prev = documentObject.createElement('button');
  prev.type = 'button';
  prev.className = 'greeting-carousel-btn';
  prev.dataset.openingGreetingIndex = String((currentIdx - 1 + total) % total);
  prev.textContent = '◀ 上一卷';

  const label = documentObject.createElement('span');
  label.className = 'greeting-carousel-label';
  label.textContent = `📜 开场卷轴 ${currentIdx + 1} / ${total}`;

  const next = documentObject.createElement('button');
  next.type = 'button';
  next.className = 'greeting-carousel-btn';
  next.dataset.openingGreetingIndex = String((currentIdx + 1) % total);
  next.textContent = '下一卷 ▶';

  bar.append(prev, label, next);
  return bar;
}

export function createSceneIllustrationNode(message = {}, documentObject = globalThis.document) {
  const url = String(message?.sceneIllustration?.url || '').trim();
  if (!SAFE_IMAGE_URL_PATTERN.test(url) || typeof documentObject?.createElement !== 'function') {
    return null;
  }
  const figure = documentObject.createElement('figure');
  figure.className = 'scene-illustration-card';

  const img = documentObject.createElement('img');
  img.className = 'scene-illustration-img';
  img.src = url;
  img.alt = String(message.sceneIllustration.caption || '场景插画');
  img.loading = 'lazy';
  img.decoding = 'async';
  img.dataset.illustrationZoom = url;

  const footer = documentObject.createElement('figcaption');
  footer.className = 'scene-illustration-footer';
  const caption = documentObject.createElement('span');
  caption.className = 'scene-illustration-caption';
  caption.textContent = `🎨 ${String(message.sceneIllustration.caption || '本幕场景绘卷')}`;

  const removeBtn = documentObject.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'scene-illustration-remove';
  removeBtn.dataset.removeIllustration = String(message.id || '');
  removeBtn.textContent = '移除';
  removeBtn.title = '移除当前回合插画';

  footer.append(caption, removeBtn);
  figure.append(img, footer);
  return figure;
}

export async function requestSwitchOpeningGreeting({
  greetingIndex,
  apiRequest,
  getCurrentSessionId,
  replaceSession,
  state,
  renderMessages,
  setStatus,
  els,
  humanizeApiError
}) {
  const sessionId = getCurrentSessionId();
  setStatus(els.sessionStatus, '正在切换开场卷轴...', 'busy');
  try {
    const payload = await apiRequest(`/api/sessions/${encodeURIComponent(sessionId)}/opening-greeting`, {
      method: 'POST',
      body: { greetingIndex }
    });
    if (payload?.session) replaceSession(payload.session, { fallback: state.session });
    renderMessages();
    setStatus(els.appStatus, `已切换至开场卷轴 ${Number(greetingIndex) + 1}`, 'ok');
    return payload;
  } catch (error) {
    setStatus(els.sessionStatus, `切换开场失败：${humanizeApiError(error)}`, 'error');
    return null;
  }
}

export async function requestGenerateIllustration({
  messageId,
  apiRequest,
  getCurrentSessionId,
  replaceSession,
  state,
  renderMessages,
  setStatus,
  els,
  humanizeApiError
}) {
  setStatus(els.sessionStatus, '正在绘制本幕场景绘卷...', 'busy');
  try {
    const payload = await apiRequest(`/api/messages/${encodeURIComponent(messageId)}/illustration`, {
      method: 'POST',
      body: { sessionId: getCurrentSessionId() }
    });
    if (payload?.session) replaceSession(payload.session, { fallback: state.session });
    renderMessages();
    setStatus(els.appStatus, '本幕场景绘卷已装裱完成', 'ok');
    return payload;
  } catch (error) {
    setStatus(els.sessionStatus, `绘卷生成失败：${humanizeApiError(error)}`, 'error');
    return null;
  }
}

export async function requestRemoveIllustration({
  messageId,
  apiRequest,
  getCurrentSessionId,
  replaceSession,
  state,
  renderMessages,
  setStatus,
  els,
  humanizeApiError
}) {
  setStatus(els.sessionStatus, '正在移除绘卷...', 'busy');
  try {
    const payload = await apiRequest(`/api/messages/${encodeURIComponent(messageId)}/illustration`, {
      method: 'DELETE',
      body: { sessionId: getCurrentSessionId() }
    });
    if (payload?.session) replaceSession(payload.session, { fallback: state.session });
    renderMessages();
    setStatus(els.appStatus, '已移除场景绘卷', 'ok');
    return payload;
  } catch (error) {
    setStatus(els.sessionStatus, `移除绘卷失败：${humanizeApiError(error)}`, 'error');
    return null;
  }
}

export function openIllustrationLightbox(url, caption = '', documentObject = globalThis.document) {
  if (!SAFE_IMAGE_URL_PATTERN.test(String(url || '').trim()) || !documentObject?.body) return;
  let dialog = documentObject.querySelector?.('.scene-illustration-lightbox');
  if (!dialog) {
    dialog = documentObject.createElement('dialog');
    dialog.className = 'scene-illustration-lightbox';
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog || event.target.closest('.lightbox-close')) dialog.close?.();
    });
    documentObject.body.append(dialog);
  }
  dialog.innerHTML = '';
  const img = documentObject.createElement('img');
  img.src = url;
  img.alt = caption || '场景插画预览';
  const close = documentObject.createElement('button');
  close.type = 'button';
  close.className = 'lightbox-close ghost-button compact';
  close.textContent = '关闭';
  const bar = documentObject.createElement('div');
  bar.className = 'lightbox-caption-bar';
  const title = documentObject.createElement('span');
  title.textContent = caption || '场景绘卷';
  bar.append(title, close);
  dialog.append(img, bar);
  dialog.showModal?.();
}
