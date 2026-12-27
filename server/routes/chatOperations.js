import { ApiError } from './http.js';
import { promptBudgetErrorDetail } from './promptError.js';
import { getBackgroundStreamRegistry } from '../services/backgroundStreamRegistry.js';

export const chatOperations = {
  rewriteText,
  impersonateChat,
  sendChat,
  streamChat,
  abortChat,
  getActiveStream,
  attachActiveStream,
  matchMessageRoute,
  editMessage,
  regenerateMessage,
  suggestMessageActions,
  rewriteMessageSelection,
  toggleMessageVisibility,
  switchMessageSwipe,
  toggleMessageBookmark,
  streamContinue
};

async function sendChat({ agentService, body }) {
  try {
    return await agentService.sendMessage({
      sessionId: body.sessionId || 'main',
      content: body.content,
      targetSpeaker: body.targetSpeaker,
      pacingBeat: body.pacingBeat
    });
  } catch (error) {
    throw wrapProviderError(error);
  }
}

async function rewriteText({ agentService, body }) {
  try {
    return await agentService.rewriteText({
      sessionId: body.sessionId || 'main',
      target: body.target || 'chat-input',
      text: body.text,
      instruction: body.instruction
    });
  } catch (error) {
    if (error.message === 'EMPTY_REWRITE_TEXT') throw new ApiError(400, 'EMPTY_REWRITE_TEXT');
    throw wrapProviderError(error);
  }
}

function bindAbortOnDisconnect(res) {
  if (typeof res.on !== 'function') return null;
  const abortController = new AbortController();
  const closeHandler = () => abortController.abort(new Error('CLIENT_DISCONNECTED'));
  res.on('close', closeHandler);
  return {
    signal: abortController.signal,
    detach() {
      if (typeof res.off === 'function') res.off('close', closeHandler);
    }
  };
}

function startNewRun(registry, options) {
  try {
    return registry.startRun(options);
  } catch (error) {
    if (error.code === 'CHAT_ALREADY_RUNNING') throw new ApiError(409, error.code);
    throw error;
  }
}

async function streamChat({ agentService, body, res }) {
  const sessionId = body.sessionId || 'main';
  const registry = getBackgroundStreamRegistry(agentService);
  const job = startNewRun(registry, {
    sessionId,
    kind: 'chat',
    buildErrorPayload: buildStreamErrorPayload,
    runner: ({ onToken, onReasoning, onPhase, onTrace, onTurnReady, onCommitStart, signal }) => (
      agentService.sendMessageStream({
        sessionId,
        content: body.content,
        targetSpeaker: body.targetSpeaker,
        hideUserMessage: body.hideUserMessage === true,
        pacingBeat: body.pacingBeat,
        onToken,
        onReasoning,
        onPhase,
        onTrace,
        onTurnReady,
        onCommitStart,
        signal
      })
    )
  });
  await registry.pipeJobToSse(job, res, { replay: false, writeSse });
}

async function streamContinue({ agentService, body, res }) {
  const sessionId = body.sessionId || 'main';
  const registry = getBackgroundStreamRegistry(agentService);
  const job = startNewRun(registry, {
    sessionId,
    kind: 'continue',
    buildErrorPayload: buildStreamErrorPayload,
    runner: ({ onToken, onReasoning, onPhase, onTrace, onTurnReady, onCommitStart, signal }) => (
      agentService.continueMessage({
        sessionId,
        onToken,
        onReasoning,
        onPhase,
        onTrace,
        onTurnReady,
        onCommitStart,
        signal
      })
    )
  });
  await registry.pipeJobToSse(job, res, { replay: false, writeSse });
}

function abortChat({ agentService, body }) {
  return getBackgroundStreamRegistry(agentService).abort(body?.sessionId || 'main', body?.runId);
}

function getActiveStream({ agentService, sessionId }) {
  return getBackgroundStreamRegistry(agentService).getStatus(sessionId || 'main');
}

