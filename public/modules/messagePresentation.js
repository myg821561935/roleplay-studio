import { extractRoleplayPresentation, resolveMessageSpeakerPresentation } from './roleplayResponse.js';
import { buildSpeakerPortraitMap, resolveSpeakerCharacter } from './characterPresentation.js';
import { renderAgentActionCards } from './agentActionCards.js';
import { filterLegacyRuntimeFallbackActions } from './recommendedActionFilters.js';
import { chooseRecommendedActionPresentation } from './recommendedActionPresentation.js';
import { createRecommendedActionsViewNode } from './recommendedActionsView.js';
import { normalizeRoleplayPanelsForPresentation } from './roleplayPanelsPresentation.js';
import { createTurnClosureViewNode, resolveCommittedTurnMessage } from './turnClosureView.js';
import { createMessageReasoningNode } from './messageReasoningView.js';
import { appendAssistantDirectorTools } from './directorMessageTools.js';
import { buildUsageBadgePresentation } from './usageInspector.js';
import { createCommunityPanelsViewNode } from './statusHudView.js';
import { createTurnDeltaStripNode } from './turnDeltaStripView.js';
import { createSceneIllustrationNode } from './sceneIllustrationAndGreetings.js';

const WEB_SEARCH_TOOL_NAMES = new Set(['websearch', 'visitlinks', 'web search', 'visit links']);

export function isWebSearchToolMessage(message = {}) {
  const invocations = [
    ...(Array.isArray(message?.extra?.tool_invocations) ? message.extra.tool_invocations : []),
    ...(Array.isArray(message?.toolInvocations) ? message.toolInvocations : [])
  ];
  if (invocations.some((invocation) => {
    const names = [invocation?.name, invocation?.displayName]
      .map((value) => String(value || '').trim().toLowerCase())
      .filter(Boolean);
    return names.some((name) => WEB_SEARCH_TOOL_NAMES.has(name));
  })) return true;
  return /^\s*Tool calls:\s*(?:Web Search|Visit Links)\b/im.test(String(message?.content || message?.mes || ''));
}

export function shouldHideAuxiliaryMessage(message = {}, nextMessage = {}) {
  if (message?.hiddenFromChat === true) return true;
  if (String(message?.role || '').toLowerCase() === 'user' || message?.is_user === true) return false;
  const content = String(message?.content || message?.mes || '').trim();
  const reasoning = String(message?.reasoning || message?.extra?.reasoning || '').trim();
  return !content && Boolean(reasoning) && isWebSearchToolMessage(nextMessage);
}

function getWebSearchToolActivity(message = {}) {
  if (!isWebSearchToolMessage(message)) return '';
  return String(message?.content || message?.mes || '').trim() || '已执行网页检索，未返回可展示文本。';
}