async function attachActiveStream({ agentService, sessionId, runId, res }) {
  const registry = getBackgroundStreamRegistry(agentService);
  const job = registry.getJob(sessionId || 'main');
  if (!job || (runId && runId !== job.runId)) throw new ApiError(404, 'NO_ACTIVE_STREAM');
  await registry.pipeJobToSse(job, res, { replay: true, writeSse });
}

function buildStreamErrorPayload(error) {
  const payload = { error: resolveProviderErrorCode(error) };
  if (promptBudgetErrorDetail(error)) payload.detail = promptBudgetErrorDetail(error);
  if (error?.code === 'GENERATION_ABORTED' && error.partialMessage) {
    payload.aborted = true;
    payload.partialMessageId = error.partialMessage.id;
  }
  return payload;
}

function resolveProviderErrorCode(error) {
  const message = String(error?.message || '');
  if (['PROMPT_BUDGET_INSUFFICIENT', 'CONTINUITY_REPAIR_FAILED', 'AGREEMENT_REPAIR_FAILED'].includes(error?.code)) return error.code;
  if (message === 'NO_ACTIVE_PROVIDER') return 'NO_ACTIVE_PROVIDER';
  if (error?.code === 'GENERATION_ABORTED' || message === 'GENERATION_ABORTED') return 'GENERATION_ABORTED';
  if (message.startsWith('PROVIDER_REASONING_ONLY_RESPONSE')) return 'PROVIDER_REASONING_ONLY_RESPONSE';
  if (message === 'PROVIDER_EMPTY_RESPONSE') return 'PROVIDER_EMPTY_RESPONSE';
  if (/insufficient_user_quota|quota[^\n]*exhaust|额度不足|剩余额度/i.test(message)) {
    return 'PROVIDER_QUOTA_EXHAUSTED';
  }
  return 'PROVIDER_ERROR';
}

function wrapProviderError(error) {
  const code = resolveProviderErrorCode(error);
  const status = ['NO_ACTIVE_PROVIDER', 'PROMPT_BUDGET_INSUFFICIENT'].includes(code) ? 409 : 502;
  throw new ApiError(status, code, promptBudgetErrorDetail(error));
}

function writeSse(res, event, data) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

async function editMessage({ agentService, body, messageId }) {
  try {
    return await agentService.editMessage({
      sessionId: body.sessionId || 'main',
      messageId,
      content: body.content
    });
  } catch (error) {
    if (error.message === 'MESSAGE_NOT_FOUND') throw new ApiError(404, 'MESSAGE_NOT_FOUND');
    throw wrapProviderError(error);
  }
}

async function impersonateChat({ agentService, body }) {
  try {
    return await agentService.impersonateUser({
      sessionId: body.sessionId || 'main',
      draftHint: body.draftHint || ''
    });
  } catch (error) {
    throw wrapProviderError(error);
  }
}

async function regenerateMessage({ agentService, body, messageId }) {
  try {
    return await agentService.regenerateAssistantMessage({
      sessionId: body.sessionId || 'main',
      messageId,
      directorGuidance: body.directorGuidance || ''
    });
  } catch (error) {
    if (error.message === 'MESSAGE_NOT_FOUND') throw new ApiError(404, 'MESSAGE_NOT_FOUND');
    if (error.message === 'MESSAGE_NOT_ASSISTANT') throw new ApiError(400, 'MESSAGE_NOT_ASSISTANT');
    throw wrapProviderError(error);
  }
}

async function suggestMessageActions({ agentService, body, messageId }) {
  try {
    return await agentService.suggestMessageActions({
      sessionId: body.sessionId || 'main',
      messageId,
      force: body.force === true
    });
  } catch (error) {
    if (error.message === 'MESSAGE_NOT_FOUND') throw new ApiError(404, 'MESSAGE_NOT_FOUND');
    if (error.message === 'MESSAGE_NOT_ASSISTANT') throw new ApiError(400, 'MESSAGE_NOT_ASSISTANT');
    throw wrapProviderError(error);
  }
}

async function rewriteMessageSelection({ agentService, body, messageId }) {
  try {
    return await agentService.rewriteMessageSelection({
      sessionId: body.sessionId || 'main',
      messageId,
      selectedText: body.selectedText,
      instruction: body.instruction || ''
    });
  } catch (error) {
    if (error.message === 'MESSAGE_NOT_FOUND') throw new ApiError(404, 'MESSAGE_NOT_FOUND');
    if (error.message === 'MESSAGE_NOT_ASSISTANT') throw new ApiError(400, 'MESSAGE_NOT_ASSISTANT');
    if (error.message === 'SELECTION_NOT_FOUND') throw new ApiError(400, 'SELECTION_NOT_FOUND');
    throw wrapProviderError(error);
  }
}

async function toggleMessageVisibility({ agentService, body, messageId }) {
  try {
    return await agentService.toggleMessageVisibility({
      sessionId: body.sessionId || 'main',
      messageId
    });
  } catch (error) {
    if (error.message === 'MESSAGE_NOT_FOUND') throw new ApiError(404, 'MESSAGE_NOT_FOUND');
    throw new ApiError(500, 'INTERNAL_ERROR');
  }
}

async function switchMessageSwipe({ agentService, body, messageId }) {
  try {
    return await agentService.switchMessageSwipe({
      sessionId: body.sessionId || 'main',
      messageId,
      swipeIndex: body.swipeIndex
    });
  } catch (error) {
    if (error.message === 'MESSAGE_NOT_FOUND') throw new ApiError(404, 'MESSAGE_NOT_FOUND');
    if (error.message === 'NO_SWIPES_AVAILABLE') throw new ApiError(400, 'NO_SWIPES_AVAILABLE');
    if (error.message === 'INVALID_SWIPE_INDEX') throw new ApiError(400, 'INVALID_SWIPE_INDEX');
    throw new ApiError(500, 'INTERNAL_ERROR');
  }
}

async function toggleMessageBookmark({ agentService, body, messageId }) {
  try {
    return await agentService.toggleMessageBookmark({
      sessionId: body.sessionId || 'main',
      messageId,
      label: body.label
    });
  } catch (error) {
    if (error.message === 'MESSAGE_NOT_FOUND') throw new ApiError(404, 'MESSAGE_NOT_FOUND');
    throw new ApiError(500, 'INTERNAL_ERROR');
  }
}

function matchMessageRoute(pathname) {
  const editMatch = pathname.match(/^\/api\/messages\/([^/]+)$/);
  if (editMatch) return { action: 'edit', messageId: decodeURIComponent(editMatch[1]) };
  const regenerateMatch = pathname.match(/^\/api\/messages\/([^/]+)\/regenerate$/);
  if (regenerateMatch) return { action: 'regenerate', messageId: decodeURIComponent(regenerateMatch[1]) };
  const suggestMatch = pathname.match(/^\/api\/messages\/([^/]+)\/suggest-actions$/);
  if (suggestMatch) return { action: 'suggest-actions', messageId: decodeURIComponent(suggestMatch[1]) };
  const rewriteSelMatch = pathname.match(/^\/api\/messages\/([^/]+)\/rewrite-selection$/);
  if (rewriteSelMatch) return { action: 'rewrite-selection', messageId: decodeURIComponent(rewriteSelMatch[1]) };
  const visibilityMatch = pathname.match(/^\/api\/messages\/([^/]+)\/visibility$/);
  if (visibilityMatch) return { action: 'visibility', messageId: decodeURIComponent(visibilityMatch[1]) };
  const swipeMatch = pathname.match(/^\/api\/messages\/([^/]+)\/swipe$/);
  if (swipeMatch) return { action: 'swipe', messageId: decodeURIComponent(swipeMatch[1]) };
  const bookmarkMatch = pathname.match(/^\/api\/messages\/([^/]+)\/bookmark$/);
  if (bookmarkMatch) return { action: 'bookmark', messageId: decodeURIComponent(bookmarkMatch[1]) };
  return null;
}