export function createMessagePresentationController({
  state = {},
  createCharacterPortraitImage = () => null,
  formatTime = () => '',
  formatTokenCount = String,
  getLightFrontendContext = () => ({}),
  renderMessageContent = () => {},
  extractPresentation = extractRoleplayPresentation,
  canSpeakMessages = () => false,
  canIllustrateMessages = () => false,
  isMessageSpeaking = () => false,
  documentObject = globalThis.document
  } = {}) {
  function createMessageNode(message = {}) {
    const committedTurn = resolveCommittedTurnMessage(message, state.session?.turnViewSnapshot);
    const viewMessage = committedTurn.message;
    const article = documentObject.createElement('article');
    const role = viewMessage.role === 'user' ? 'user' : 'assistant';
    article.className = `message ${role}`;
    if (viewMessage.excluded) article.classList.add('excluded');
    if (viewMessage.aborted === true && role === 'assistant') article.classList.add('is-aborted');
    const toolActivity = getWebSearchToolActivity(viewMessage);
    if (toolActivity) article.classList.add('message-auxiliary');

    const basePresentation = role === 'assistant' ? extractPresentation(viewMessage.content) : null;
    const { presentation, displaySpeaker } = resolveMessageSpeakerPresentation(viewMessage, basePresentation, toolActivity);
    if (displaySpeaker && role === 'assistant') {
      article.classList.add('has-speaker');
    }
    const emotion = presentation?.emotion || viewMessage.emotion || '';
    const meta = createMessageMeta(viewMessage, role, displaySpeaker, emotion);
    const content = documentObject.createElement('div');
    content.className = 'message-content';
    const rawVisibleContent = toolActivity ? '' : (presentation ? presentation.content : (viewMessage.content || ''));

    renderMessageContent({
      container: content,
      visibleContent: renderAgentActionCards(rawVisibleContent),
      role,
      context: {
        role,
        ...getLightFrontendContext(),
        speaker: displaySpeaker || '',
        portraitBySpeaker: buildSpeakerPortraitMap(state.config)
      },
      messageId: viewMessage.id
    });

    const reasoningDrawer = role === 'assistant' ? createMessageReasoningNode(viewMessage, documentObject) : null;
    const illustrationNode = role === 'assistant' ? createSceneIllustrationNode(viewMessage, documentObject) : null;
    const deltaStripNode = role === 'assistant' ? createTurnDeltaStripNode(viewMessage, documentObject) : null;
    article.append(meta, ...(reasoningDrawer ? [reasoningDrawer] : []), content, ...(illustrationNode ? [illustrationNode] : []), ...(deltaStripNode ? [deltaStripNode] : []));
    const mergedRoleplayPanels = normalizeRoleplayPanelsForPresentation({
      ...(presentation?.panels || {}),
      ...(viewMessage.roleplayPanels || {}),
      ...(toolActivity ? { toolActivity } : {})
    }, { message: viewMessage, presentation });
    const communityPanels = role === 'assistant' ? createCommunityPanelsNode(mergedRoleplayPanels) : null;
    const presentationActions = presentation?.recommendedActions;
    const recommendation = chooseRecommendedActionPresentation(viewMessage, { ...presentation, recommendedActions: presentationActions });
    const actions = createRecommendedActionsNode(filterLegacyRuntimeFallbackActions(recommendation.actions), recommendation.presentation, viewMessage, mergedRoleplayPanels, recommendation.actionOptions);
    const turnClosure = role === 'assistant'
      ? createTurnClosureViewNode({
        message: viewMessage,
        actionsNode: actions,
        auxiliaryPanelsNode: communityPanels,
        committed: committedTurn.committed,
        documentObject
      })
      : null;
    if (turnClosure) article.append(turnClosure);
    article.append(createMessageTools(viewMessage, role));

    return article;
  }

  function createMessageMeta(message, role, displaySpeaker, emotion = '') {
    const meta = documentObject.createElement('div');
    meta.className = 'message-meta';

    const roleText = documentObject.createElement('span');
    roleText.className = 'message-role';
    if (displaySpeaker) {
      roleText.textContent = displaySpeaker;
      roleText.classList.add('speaker-name');
    } else {
      roleText.textContent = role === 'user' ? '你' : '旁白';
    }

    const time = documentObject.createElement('time');
    time.textContent = formatTime(message.createdAt);
    if (message.createdAt) time.dateTime = message.createdAt;

    const speakerCharacter = role === 'assistant'
      ? resolveSpeakerCharacter(state.config, displaySpeaker)
      : null;
    const avatar = speakerCharacter
      ? createCharacterPortraitImage(speakerCharacter, 'message-avatar', speakerCharacter.name, { emotion })
      : null;
    if (avatar) {
      meta.classList.add('has-portrait');
      meta.append(avatar);
    }

    const swipeSwitcher = createSwipeSwitcher(message);
    meta.append(roleText);
    if (swipeSwitcher) meta.append(swipeSwitcher);
    meta.append(createUsageBadge(message.usage), time);

    // 中止留存的 partial 回合：显示中止徽章，提示可通过「续写回复」继续
    if (message.aborted === true && role === 'assistant') {
      const abortedBadge = documentObject.createElement('span');
      abortedBadge.className = 'aborted-badge';
      abortedBadge.textContent = '已中止';
      abortedBadge.title = '生成被手动停止，正文为未完成内容；可使用「续写回复」继续';
      meta.append(abortedBadge);
    }

    if (message.bookmarked && message.bookmarkLabel) {
      const bookmark = documentObject.createElement('span');
      bookmark.className = 'bookmark-badge';
      bookmark.textContent = `🔖 ${message.bookmarkLabel}`;
      meta.append(bookmark);
    }

    return meta;
  }

  function createSwipeSwitcher(message) {
    const swipes = Array.isArray(message.swipes) ? message.swipes : [];
    if (swipes.length <= 1) return null;

    const rawIndex = Number(message.activeSwipeIndex);
    const activeIndex = Number.isInteger(rawIndex) && rawIndex >= 0 && rawIndex < swipes.length
      ? rawIndex
      : 0;
    const switcher = documentObject.createElement('span');
    switcher.className = 'swipe-switcher';

    const previous = documentObject.createElement('button');
    previous.type = 'button';
    previous.className = 'swipe-arrow';
    previous.dataset.swipePrev = message.id;
    previous.textContent = '◀';
    previous.title = '上一个分支';

    const label = documentObject.createElement('span');
    label.className = 'swipe-count';
    label.textContent = `分支 ${activeIndex + 1}/${swipes.length}`;

    const next = documentObject.createElement('button');
    next.type = 'button';
    next.className = 'swipe-arrow';
    next.dataset.swipeNext = message.id;
    next.textContent = '▶';
    next.title = '下一个分支';

    switcher.append(previous, label, next);
    return switcher;
  }

  function createUsageBadge(usage) {
    const badge = documentObject.createElement('span');
    badge.className = 'usage-badge';
    const info = buildUsageBadgePresentation(usage, formatTokenCount);
    if (!info) { badge.hidden = true; return badge; }
    if (info.isHeavy) badge.classList.add('usage-badge--heavy');
    if (info.hasCache) badge.classList.add('usage-badge--cached');
    badge.textContent = info.text;
    badge.title = info.title;
    return badge;
  }

  function createMessageTools(message, role) {
    const wrap = documentObject.createElement('div');
    wrap.className = 'message-tools';
    wrap.append(createToolButton('editMessage', message.id, '编辑'));

    const moreDetails = documentObject.createElement('details');
    moreDetails.className = 'message-tools-more';
    const moreSummary = documentObject.createElement('summary');
    moreSummary.className = 'message-tools-more-trigger';
    moreSummary.textContent = '⋯';
    moreSummary.title = '更多操作（改写、书签、分支等）';
    moreSummary.setAttribute('aria-label', '更多消息操作');
    const moreMenu = documentObject.createElement('div');
    moreMenu.className = 'message-tools-more-menu';
    moreMenu.addEventListener?.('click', () => {
      moreDetails.open = false;
    });
    moreDetails.append(moreSummary, moreMenu);

    if (role === 'assistant') {
      wrap.append(createToolButton('regenerateMessage', message.id, '重生成'));
      appendAssistantDirectorTools({ wrap, moreWrap: moreMenu, messageId: message.id, createToolButton });
    }
    moreMenu.append(
      createToolButton('toggleVisibility', message.id, message.excluded ? '包含' : '排除'),
      createToolButton('toggleBookmark', message.id, message.bookmarked ? '取消书签' : '加书签'),
      createToolButton('forkTimeline', message.id, '分支')
    );

    const speakAvailable = canSpeakMessages();
    const speaking = speakAvailable && isMessageSpeaking(message.id);
    if (speakAvailable && !speaking) {
      const speakButton = createToolButton('speakMessage', message.id, '朗读');
      speakButton.classList.add('speak-button');
      moreMenu.append(speakButton);
    }

    wrap.append(moreDetails);

    // 正在朗读时保持「停止朗读」主位一键直达；绘卷按钮同样保留在主位便于视觉创作
    if (speaking) {
      const speakButton = createToolButton('speakMessage', message.id, '停止朗读');
      speakButton.classList.add('speak-button', 'is-speaking');
      wrap.append(speakButton);
    }
    if (role === 'assistant' && canIllustrateMessages()) {
      wrap.append(createToolButton('illustrateMessage', message.id, message.sceneIllustration?.url ? '重绘插画' : '🎨 绘卷'));
    }
    return wrap;
  }

  function createToolButton(datasetKey, messageId, label) {
    const button = documentObject.createElement('button');
    button.type = 'button';
    button.className = 'tool-button';
    button.dataset[datasetKey] = messageId;
    button.textContent = label;
    return button;
  }

  function createRecommendedActionsNode(actions, actionPresentation = null, message = {}, roleplayPanels = {}, actionOptions = []) {
    return createRecommendedActionsViewNode({
      actions, actionOptions, actionPresentation, message, roleplayPanels,
      characterCard: state.config?.characterCard, session: state.session, documentObject
    });
  }

  function createCommunityPanelsNode(panels = {}) {
    return createCommunityPanelsViewNode(panels, documentObject);
  }

  return { createMessageNode, createMessageTools, createCommunityPanelsNode, createRecommendedActionsNode, createSwipeSwitcher, createUsageBadge };
}
