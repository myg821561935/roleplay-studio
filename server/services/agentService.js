import { inspectJourney, reconcileJourneyMenu } from '../agent/journeyGuard.js';
import { buildActionSuggesterMessages, parseActionSuggesterResponse } from '../agent/actionSuggester.js';
import {
  auditDraftContinuity,
  buildPipelineReport,
  healContinuityDraft,
  resolveNarrativePipelineMode,
  runStageManagerPreflight,
  settleTurnStateWithFastBrain,
  verifiedLocationReply,
  replayPromiseUpdates
} from '../agent/multiAgentNarrativePipeline.js';
import { agreementScope, enforceAgreementReply, inspectAgreementReply } from '../agent/agreementGuard.js';
import { renderTurnGrounding } from '../agent/turnGrounding.js';
import { resolveProtagonistIdentity, normalizeProtagonistPresentation } from '../agent/protagonistIdentity.js';
import { attachNarrativeQuality, inspectNarrativeQuality } from '../agent/narrativeQuality.js';
import { buildFactEvidenceContext } from '../agent/factProvenance.js';
import { resolveEnhancements } from '../agent/enhancements.js';
import { BackgroundMaintenance } from './backgroundMaintenance.js';
import { assemblePrompt } from '../agent/promptAssembler.js';
import { estimateTokens } from '../agent/token.js';
import { selectGroupSpeaker } from '../agent/groupSpeakerSelector.js';
import { buildSummaryPrompt, parseSummaryResult, shouldSummarize } from '../agent/summaryScheduler.js';
import { applyFactExtractionResult, buildFactExtractionPrompt, normalizeDynamicWorldBookEntries, prepareExtractedFacts } from '../agent/factExtractor.js';
import { worldBookIdentity } from '../agent/factCards.js';
import { VectorMemoryService } from '../agent/vectorMemory.js';
import { resolveNarrativeContext } from '../agent/narrativeControl.js';
import { parseRoleplayResponse } from '../agent/roleplayResponse.js';
import { inferSpeakerEmotion } from '../agent/emotionClassifier.js';
import {
  findLatestMeaningfulUserMessage,
  isContinuationSignal
} from '../agent/interactionContract.js';
import { extractActionEnvelope } from '../simulation/actionProtocol.js';
import {
  buildTurnFrameStateEnvelope,
  materializeTurnFramePanels,
  resolveNarrativeTurnFrame,
  turnFrameAllowsFactAdmission
} from '../agent/turnFrame.js';
import { applyPromptTransforms } from '../compat/lightFrontendRuntime.js';
import {
  buildEditableSessionConfig,
  hasCompleteSessionConfig
} from '../config/sessionScopedConfig.js';
import { WorldSimulationService } from './worldSimulationService.js';
import { MemoryService } from '../memory/memoryService.js';
import {
  filterNarrativeContextMessages,
  validateNarrativeHardFacts
} from '../memory/narrativeRepair.js';
import {
  forkTimeline,
  switchTimelineBranch,
  renameTimelineBranch,
  deleteTimelineBranch,
  compareTimelineBranches,
  listTimelineBranches
} from '../agent/timelineStore.js';
import { ensureEventLog } from '../agent/sessionEventLog.js';
import { BASELINE_MESSAGE_ID, matchesCheckpoint } from '../storage/sqliteStateTimeMachine.js';
import { buildTurnViewSnapshot } from '../agent/turnViewSnapshot.js';
import {
  getActiveProvider,
  getProviderChain,
  getProviderForTask,
  isAbortError,
  isPlainObject
} from './agent/providerRouting.js';
import {
  callMcpToolByName,
  listConnectedMcpTools,
  runCompleteWithFallback,
  runCompleteWithToolLoop,
  runStreamWithFallback
} from './agent/providerTransport.js';
import {
  appendUsageLedgerEntry,
  buildUsageSnapshot,
  linkUsageLedgerEntry,
  recordPromptRuntime
} from './agent/usageLedger.js';
import {
  buildImpersonateMessages,
  buildPartialSelectionRewriteMessages,
  buildRecommendedActionContext,
  buildRewriteMessages,
  cleanRewriteText,
  normalizeRewriteTarget
} from './agent/rewritePrompt.js';
import {
  applyAssistantMvuUpdate,
  applySessionLifecycle,
  createHiddenBlockStreamFilter,
  emptyRecommendationPlan,
  parseAssistantOutput,
  resolveRecommendationPlan
} from './agent/outputParsing.js';
import {
  applyConsistencyNotice,
  applySwipeMetadata,
  applyTurnStatePostProcessing,
  buildCanonicalSourceDigest,
  chunkText,
  clearMessageWorldUpdate,
  consistencyConflictDetail,
  createMessage,
  emptySwipeMetadata,
  findMessageIndex,
  mergeActionEnvelopes,
  mergeRoleplayPanels,
  metadataFromMessage,
  normalizeSwipeMetadata,
  normalizeSwipes,
  skippedLifecycle,
  buildContinuationRetrievalQuery,
  emitStreamPhase,
  isJourneySetupContent
} from './agent/turnStateHelpers.js';

const MAX_CONSECUTIVE_SUMMARY_FAILURES = 3;
// 中止留存的可见正文下限：低于该长度视为尚未开始有效生成，静默丢弃
const MIN_ABORTED_PARTIAL_CHARS = 12;
// “继续推进”是交互语义，不是空白用户消息。统一传入安全、非叙事的
// 指令，让 PromptAssembler 在保留上一回合的同时明确模型从其落点继续。
const CONTINUATION_PROMPT_MESSAGE = '[玩家请求继续推进：从上一条正文已经发生的最后事实之后，沿用原有文风自然推进并写出行动的实质后果；禁止复述、改写或重演上一条正文，不替玩家行动、发言或作决定。若形成真实未决节点，请交还选择权。]';

export class AgentService {
  constructor({ configService, sessionService, providerClient, vectorMemoryService, memoryService, dataBankService = null, worldSimulationService, mcpRegistry, stateTimeMachine = null, agentRuntime = process.env.ROLEPLAY_AGENT_RUNTIME || 'native' }) {
    if (!['native', 'pi'].includes(agentRuntime)) throw new Error('ROLEPLAY_AGENT_RUNTIME must be native or pi');
    this.agentRuntime = agentRuntime;
    this.configService = configService;
    this.sessionService = sessionService;
    this.providerClient = providerClient;
    this.vectorMemoryService = vectorMemoryService || new VectorMemoryService({ configService, fetchImpl: fetch });
    this.memoryService = memoryService || new MemoryService({ vectorMemoryService: this.vectorMemoryService, dataBankService });
    this.worldSimulationService = worldSimulationService || new WorldSimulationService({ sessionService });
    this.mcpRegistry = mcpRegistry || null;
    this.stateTimeMachine = stateTimeMachine || this.sessionService?.stateTimeMachine || null;
    this.sessionLocks = new Map();
    this.backgroundMaintenance = new BackgroundMaintenance(this);
  }

  /**
   * 会话级互斥锁：同一会话的读-改-写操作串行执行，
   * 避免并发生成/编辑时互相覆盖整份会话数据。
   */
  withSessionLock(sessionId, fn) {
    if (typeof this.sessionService?.withSessionLock === 'function') {
      return this.sessionService.withSessionLock(sessionId || 'main', fn);
    }
    const key = String(sessionId || 'main');
    const previous = this.sessionLocks.get(key) || Promise.resolve();
    const run = previous.then(() => fn());
    const tail = run.then(() => undefined, () => undefined);
    this.sessionLocks.set(key, tail);
    tail.then(() => {
      if (this.sessionLocks.get(key) === tail) this.sessionLocks.delete(key);
    });
    return run;
  }

  /**
   * 在 assemblePrompt 前调用：增量索引 session.messages + 用 userMessage 做向量检索
   * 兼容旧调用名；实际由统一 MemoryService 返回情节、向量与图谱检索上下文。
   */
  async maybeRetrieveVectorMemory({ session, userMessage, excludeMessageIds = [] }) {
    if (!resolveEnhancements(session.settings).memoryRecall) return { vectorHits: [], vectorEnabled: false, memoryContext: null };
    const memoryContext = await this.memoryService.retrieveContext({
      session,
      userMessage,
      excludeMessageIds
    });
    return {
      vectorHits: memoryContext.vectorHits,
      vectorEnabled: memoryContext.vectorEnabled,
      memoryContext
    };
  }

  async resolveSessionConfig(session, globalConfigOverride) {
    const globalConfig = globalConfigOverride || await this.configService.getAll();
    const activeConfig = buildEditableSessionConfig(globalConfig, session);
    if (!hasCompleteSessionConfig(session.config)) {
      session.config = activeConfig;
      await this.sessionService.saveSession(session);
    }
    return activeConfig;
  }

  async prepareChatContext({ sessionId, taskKey = 'chat' }) {
    const [globalConfig, session] = await Promise.all([
      this.configService.getAll(),
      this.sessionService.getSession(sessionId)
    ]);
    const activeConfig = await this.resolveSessionConfig(session, globalConfig);
    if (taskKey === 'chat') {
      const moduleTokens = (Array.isArray(activeConfig.promptModules) ? activeConfig.promptModules : [])
        .filter((module) => module && module.enabled !== false)
        .reduce((sum, module) => sum + estimateTokens(module.content || ''), 0);
      const constantLoreTokens = (Array.isArray(activeConfig.worldBook) ? activeConfig.worldBook : [])
        .filter((entry) => entry && entry.enabled !== false && entry.constant === true)
        .reduce((sum, entry) => sum + estimateTokens(entry.content || ''), 0);
      const card = activeConfig.characterCard || {};
      const cardTokens = estimateTokens([
        card.description,
        card.personality,
        card.scenario,
        card.firstMessage ?? card.first_mes,
        card.systemPrompt ?? card.system_prompt
      ].filter(Boolean).join('\n'));
      const baselineTokens = moduleTokens + constantLoreTokens + cardTokens;
      const currentBudget = Number(session.settings?.maxPromptTokens || 0);
      if (currentBudget === 8000 && baselineTokens > 3000) {
        session.settings = {
          ...(session.settings || {}),
          maxPromptTokens: Math.max(48000, Math.ceil((baselineTokens * 2.8) / 1000) * 1000)
        };
      }
    }
    this.worldSimulationService.prepareSession(session, {
      characterCard: activeConfig.characterCard,
      characterPresets: activeConfig.characterPresets,
      groupMembers: activeConfig.groupMembers,
      worldSystems: activeConfig.worldSystems
    });
    const provider = getProviderForTask(globalConfig, session, taskKey);
    const fallbackChain = getProviderChain(globalConfig, session, provider, taskKey).slice(1);
    return { globalConfig, session, activeConfig, provider, fallbackChain };
  }

  async sendMessage({ sessionId = 'main', content, targetSpeaker, pacingBeat = '' }) {
    const { globalConfig, session, activeConfig, provider, fallbackChain } = await this.prepareChatContext({ sessionId, taskKey: 'chat' });
    const continuation = isContinuationSignal(content);

    const userMessage = createMessage('user', content, {
      kind: continuation ? 'continuation' : isJourneySetupContent(content) ? 'journey-setup' : 'chat'
    });
    const userLifecycle = applySessionLifecycle(session, activeConfig.lightFrontend, 'onUser');
    const { vectorHits, memoryContext } = await this.maybeRetrieveVectorMemory({
      session,
      userMessage: continuation
        ? buildContinuationRetrievalQuery(session.messages, userMessage.content)
        : userMessage.content
    });
    const preflight = await this.preparePipelinePreflight({
      session,
      globalConfig,
      activeConfig,
      userMessage,
      resolvedSpeaker: targetSpeaker || '',
      pacingBeat,
      continuation
    });
    const { assistantMessage, assembled, actionEnvelope, actionError, selfHealSummary } = await this.generateAssistantMessage({
      config: activeConfig,
      session,
      provider,
      userMessage,
      groupMembers: activeConfig.groupMembers,
      targetSpeaker,
      templates: globalConfig.macroTemplates,
      customArrays: globalConfig.customArrays,
      fallbackChain,
      vectorHits,
      memoryContext,
      pipelinePreflight: preflight,
      generationType: continuation ? 'continue' : 'normal',
      pacingBeat,
      lifecyclePatches: userLifecycle.envelopes,
      lifecycleReports: [userLifecycle.report]
    });

    await this.maybeSettlePipelineTurn({
      preflight,
      selfHealSummary,
      session,
      globalConfig,
      userMessage,
      assistantMessage
    });

    await this.commitAssistantTurn({
      session,
      userMessage,
      assistantMessage,
      actionEnvelope,
      actionError,
      assembled,
      activeConfig,
      speaker: targetSpeaker || assistantMessage.speaker,
      provider,
      globalConfig
    });
    return {
      session,
      reply: assistantMessage,
      debug: assembled
    };
  }

  async sendMessageStream({ sessionId = 'main', content, targetSpeaker, hideUserMessage = false, pacingBeat = '', onToken, onReasoning = null, onPhase, onTrace = null, onTurnReady, onCommitStart, signal = null }) {
    const { globalConfig, session, activeConfig, provider, fallbackChain } = await this.prepareChatContext({ sessionId, taskKey: 'chat' });
    const continuation = isContinuationSignal(content);
    const userMessage = createMessage('user', content, {
      kind: continuation ? 'continuation' : isJourneySetupContent(content) ? 'journey-setup' : 'chat',
      hiddenFromChat: hideUserMessage
    });
    const memoryBeforeGeneration = structuredClone(session.memory || {});
    const userLifecycle = applySessionLifecycle(session, activeConfig.lightFrontend, 'onUser');
    const { vectorHits, memoryContext } = await this.maybeRetrieveVectorMemory({
      session,
      userMessage: continuation
        ? buildContinuationRetrievalQuery(session.messages, userMessage.content)
        : userMessage.content
    });
    this.worldSimulationService.prepareInteraction({ session, userMessage, generationType: continuation ? 'continue' : 'normal' });
    // 群聊发言者决策（p2-03b）：未指定时按策略选择（加权随机/顺序轮转），
    // 使「# 当前发言角色」指令与期望发言者一致，不再依赖模型自由发挥
    const speakerSelection = selectGroupSpeaker({
      groupMembers: activeConfig.groupMembers,
      characterCard: activeConfig.characterCard,
      messages: session.messages,
      targetSpeaker,
      userMessage: userMessage.content,
      presentActorNames: collectPresentActorNamesForSpeaker(session),
      activationStrategy: activeConfig.settings?.groupSpeakerStrategy || session.settings?.groupSpeakerStrategy
    });
    const resolvedStreamSpeaker = speakerSelection.speaker;
    const preflight = await this.preparePipelinePreflight({
      session,
      globalConfig,
      activeConfig,
      userMessage,
      resolvedSpeaker: resolvedStreamSpeaker,
      pacingBeat,
      continuation,
      signal
    });
    signal?.throwIfAborted();
    const assembled = assemblePrompt({
      promptModules: activeConfig.promptModules,
      characterCard: activeConfig.characterCard,
      worldBook: activeConfig.worldBook,
      memory: session.memory,
      authoring: session.authoring,
      messages: session.messages,
      userMessage: continuation ? CONTINUATION_PROMPT_MESSAGE : userMessage.content,
      persona: activeConfig.persona,
      groupMembers: activeConfig.groupMembers,
      targetSpeaker: resolvedStreamSpeaker,
      templates: globalConfig.macroTemplates,
      customArrays: globalConfig.customArrays,
      vectorHits,
      memoryContext,
      lightFrontend: activeConfig.lightFrontend,
      activationContext: { seed: session.id || sessionId, generationType: continuation ? 'continue' : 'normal' },
      options: {
        ...session.settings,
        narrativePipelineMode: preflight.mode,
        pureProseWriter: preflight.pureProseWriter,
        stageGuardrailCount: preflight.guardrailCount,
        ...(pacingBeat ? { pacingBeat } : {}),
        ...(preflight.stageManagerBrief ? { stageManagerBrief: preflight.stageManagerBrief } : {})
      }
    });
    if (typeof onTrace === 'function' && (assembled.sections?.cognitivePlan || preflight.outline)) {
      await onTrace({
        ...(assembled.sections?.cognitivePlan || {}),
        ...(preflight.outline ? { coDirectorOutline: preflight.outline } : {})
      });
    }

    const guardedAgreement = ['self-heal', 'dual'].includes(preflight.mode) || !!assembled.journey || agreementScope(session.memory, userMessage, session.settings).active || !!renderTurnGrounding(session.memory, userMessage);
    const streamFilter = createHiddenBlockStreamFilter(onToken);
    let assistantResult;
    try {
      assistantResult = await this.completeAssistantContentStream({
        provider,
        messages: assembled.messages,
        onToken: guardedAgreement ? async () => {} : streamFilter.push,
        onReasoning,
        fallbackChain,
        taskKey: 'chat',
        signal
      });
    } catch (error) {
      // 用户主动中止：已生成的可见正文留存为 aborted 消息（SillyTavern 停止语义），
      // 不执行 MVU / 世界模拟 / 记忆维护，跳过一致性判定（半截内容无法可靠解析协议块）
      if (isAbortError(error) || signal?.aborted) {
        const partialContent = streamFilter.getVisibleText().trim();
        if (partialContent.length < MIN_ABORTED_PARTIAL_CHARS) throw error;
        const abortedMessage = createMessage('assistant', partialContent, {
          aborted: true,
          abortedAt: new Date().toISOString(),
          abortReason: 'user-stopped',
          worldBookActivation: assembled.sections.worldBookActivation,
          usage: buildUsageSnapshot({ provider, assembled, content: partialContent, providerResult: null })
        });
        session.memory = memoryBeforeGeneration;
        session.messages.push(userMessage, abortedMessage);
        session.updatedAt = new Date().toISOString();
        await this.sessionService.saveSession(session);
        const abortError = new Error('GENERATION_ABORTED');
        abortError.code = 'GENERATION_ABORTED';
        abortError.partialMessage = abortedMessage;
        throw abortError;
      }
      throw error;
    }
    assistantResult = await this.guardAgreementResult({ assistantResult, session, userMessage, assembled, provider, fallbackChain, signal });
    const healOutcome = await this.maybeSelfHealAssistantResult({
      preflight,
      assistantResult,
      session,
      activeConfig,
      userMessage,
      assembled,
      provider,
      fallbackChain,
      signal,
      onPhase
    });
    assistantResult = healOutcome.assistantResult;
    if (guardedAgreement) await streamFilter.push(assistantResult.content);
    await streamFilter.end();
    await emitStreamPhase(onPhase, 'finalizing');
    const finalized = this.finalizeAssistantTurn({
      config: activeConfig,
      session,
      provider,
      userMessage,
      groupMembers: activeConfig.groupMembers,
      resolvedSpeaker: resolvedStreamSpeaker,
      assembled,
      assistantResult,
      memoryBeforeGeneration,
      generationType: continuation ? 'continue' : 'normal',
      pacingBeat,
      lifecyclePatches: userLifecycle.envelopes,
      lifecycleReports: [userLifecycle.report]
    });
    await this.maybeSettlePipelineTurn({
      preflight,
      selfHealSummary: healOutcome.selfHealSummary,
      session,
      globalConfig,
      userMessage,
      assistantMessage: finalized.assistantMessage,
      signal,
      onPhase
    });
    await this.commitAssistantTurn({
      session,
      userMessage,
      ...finalized,
      onCommitStart,
      signal,
      activeConfig,
      speaker: resolvedStreamSpeaker || finalized.assistantMessage.speaker,
      provider,
      globalConfig,
      onCommitted: typeof onTurnReady === 'function'
        ? ({ session: committedSession, assistantMessage: committedMessage }) => onTurnReady({
          session: committedSession,
          reply: committedMessage
        })
        : null
    });
    return { session, reply: finalized.assistantMessage, debug: finalized.assembled };
  }

  async completeAssistantContentStream({ provider, messages, onToken, onReasoning = null, fallbackChain = [], taskKey = 'chat', signal = null }) {
    if (this.agentRuntime === 'pi') return this.completeWithToolLoop({ provider, messages, onToken, onReasoning, fallbackChain, taskKey, signal });
    const mcpTools = await this.listMcpTools();
    if (mcpTools.length) {
      if (signal?.aborted) {
        const abortError = new Error('GENERATION_ABORTED');
        abortError.code = 'GENERATION_ABORTED';
        throw abortError;
      }
      return this.completeWithToolLoop({
        provider, fallbackChain, messages, taskKey, tools: mcpTools, onToken, onReasoning, signal
      });
    }

    if (typeof this.providerClient.stream === 'function') {
      const result = await this.streamWithFallback({
        primaryProvider: provider,
        fallbackChain,
        messages,
        onToken,
        onReasoning,
        taskKey,
        signal
      });
      return result;
    }

    const result = await this.completeWithFallback({
      primaryProvider: provider,
      fallbackChain,
      messages,
      taskKey, signal
    });
    const actionParsed = extractActionEnvelope(result.content);
    const presentation = parseRoleplayResponse(actionParsed.content);
    for (const token of chunkText(presentation.content)) {
      signal?.throwIfAborted();
      await onToken?.(token);
    }
    return result;
  }

  async editMessage({ sessionId = 'main', messageId, content }) {
    const { globalConfig, session, activeConfig, provider, fallbackChain } = await this.prepareChatContext({ sessionId, taskKey: 'chat' });
    const index = findMessageIndex(session, messageId);
    const message = session.messages[index];

    if (message.role === 'assistant') {
      message.swipes = normalizeSwipes(message.swipes, message.content);
      const newContent = String(content || '');
      if (!message.swipes.includes(newContent)) message.swipes.push(newContent);
      message.content = newContent;
      message.activeSwipeIndex = Math.max(0, message.swipes.indexOf(message.content));
      message.swipeMetadata = normalizeSwipeMetadata(message, message.swipes);
      message.swipeMetadata[message.activeSwipeIndex] = emptySwipeMetadata();
      clearMessageWorldUpdate(message);
      message.updatedAt = new Date().toISOString();
      session.messages = session.messages.slice(0, index + 1);
      this.invalidateVectorIndex(session);
      this.restoreSessionStateToHistory(session, session.messages.slice(0, index));
      session.turnViewSnapshot = buildTurnViewSnapshot({ session, assistantMessage: message });
      session.updatedAt = new Date().toISOString();
      await this.sessionService.saveSession(session, {
        invalidateAfter: index + 1,
        checkpoints: [{ message, triggerKind: 'edit-assistant' }]
      });
      return { session, reply: message };
    }

    if (message.role !== 'user') throw new Error('UNSUPPORTED_MESSAGE_ROLE');

    message.swipes = normalizeSwipes(message.swipes, message.content);
    const newContent = String(content || '');
    if (!message.swipes.includes(newContent)) message.swipes.push(newContent);
    message.content = newContent;
    message.activeSwipeIndex = Math.max(0, message.swipes.indexOf(message.content));
    message.updatedAt = new Date().toISOString();
    session.messages = session.messages.slice(0, index + 1);
    this.invalidateVectorIndex(session);
    this.restoreSessionStateToHistory(session, session.messages.slice(0, index));

    const { vectorHits, memoryContext } = await this.maybeRetrieveVectorMemory({
      session,
      userMessage: message.content
    });
    const userLifecycle = applySessionLifecycle(session, activeConfig.lightFrontend, 'onUser');
    const preflight = await this.preparePipelinePreflight({
      session, globalConfig, activeConfig, userMessage: message, continuation: isContinuationSignal(message.content)
    });
    const { assistantMessage, assembled, actionEnvelope, actionError, selfHealSummary } = await this.generateAssistantMessage({
      config: activeConfig,
      pipelinePreflight: preflight,
      lifecyclePatches: userLifecycle.envelopes,
      lifecycleReports: [userLifecycle.report],
      session,
      provider,
      userMessage: message,
      groupMembers: activeConfig.groupMembers,
      templates: globalConfig.macroTemplates,
      customArrays: globalConfig.customArrays,
      fallbackChain,
      vectorHits,
      memoryContext,
      promptMessages: session.messages.slice(0, -1)
    });

    await this.maybeSettlePipelineTurn({
      preflight, selfHealSummary, session, globalConfig, userMessage: message, assistantMessage
    });
    await this.commitAssistantTurn({
      session,
      userMessage: message,
      assistantMessage,
      actionEnvelope,
      actionError,
      assembled,
      activeConfig,
      speaker: assistantMessage.speaker,
      provider,
      globalConfig,
      appendUserMessage: false,
      invalidateAfter: index
    });
    return { session, reply: assistantMessage, debug: assembled };
  }

  async switchMessageSwipe({ sessionId = 'main', messageId, swipeIndex }) {
    const session = await this.sessionService.getSession(sessionId);
    const index = findMessageIndex(session, messageId);
    const message = session.messages[index];
    const swipes = normalizeSwipes(message.swipes, message.content);
    if (!swipes.length) throw new Error('NO_SWIPES_AVAILABLE');
    const targetIndex = Number(swipeIndex);
    if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= swipes.length) {
      throw new Error('INVALID_SWIPE_INDEX');
    }
    message.swipes = swipes;
    message.swipeMetadata = normalizeSwipeMetadata(message, swipes);
    message.activeSwipeIndex = targetIndex;
    message.content = swipes[targetIndex];
    applySwipeMetadata(message, message.swipeMetadata[targetIndex]);
    if (Array.isArray(message.recommendedActions) && message.recommendedActions.length && !message.recommendedActionPresentation) {
      message.recommendedActionPresentation = { title: '天机选项', source: 'swipe-restored' };
    }
    message.updatedAt = new Date().toISOString();
    // A checkpoint for an earlier swipe does not contain the rest of the visible branch.
    this.restoreSessionStateToHistory(session, session.messages.slice(0, index + 1));
    const tail = session.messages.at(-1);
    session.turnViewSnapshot = tail?.role === 'assistant' ? buildTurnViewSnapshot({ session, assistantMessage: tail }) : null;
    session.updatedAt = new Date().toISOString();
    this.invalidateVectorIndex(session);
    await this.sessionService.saveSession(session, {
      invalidateAfter: index + 1,
      checkpoints: tail?.role === 'assistant' && !tail.contextExcluded && !tail.aborted
        ? [{ message: tail, triggerKind: 'swipe' }] : []
    });
    return { session };
  }

  async suggestMessageActions({ sessionId = 'main', messageId, force = false }) {
    const [globalConfig, session] = await Promise.all([
      this.configService.getAll(),
      this.sessionService.getSession(sessionId)
    ]);
    const index = findMessageIndex(session, messageId);
    const assistantMessage = session.messages[index];
    if (assistantMessage.role !== 'assistant') throw new Error('MESSAGE_NOT_ASSISTANT');

    const source = String(assistantMessage.recommendedActionPresentation?.source || '').trim();
    const hasActions = Array.isArray(assistantMessage.recommendedActions) && assistantMessage.recommendedActions.length >= 2;
    if (!force && hasActions && ['community-choice-block', 'model-recommended-actions', 'llm-action-suggester'].includes(source)) {
      return { session, reply: assistantMessage, suggested: false, skipped: true };
    }

    const activeConfig = await this.resolveSessionConfig(session, globalConfig);
    const userMessage = [...session.messages.slice(0, index)].reverse().find((m) => m?.role === 'user') || null;
    const primaryBase = getProviderForTask(globalConfig, session, 'suggest');
    const fallbackBases = getProviderChain(globalConfig, session, primaryBase, 'suggest').slice(1);
    const tuneForSuggest = (provider) => ({
      ...provider,
      reasoningMode: 'disabled',
      maxTokens: Math.min(Math.max(Number(provider.maxTokens || 800), 512), 1024),
      temperature: 0.78
    });
    const primaryProvider = tuneForSuggest(primaryBase);
    const fallbackChain = fallbackBases.map(tuneForSuggest);
    const messages = buildActionSuggesterMessages({
      session,
      assistantMessage,
      userMessage,
      characterCard: activeConfig.characterCard,
      persona: activeConfig.persona,
      avoidActions: force ? (assistantMessage.recommendedActions || []) : []
    });
    const result = await this.completeWithFallback({
      primaryProvider,
      fallbackChain,
      messages,
      taskKey: 'suggest'
    });
    const usage = buildUsageSnapshot({ provider: primaryProvider, messages, content: result.content, providerResult: result });
    appendUsageLedgerEntry(session, {
      taskKey: 'suggest',
      messageId: assistantMessage.id,
      usage,
      routing: result.routing
    });

    const fallbackTitle = assistantMessage.recommendedActionPresentation?.title || (session.messages.some((m) => /天机选项|天机抉择/u.test(String(m?.content || ''))) ? '天机选项' : '下一步行动');
    const parsed = parseActionSuggesterResponse(result.content, { fallbackTitle });
    if (!parsed) {
      session.updatedAt = new Date().toISOString();
      await this.sessionService.saveSession(session);
      return { session, reply: assistantMessage, suggested: false, usage };
    }

    assistantMessage.recommendedActions = parsed.actions;
    assistantMessage.recommendedActionOptions = parsed.actionOptions;
    assistantMessage.recommendedActionPresentation = parsed.presentation;
    assistantMessage.swipes = normalizeSwipes(assistantMessage.swipes, assistantMessage.content);
    assistantMessage.activeSwipeIndex = Number.isInteger(assistantMessage.activeSwipeIndex)
      ? Math.min(Math.max(0, assistantMessage.activeSwipeIndex), assistantMessage.swipes.length - 1)
      : Math.max(0, assistantMessage.swipes.indexOf(assistantMessage.content));
    assistantMessage.swipeMetadata = normalizeSwipeMetadata(assistantMessage, assistantMessage.swipes);
    assistantMessage.swipeMetadata[assistantMessage.activeSwipeIndex] = metadataFromMessage(assistantMessage);
    assistantMessage.updatedAt = new Date().toISOString();

    const isLatestAssistant = index === session.messages.reduce((last, item, idx) => (item?.role === 'assistant' ? idx : last), -1);
    if (isLatestAssistant) {
      session.turnViewSnapshot = buildTurnViewSnapshot({ session, assistantMessage });
    }
    session.updatedAt = new Date().toISOString();
    await this.sessionService.saveSession(session);
    return { session, reply: assistantMessage, suggested: true, actions: parsed.actions, usage };
  }

  async regenerateAssistantMessage({ sessionId = 'main', messageId, directorGuidance = '' }) {
    const guidance = String(directorGuidance || '').trim().slice(0, 400);
    const { globalConfig, session, activeConfig, provider, fallbackChain } = await this.prepareChatContext({ sessionId, taskKey: 'chat' });
    const index = findMessageIndex(session, messageId);
    const assistantMessage = session.messages[index];
    if (assistantMessage.role !== 'assistant') throw new Error('MESSAGE_NOT_ASSISTANT');

    const userMessage = session.messages[index - 1];
    if (!userMessage || userMessage.role !== 'user') throw new Error('MISSING_USER_MESSAGE');

    const repairAudit = inspectNarrativeQuality({ content: assistantMessage.content, userMessage, messages: session.messages.slice(0, index - 1), playerName: activeConfig.persona?.name || session.memory?.worldState?.protagonist?.name || '' });
    session.messages = session.messages.slice(0, index);
    this.restoreSessionStateToHistory(session, session.messages);
    this.invalidateVectorIndex(session);
    const { vectorHits, memoryContext } = await this.maybeRetrieveVectorMemory({
      session,
      userMessage: userMessage.content
    });
    const userLifecycle = applySessionLifecycle(session, activeConfig.lightFrontend, 'onUser');
    const regenPreflight = await this.preparePipelinePreflight({
      session,
      globalConfig,
      activeConfig,
      userMessage,
      resolvedSpeaker: assistantMessage.speaker || '',
      pacingBeat: '',
      continuation: false
    });
    const result = await this.generateAssistantMessage({
      config: activeConfig,
      session,
      provider,
      userMessage,
      groupMembers: activeConfig.groupMembers,
      templates: globalConfig.macroTemplates,
      customArrays: globalConfig.customArrays,
      fallbackChain,
      vectorHits,
      memoryContext,
      repairAudit,
      transientDirectorGuidance: guidance,
      pipelinePreflight: regenPreflight,
      lifecyclePatches: userLifecycle.envelopes,
      lifecycleReports: [userLifecycle.report],
      promptMessages: session.messages.slice(0, -1),
      targetSpeaker: assistantMessage.speaker,
      generationType: Array.isArray(activeConfig.groupMembers)
        && activeConfig.groupMembers.some((member) => member && member.enabled !== false)
        ? 'normal'
        : 'regenerate'
    });
    await this.maybeSettlePipelineTurn({
      preflight: regenPreflight,
      selfHealSummary: result.selfHealSummary,
      session,
      globalConfig,
      userMessage,
      assistantMessage: result.assistantMessage
    });
    if (guidance) result.assistantMessage.directorGuidance = guidance;
    const nextSwipe = result.assistantMessage.content;
    const swipes = normalizeSwipes(assistantMessage.swipes, assistantMessage.content);
    const swipeMetadata = normalizeSwipeMetadata(assistantMessage, swipes);
    swipes.push(nextSwipe);
    swipeMetadata.push(metadataFromMessage(result.assistantMessage));

    assistantMessage.content = nextSwipe;
    assistantMessage.swipes = swipes;
    assistantMessage.swipeMetadata = swipeMetadata;
    assistantMessage.activeSwipeIndex = swipes.length - 1;
    assistantMessage.usage = result.assistantMessage.usage;
    linkUsageLedgerEntry(session, assistantMessage.usage?.callId, assistantMessage.id);
    assistantMessage.updatedAt = new Date().toISOString();
    applySwipeMetadata(assistantMessage, swipeMetadata.at(-1));
    session.messages.push(assistantMessage);
    this.worldSimulationService.applyTurn({
      session,
      userMessage,
      assistantMessage,
      actionEnvelope: result.actionEnvelope,
      actionError: result.actionError
    });
    this.memoryService.observeTurn({ session, userMessage, assistantMessage });
    applyTurnStatePostProcessing(session, {
      assistantMessage,
      activeConfig,
      speaker: assistantMessage.speaker
    });
    await this.runMemoryMaintenanceIfNeeded({ session, provider, assembled: result.assembled, globalConfig });
    session.turnViewSnapshot = buildTurnViewSnapshot({ session, assistantMessage });

    session.updatedAt = new Date().toISOString();
    await this.sessionService.saveSession(session, {
      invalidateAfter: index + 1,
      checkpoints: [{ message: assistantMessage, triggerKind: 'regenerate-swipe' }]
    });
    return { session, reply: assistantMessage, debug: result.assembled };
  }

  async generateAssistantMessage({
    config,
    session,
    provider,
    userMessage,
    groupMembers,
    targetSpeaker,
    templates,
    customArrays,
    fallbackChain = [],
    vectorHits = [],
    memoryContext = null,
    promptMessages = session.messages,
    generationType = 'normal',
    repairAudit = null,
    transientDirectorGuidance = '',
    pipelinePreflight = null,
    pacingBeat = '',
    lifecyclePatches = [],
    lifecycleReports = []
  }) {
    const memoryBeforeGeneration = structuredClone(session.memory || {});
    this.worldSimulationService.prepareInteraction({ session, userMessage, generationType });
    const resolvedSpeaker = selectGroupSpeaker({
      groupMembers,
      characterCard: config.characterCard,
      messages: session.messages,
      targetSpeaker,
      userMessage: userMessage?.content || '',
      presentActorNames: collectPresentActorNamesForSpeaker(session),
      activationStrategy: config.settings?.groupSpeakerStrategy || session.settings?.groupSpeakerStrategy
    }).speaker;
    const activePreflight = pipelinePreflight || {
      mode: resolveNarrativePipelineMode(session.settings),
      preflightUsed: false,
      outline: '',
      stageManagerBrief: '',
      guardrailCount: 0,
      departedActors: [],
      pureProseWriter: false
    };
    const assembled = assemblePrompt({
      promptModules: config.promptModules,
      characterCard: config.characterCard,
      worldBook: config.worldBook,
      memory: session.memory,
      authoring: session.authoring,
      messages: promptMessages,
      userMessage: generationType === 'continue' ? CONTINUATION_PROMPT_MESSAGE : userMessage.content,
      persona: config.persona,
      groupMembers,
      targetSpeaker: resolvedSpeaker,
      templates,
      customArrays,
      vectorHits,
      memoryContext,
      lightFrontend: config.lightFrontend,
      activationContext: { seed: session.id || '', generationType },
      options: {
        ...session.settings,
        repairAudit,
        transientDirectorGuidance,
        narrativePipelineMode: activePreflight.mode,
        pureProseWriter: activePreflight.pureProseWriter,
        stageGuardrailCount: activePreflight.guardrailCount,
        ...(activePreflight.stageManagerBrief ? { stageManagerBrief: activePreflight.stageManagerBrief } : {}),
        ...(pacingBeat ? { pacingBeat } : {})
      }
    });

    let assistantResult = await this.completeWithToolLoop({
      provider,
      fallbackChain,
      messages: assembled.messages
    });
    assistantResult = await this.guardAgreementResult({ assistantResult, session, userMessage, assembled, provider, fallbackChain });
    const healOutcome = await this.maybeSelfHealAssistantResult({
      preflight: activePreflight,
      assistantResult,
      session,
      activeConfig: config,
      userMessage,
      assembled,
      provider,
      fallbackChain
    });
    assistantResult = healOutcome.assistantResult;
    const finalized = this.finalizeAssistantTurn({
      config,
      session,
      provider,
      userMessage,
      groupMembers,
      resolvedSpeaker,
      assembled,
      assistantResult,
      memoryBeforeGeneration,
      generationType,
      lifecyclePatches,
      lifecycleReports
    });
    return { ...finalized, selfHealSummary: healOutcome.selfHealSummary };
  }

  async guardAgreementResult({ assistantResult, session, userMessage, assembled, provider, fallbackChain, signal }) {
    if (assembled.journey) {
      let check = inspectJourney(assistantResult.content, assembled.journey);
      if (check.issues.length) {
        if (Array.isArray(session?.usageLedger)) {
          appendUsageLedgerEntry(session, {
            taskKey:'chat', messageId:userMessage?.id,
            usage:buildUsageSnapshot({provider, assembled, content:assistantResult.content, providerResult:assistantResult}),
            routing:assistantResult.routing
          });
        }
        const messages = [...assembled.messages, { role:'user', content:'重新完成刚才的请求。纠正以下问题：'+check.issues.join('；') }];
        assistantResult = await this.completeWithFallback({primaryProvider:provider, fallbackChain:[], messages, taskKey:'chat', signal});
        check = inspectJourney(assistantResult.content, assembled.journey);
        if (check.issues.length) throw new Error('剧情校验未通过：'+check.issues.join('；'));
      }
      assistantResult = {...assistantResult, content:check.content};
    }
    return enforceAgreementReply({ result: assistantResult, memory: session.memory, userMessage, messages: assembled.messages, signal,
      options: { roleplayMode: session.settings?.roleplayMode, playerName: assembled.sections?.protagonistIdentity?.name },
      complete: messages => this.completeWithFallback({ primaryProvider: provider, fallbackChain, messages, taskKey: 'chat', signal }) });
  }

  finalizeAssistantTurn({
    config,
    session,
    provider,
    userMessage,
    groupMembers,
    resolvedSpeaker,
    assembled,
    assistantResult,
    memoryBeforeGeneration,
    generationType = 'normal',
    repairAudit = null,
    lifecyclePatches = [],
    lifecycleReports = []
  }) {
    const parsedOutput = parseAssistantOutput(assistantResult.content);
    if (assembled.journey) reconcileJourneyMenu(parsedOutput.reply);
    normalizeProtagonistPresentation(parsedOutput, resolveProtagonistIdentity(config.persona, session.memory));
    const consistency = validateNarrativeHardFacts(parsedOutput?.reply?.content, session.memory);
    if (!consistency.valid) session.memory = memoryBeforeGeneration;
    const mvuUpdate = consistency.valid
      ? applyAssistantMvuUpdate(session, parsedOutput)
      : { patches: [], error: { code: 'NARRATIVE_CONSISTENCY_REJECTED', detail: consistencyConflictDetail(consistency) } };
    const assistantLifecycle = consistency.valid
      ? applySessionLifecycle(session, config.lightFrontend, 'onAssistant')
      : skippedLifecycle('onAssistant', 'narrative-consistency-rejected');
    const speaker = parsedOutput.speaker;
    const parsedReply = parsedOutput.reply;
    const turnFrame = resolveNarrativeTurnFrame(parsedOutput.turnFrame, {
      profiles: assembled.journey ? config.worldBook : [],
      consistencyValid: consistency.valid,
      content: parsedReply.content,
      userContent: userMessage?.content,
      memory: session.memory
    });
    const fallbackStateEnvelope = buildTurnFrameStateEnvelope(turnFrame, session.memory, parsedOutput.actionEnvelope, {
      content: parsedReply.content,
      userContent: userMessage?.content,
      initializeInventory: !session.messages.some(message => message.role === 'assistant' && !message.contextExcluded && !message.excluded)
    });
    const effectiveActionEnvelope = mergeActionEnvelopes(parsedOutput.actionEnvelope, fallbackStateEnvelope);
    const roleplayPanels = applyConsistencyNotice(
      mergeRoleplayPanels({}, {
        ...materializeTurnFramePanels(turnFrame),
        ...parsedOutput.roleplayPanels
      }, assembled),
      consistency
    );
    const decisionMemory = consistency.valid
      ? this.worldSimulationService.projectDecisionMemory({
        session,
        userMessage,
        assistantMessage: {
          id: 'decision-preview',
          role: 'assistant',
          content: parsedReply.content,
          roleplayPanels,
          speaker,
          turnFrame
        },
        actionEnvelope: effectiveActionEnvelope
      })
      : session.memory;
    const recommendationPlan = consistency.valid
      ? resolveRecommendationPlan(parsedReply.recommendedActions, decisionMemory, {
        userMessage,
        assistantContent: parsedReply.content,
        recentMessages: session.messages,
        generationType,
        roleplayMode: config?.settings?.roleplayMode || session.settings?.roleplayMode,
        characterCard: config?.characterCard,
        groupMembers,
        turnFrame,
        executionMode: assembled.sections.executionMode,
        actionSuggestions: typeof session.settings?.agentEnhancements?.actionSuggestions === 'boolean'
          ? session.settings.agentEnhancements.actionSuggestions
          : Boolean(assembled.sections.enhancements?.actionSuggestions || assembled.journey),
        recommendationPresentation: parsedReply.recommendedActionPresentation
      })
      : emptyRecommendationPlan();
    const speakerName = speaker || resolvedSpeaker || '';
    const speakerCharacter = (Array.isArray(groupMembers) ? groupMembers : []).find((m) => m?.name === speakerName)
      || (config.characterCard?.name === speakerName ? config.characterCard : config.characterCard);
    const emotion = String(turnFrame?.decision?.emotion || turnFrame?.scene?.emotion || '').trim()
      || inferSpeakerEmotion({
        content: parsedReply.content,
        speaker: speakerName,
        availableExpressions: speakerCharacter?.expressions || {}
      });
    const usage = buildUsageSnapshot({ provider, assembled, content: parsedReply.content, providerResult: assistantResult });
    const assistantMessage = createMessage('assistant', parsedReply.content, {
      recommendedActions: recommendationPlan.actions,
      recommendedActionOptions: recommendationPlan.actionOptions,
      // 与流式与续写路径相同：展示标题必须属于通过决策校验后的唯一行动集。
      recommendedActionPresentation: recommendationPlan.presentation,
      decisionNode: recommendationPlan.decision,
      turnFrame,
      turnFrameError: parsedOutput.turnFrameError,
      agreementIntegrity: assistantResult.agreementIntegrity,
      narrativeConsistency: consistency,
      contextExcluded: !consistency.valid,
      contextExclusionReason: !consistency.valid ? 'narrative-hard-fact-conflict' : '',
      usage,
      actionEnvelope: effectiveActionEnvelope,
      actionError: parsedOutput.actionError,
      mvuPatches: [...lifecyclePatches, ...mvuUpdate.patches, ...assistantLifecycle.envelopes],
      mvuError: mvuUpdate.error,
      lifecycleReports: [...lifecycleReports, assistantLifecycle.report],
      roleplayPanels,
      worldBookActivation: assembled.sections.worldBookActivation,
      agentTrace: assembled.sections.cognitivePlan || null,
      speaker,
      emotion,
      reasoning: assistantResult?.reasoning ? String(assistantResult.reasoning).trim() : ''
    });
    assistantMessage.swipes = normalizeSwipes(assistantMessage.swipes, assistantMessage.content);
    assistantMessage.activeSwipeIndex = 0;
    assistantMessage.swipeMetadata = [metadataFromMessage(assistantMessage)];
    attachNarrativeQuality(assistantMessage, {
      userMessage,
      messages: session.messages,
      playerName: config.persona?.name || session.memory?.worldState?.protagonist?.name || '',
      surfaceRuntimeNotice: false
    });
    recordPromptRuntime(session, assembled);
    appendUsageLedgerEntry(session, {
      taskKey: 'chat',
      messageId: assistantMessage.id,
      usage,
      routing: assistantResult.routing
    });

    return {
      assistantMessage,
      assembled,
      actionEnvelope: effectiveActionEnvelope,
      actionError: parsedOutput.actionError
    };
  }

  async commitAssistantTurn({
    session,
    userMessage,
    assistantMessage,
    assembled,
    actionEnvelope,
    actionError,
    activeConfig,
    speaker,
    provider,
    globalConfig,
    appendUserMessage = true,
    invalidateAfter,
    onCommitStart,
    signal = null,
    onCommitted = null
  }) {
    signal?.throwIfAborted();
    if (appendUserMessage) session.messages.push(userMessage);
    session.messages.push(assistantMessage);
    if (assistantMessage.contextExcluded !== true) {
      this.worldSimulationService.applyTurn({
        session,
        userMessage,
        assistantMessage,
        actionEnvelope,
        actionError
      });
      this.memoryService.observeTurn({ session, userMessage, assistantMessage });
      applyTurnStatePostProcessing(session, {
        assistantMessage,
        activeConfig,
        speaker: speaker || assistantMessage.speaker
      });
      const confirmedLoc = String(session.memory?.worldState?.location?.current || session.memory?.worldState?.location || '').trim();
      if (confirmedLoc) {
        if (userMessage && !userMessage.sceneLocation) userMessage.sceneLocation = confirmedLoc;
        if (!assistantMessage.sceneLocation) assistantMessage.sceneLocation = confirmedLoc;
      }
    }

    const persistCommittedTurn = async () => {
      signal?.throwIfAborted();
      if (assistantMessage.contextExcluded !== true) {
        session.turnViewSnapshot = buildTurnViewSnapshot({ session, assistantMessage });
      }
      session.updatedAt = new Date().toISOString();
      onCommitStart?.();
      await this.sessionService.saveSession(session, {
        invalidateAfter,
        checkpoints: assistantMessage.contextExcluded ? [] : [{ message: assistantMessage, triggerKind: 'turn-commit' }]
      });
    };

    if (typeof onCommitted === 'function') {
      // 行动卡和本轮状态不应等待低频的事实提取/长期摘要模型调用。
      // 先保存一份经过一致性校验的权威回合，再通知流式客户端原子替换预览。
      await persistCommittedTurn();
      try {
        await onCommitted({ session, assistantMessage });
      } catch {
        // 客户端可能已断开；回合已经可靠落盘，记忆维护仍应继续完成。
      }
    }

    if (typeof onCommitted === 'function') {
      this.backgroundMaintenance.schedule({ session, provider, assembled, globalConfig });
      return { session, assistantMessage };
    }
    const memoryMaintained = await this.runMemoryMaintenanceIfNeeded({ session, provider, assembled, globalConfig });
    if (typeof onCommitted !== 'function' || memoryMaintained) {
      await persistCommittedTurn();
    }
    return { session, assistantMessage };
  }

  async rewriteText({ sessionId = 'main', target = 'chat-input', text, instruction = '' }) {
    const sourceText = String(text || '').trim();
    if (!sourceText) throw new Error('EMPTY_REWRITE_TEXT');

    const [config, session] = await Promise.all([
      this.configService.getAll(),
      this.sessionService.getSession(sessionId)
    ]);
    const activeConfig = await this.resolveSessionConfig(session);
    const provider = getProviderForTask(config, session, 'rewrite');
    const fallbackChain = getProviderChain(config, session, provider, 'rewrite').slice(1);
    const normalizedTarget = normalizeRewriteTarget(target);
    const messages = buildRewriteMessages({
      target,
      text: sourceText,
      instruction,
      context: ['recommended-action', 'chat-input'].includes(normalizedTarget)
        ? buildRecommendedActionContext({ session, characterCard: activeConfig.characterCard })
        : ''
    });
    const result = await this.completeWithFallback({
      primaryProvider: provider,
      fallbackChain,
      messages,
      taskKey: 'rewrite'
    });
    const usage = buildUsageSnapshot({ provider, messages, content: result.content, providerResult: result });
    appendUsageLedgerEntry(session, {
      taskKey: 'rewrite',
      usage,
      routing: result.routing
    });
    session.updatedAt = new Date().toISOString();
    await this.sessionService.saveSession(session);

    return {
      target: normalizeRewriteTarget(target),
      text: cleanRewriteText(result.content),
      providerId: usage.providerId,
      model: usage.model,
      routing: result.routing,
      usage
    };
  }

  async impersonateUser({ sessionId = 'main', draftHint = '' }) {
    const [config, session] = await Promise.all([
      this.configService.getAll(),
      this.sessionService.getSession(sessionId)
    ]);
    const activeConfig = await this.resolveSessionConfig(session, config);
    const provider = getProviderForTask(config, session, 'rewrite');
    const fallbackChain = getProviderChain(config, session, provider, 'rewrite').slice(1);
    const messages = buildImpersonateMessages({
      session,
      characterCard: activeConfig.characterCard,
      persona: activeConfig.persona,
      draftHint
    });
    const result = await this.completeWithFallback({
      primaryProvider: provider,
      fallbackChain,
      messages,
      taskKey: 'rewrite'
    });
    const usage = buildUsageSnapshot({ provider, messages, content: result.content, providerResult: result });
    appendUsageLedgerEntry(session, { taskKey: 'impersonate', usage, routing: result.routing });
    session.updatedAt = new Date().toISOString();
    await this.sessionService.saveSession(session);
    return { text: cleanRewriteText(result.content), usage, routing: result.routing };
  }

  async rewriteMessageSelection({ sessionId = 'main', messageId, selectedText, instruction = '' }) {
    const selection = String(selectedText || '').trim();
    if (!selection) throw new Error('SELECTION_NOT_FOUND');
    const [config, session] = await Promise.all([
      this.configService.getAll(),
      this.sessionService.getSession(sessionId)
    ]);
    const activeConfig = await this.resolveSessionConfig(session, config);
    const index = findMessageIndex(session, messageId);
    const message = session.messages[index];
    if (message.role !== 'assistant') throw new Error('MESSAGE_NOT_ASSISTANT');

    const rawContent = String(message.content || '');
    if (!rawContent.includes(selection)) throw new Error('SELECTION_NOT_FOUND');

    const provider = getProviderForTask(config, session, 'rewrite');
    const fallbackChain = getProviderChain(config, session, provider, 'rewrite').slice(1);
    const messages = buildPartialSelectionRewriteMessages({
      fullContent: rawContent,
      selectedText: selection,
      instruction,
      context: buildRecommendedActionContext({ session, characterCard: activeConfig.characterCard })
    });
    const result = await this.completeWithFallback({
      primaryProvider: provider,
      fallbackChain,
      messages,
      taskKey: 'rewrite'
    });
    const rewrittenFragment = cleanRewriteText(result.content);
    const nextContent = rawContent.replace(selection, rewrittenFragment);
    // A partial rewrite inherits the old swipe's metadata, but never later turns.
    const previous = this.stateTimeMachine?.findCheckpoint({
      sessionId, branchId: session.timeline?.activeBranchId || 'root',
      messageId, swipeIndex: message.activeSwipeIndex || 0
    });
    const prefix = { ...session, messages: session.messages.slice(0, index + 1) };
    if (previous && matchesCheckpoint(prefix.messages, previous)) this.applyHistoryCheckpoint(prefix, previous);
    message.swipes = normalizeSwipes(message.swipes, message.content);
    if (!message.swipes.includes(nextContent)) message.swipes.push(nextContent);
    message.content = nextContent;
    message.activeSwipeIndex = Math.max(0, message.swipes.indexOf(nextContent));
    message.swipeMetadata = normalizeSwipeMetadata(message, message.swipes);
    message.swipeMetadata[message.activeSwipeIndex] = metadataFromMessage(message);
    message.updatedAt = new Date().toISOString();

    const usage = buildUsageSnapshot({ provider, messages, content: result.content, providerResult: result });
    appendUsageLedgerEntry(session, { taskKey: 'rewrite', messageId: message.id, usage, routing: result.routing });
    prefix.memory = this.memoryService.rebuildRange({ session: prefix, messages: prefix.messages });
    session.memory = index === session.messages.length - 1
      ? prefix.memory : this.memoryService.rebuildRange({ session, messages: session.messages });
    const tail = session.messages.at(-1);
    session.turnViewSnapshot = buildTurnViewSnapshot({ session, assistantMessage: tail });
    session.updatedAt = new Date().toISOString();
    this.invalidateVectorIndex(session);
    const checkpoints = [{ session: prefix, message, triggerKind: 'partial-rewrite' }];
    if (tail !== message && tail?.role === 'assistant' && !tail.contextExcluded && !tail.aborted) {
      checkpoints.push({ message: tail, triggerKind: 'history-replay' });
    }
    await this.sessionService.saveSession(session, { checkpoints, invalidateAfter: index + 1 });
    return { session, reply: message, text: rewrittenFragment, usage };
  }

  async toggleMessageVisibility({ sessionId = 'main', messageId }) {
    const session = await this.sessionService.getSession(sessionId);
    const index = findMessageIndex(session, messageId);
    const message = session.messages[index];
    message.excluded = !message.excluded;
    message.updatedAt = new Date().toISOString();
    session.memory = this.memoryService.rebuildRange({ session, messages: session.messages });
    session.updatedAt = new Date().toISOString();
    this.invalidateVectorIndex(session);
    await this.sessionService.saveSession(session, { invalidateAfter: index });
    return { session };
  }

  async toggleMessageBookmark({ sessionId = 'main', messageId, label }) {
    const session = await this.sessionService.getSession(sessionId);
    const index = findMessageIndex(session, messageId);
    const message = session.messages[index];
    if (message.bookmarked) {
      message.bookmarked = false;
      message.bookmarkLabel = '';
    } else {
      message.bookmarked = true;
      message.bookmarkLabel = String(label || '').trim().slice(0, 40) || `书签 ${session.messages.filter((m) => m.bookmarked).length + 1}`;
    }
    message.updatedAt = new Date().toISOString();
    session.updatedAt = new Date().toISOString();
    await this.sessionService.saveSession(session);
    return { session };
  }

  // —— 时间线分支（p2-02）：编排锁内的「读分支内核 → 记忆/索引重建 → 落盘」 ——

  async forkTimelineAtMessage({ sessionId = 'main', messageId, label = '', switchTo = false }) {
    const session = await this.sessionService.getSession(sessionId);
    const sourceBranchId = session.timeline?.activeBranchId || 'root';
    const sourceMessages = Array.isArray(session.messages) ? [...session.messages] : [];
    const forkIndex = sourceMessages.findIndex((item) => String(item?.id || '') === String(messageId || ''));
    const upToMessages = forkIndex >= 0 ? sourceMessages.slice(0, forkIndex + 1) : sourceMessages;
    const { branchId } = forkTimeline(session, { messageId, label, switchTo });
    const fork = { fromBranchId: sourceBranchId, toBranchId: branchId, upToMessages };
    if (switchTo) {
      this.restoreSessionStateToHistory(session, session.messages, sourceBranchId);
      this.refreshHistoryView(session);
    }
    session.updatedAt = new Date().toISOString();
    await this.sessionService.saveSession(session, { fork });
    const branch = listTimelineBranches(session).find((b) => b.id === branchId);
    return { session, branchId, branch };
  }

  async switchTimeline({ sessionId = 'main', branchId }) {
    const session = await this.sessionService.getSession(sessionId);
    const { switched } = switchTimelineBranch(session, branchId);
    if (switched) {
      this.restoreSessionStateToHistory(session, session.messages);
      this.refreshHistoryView(session);
    }
    session.updatedAt = new Date().toISOString();
    await this.sessionService.saveSession(session);
    return { session, switched };
  }

  async listStateCheckpoints({ sessionId = 'main', branchId = '' } = {}) {
    const session = await this.sessionService.getSession(sessionId);
    const activeBranchId = session.timeline?.activeBranchId || 'root';
    const resolvedBranchId = branchId ? String(branchId) : activeBranchId;
    if (resolvedBranchId !== activeBranchId && !session.timeline?.branches?.some(b => b.id === resolvedBranchId)) {
      throw new Error('BRANCH_NOT_FOUND');
    }
    this.sessionService.reconcileStateIndex?.(session);
    let checkpoints = this.stateTimeMachine
      ? this.stateTimeMachine.listCheckpoints(session.id, { branchId: resolvedBranchId })
      : [];
    if (resolvedBranchId === activeBranchId) {
      // 兼容旧版在 JSON 写失败前已生成的孤立记录，不在列表里暴露未提交正文。
      checkpoints = checkpoints.filter(point => {
        if (point.messageId === BASELINE_MESSAGE_ID) return point.floorNumber === 0;
        const message = session.messages[point.floorNumber - 1];
        return message && !message.aborted && message.id === point.messageId
          && (point.swipeIndex === (message.activeSwipeIndex || 0) || typeof message.swipes?.[point.swipeIndex] === 'string');
      });
    }
    // 存量 1.x 老会话首次打开时光机时，自动为当前分支末尾幕补记一条实时锚点快照（不改动原 JSON 存档）
    if (
      this.stateTimeMachine
      && checkpoints.length === 0
      && resolvedBranchId === activeBranchId
      && Array.isArray(session.messages)
      && session.messages.length > 0
    ) {
      const tail = session.messages.at(-1);
      const anchorMsg = tail?.role === 'assistant' && !tail.aborted && !tail.contextExcluded && !tail.excluded ? tail : null;
      if (anchorMsg?.id) {
        try {
          this.stateTimeMachine.recordCheckpoint({
            session,
            message: anchorMsg,
            branchId: resolvedBranchId,
            triggerKind: 'turn-commit'
          });
          checkpoints = this.stateTimeMachine.listCheckpoints(session.id, { branchId: resolvedBranchId })
            .filter(point => point.messageId === anchorMsg.id && point.swipeIndex === (anchorMsg.activeSwipeIndex || 0));
        } catch (error) {
          console.warn('[checkpoint] legacy anchor failed', error?.code || error?.name);
        }
      }
    }
    return {
      activeBranchId,
      branchId: resolvedBranchId,
      journalMode: this.stateTimeMachine?.getJournalMode?.() || 'unavailable',
      checkpoints
    };
  }

  requireBranchCheckpoint(session, checkpointId) {
    const checkpoint = this.stateTimeMachine?.getCheckpoint(session.id, checkpointId);
    if (!checkpoint) throw new Error('CHECKPOINT_NOT_FOUND');
    if (checkpoint.branchId !== (session.timeline?.activeBranchId || 'root')
        || !matchesCheckpoint(session.messages, checkpoint)) {
      throw new Error('CHECKPOINT_MESSAGE_NOT_IN_BRANCH');
    }
    return checkpoint;
  }

  async diffStateCheckpoint({ sessionId = 'main', checkpointId } = {}) {
    const session = await this.sessionService.getSession(sessionId);
    const checkpoint = this.requireBranchCheckpoint(session, checkpointId);
    const diff = this.stateTimeMachine.diffSessionAgainstCheckpoint(session, checkpoint);
    const { state: _omit, ...publicCheckpoint } = checkpoint;
    return { checkpoint: publicCheckpoint, diff };
  }

  async restoreStateCheckpoint({
    sessionId = 'main', checkpointId, mode = 'rewind', branchLabel = '', expectedBranchId, expectedRevision
  } = {}) {
    if (!['fork', 'rewind'].includes(mode)) throw new Error('INVALID_CHECKPOINT_MODE');
    const session = await this.sessionService.getSession(sessionId);
    const sourceBranchId = session.timeline?.activeBranchId || 'root';
    if ((expectedBranchId !== undefined && expectedBranchId !== sourceBranchId)
        || (expectedRevision !== undefined && expectedRevision !== (session.storageRevision || ''))) {
      throw new Error('CHECKPOINT_STALE_PREVIEW');
    }
    const checkpoint = this.requireBranchCheckpoint(session, checkpointId);
    const baseline = checkpoint.messageId === BASELINE_MESSAGE_ID;
    const upToMessages = session.messages.slice(0, checkpoint.floorNumber);
    let fork;
    if (mode === 'fork') {
      const { branchId } = forkTimeline(session, {
        messageId: checkpoint.messageId,
        fromBaseline: baseline,
        label: String(branchLabel || '').trim() || (baseline ? '时光分叉 · 初始基线' : '时光分叉 · 第 ' + checkpoint.floorNumber + ' 幕'),
        switchTo: true
      });
      fork = { fromBranchId: sourceBranchId, toBranchId: branchId, upToMessages };
    } else {
      session.messages = upToMessages;
    }
    if (!baseline) {
      const target = session.messages.at(-1);
      const swipes = normalizeSwipes(target.swipes, target.content);
      const index = checkpoint.swipeIndex;
      if (index >= swipes.length) throw new Error('CHECKPOINT_MESSAGE_NOT_IN_BRANCH');
      if (index !== (target.activeSwipeIndex || 0)) {
        target.swipes = swipes;
        target.swipeMetadata = normalizeSwipeMetadata(target, swipes);
        target.activeSwipeIndex = index;
        target.content = swipes[index];
        applySwipeMetadata(target, target.swipeMetadata[index]);
      }
    }
    this.applyHistoryCheckpoint(session, checkpoint);
    this.refreshHistoryView(session);
    session.updatedAt = new Date().toISOString();
    await this.sessionService.saveSession(session, { fork, invalidateAfter: checkpoint.floorNumber });
    const { state: _omit, ...publicCheckpoint } = checkpoint;
    return { mode, ...(fork ? { branchId: fork.toBranchId } : {}), checkpoint: publicCheckpoint, session };
  }

  async renameTimelineBranchLabel({ sessionId = 'main', branchId, label }) {
    const session = await this.sessionService.getSession(sessionId);
    renameTimelineBranch(session, branchId, label);
    session.updatedAt = new Date().toISOString();
    await this.sessionService.saveSession(session);
    return { session };
  }

  async removeTimelineBranch({ sessionId = 'main', branchId }) {
    const session = await this.sessionService.getSession(sessionId);
    deleteTimelineBranch(session, branchId);
    session.updatedAt = new Date().toISOString();
    await this.sessionService.saveSession(session, { removedBranch: branchId });
    return { session };
  }

  async getTimeline({ sessionId = 'main' }) {
    const session = await this.sessionService.getSession(sessionId);
    ensureEventLog(session);
    return { branches: listTimelineBranches(session), activeBranchId: session.timeline.activeBranchId };
  }

  async compareTimeline({ sessionId = 'main', leftBranchId, rightBranchId }) {
    const session = await this.sessionService.getSession(sessionId);
    return compareTimelineBranches(session, leftBranchId, rightBranchId);
  }

  async continueMessage({ sessionId = 'main', onToken, onReasoning = null, onPhase, onTrace = null, onTurnReady, onCommitStart, signal = null }) {
    const { globalConfig, session, activeConfig, provider, fallbackChain } = await this.prepareChatContext({ sessionId, taskKey: 'chat' });

    const messages = Array.isArray(session.messages) ? session.messages : [];
    const lastMessage = messages[messages.length - 1];
    if (!lastMessage || lastMessage.role !== 'assistant') throw new Error('LAST_MESSAGE_NOT_ASSISTANT');

    const continuationContent = String(lastMessage.content || '').trim();
    if (!continuationContent) throw new Error('EMPTY_ASSISTANT_CONTENT');

    const { vectorHits, memoryContext } = await this.maybeRetrieveVectorMemory({
      session,
      userMessage: buildContinuationRetrievalQuery(messages, continuationContent),
      excludeMessageIds: [lastMessage.id]
    });
    const assembled = assemblePrompt({
      promptModules: activeConfig.promptModules,
      characterCard: activeConfig.characterCard,
      worldBook: activeConfig.worldBook,
      memory: session.memory,
      messages: session.messages,
      userMessage: CONTINUATION_PROMPT_MESSAGE,
      persona: activeConfig.persona,
      groupMembers: activeConfig.groupMembers,
      templates: globalConfig.macroTemplates,
      customArrays: globalConfig.customArrays,
      vectorHits,
      memoryContext,
      lightFrontend: activeConfig.lightFrontend,
      targetSpeaker: lastMessage.speaker,
      activationContext: { seed: session.id || sessionId, generationType: 'continue' },
      options: session.settings
    });
    if (typeof onTrace === 'function' && assembled.sections?.cognitivePlan) {
      await onTrace(assembled.sections.cognitivePlan);
    }

    const agreementUserMessage = findLatestMeaningfulUserMessage(session.messages);
    const guardedAgreement = !!assembled.journey || agreementScope(session.memory, agreementUserMessage, session.settings).active || !!renderTurnGrounding(session.memory, agreementUserMessage);
    const streamFilter = createHiddenBlockStreamFilter(onToken);
    let assistantResult;
    try {
      assistantResult = await this.completeAssistantContentStream({
        provider,
        messages: assembled.messages,
        onToken: guardedAgreement ? async () => {} : streamFilter.push,
        onReasoning,
        fallbackChain,
        taskKey: 'chat',
        signal
      });
    } catch (error) {
      // 用户主动中止：把已流出的续写增量并入 last assistant（aborted 标记），
      // 不执行 MVU / 世界模拟 / 记忆维护；增量过短则静默丢弃保持原消息不变
      if (isAbortError(error) || signal?.aborted) {
        const partialIncrement = streamFilter.getVisibleText().trim();
        if (partialIncrement.length < MIN_ABORTED_PARTIAL_CHARS) throw error;
        lastMessage.content = `${continuationContent}\n${partialIncrement}`;
        lastMessage.aborted = true;
        lastMessage.abortedAt = new Date().toISOString();
        lastMessage.abortReason = 'user-stopped-continuation';
        lastMessage.updatedAt = lastMessage.abortedAt;
        lastMessage.swipes = normalizeSwipes(lastMessage.swipes, lastMessage.content);
        lastMessage.activeSwipeIndex = Math.max(0, lastMessage.swipes.indexOf(lastMessage.content));
        session.updatedAt = lastMessage.abortedAt;
        await this.sessionService.saveSession(session);
        const abortError = new Error('GENERATION_ABORTED');
        abortError.code = 'GENERATION_ABORTED';
        abortError.partialMessage = lastMessage;
        throw abortError;
      }
      throw error;
    }
    assistantResult = await this.guardAgreementResult({ assistantResult, session, userMessage: agreementUserMessage, assembled, provider, fallbackChain, signal });
    if (guardedAgreement) await streamFilter.push(assistantResult.content);
    lastMessage.agreementIntegrity = assistantResult.agreementIntegrity;
    await streamFilter.end();
    if (typeof onPhase === 'function') await onPhase('finalizing');
    const parsedContinuation = parseAssistantOutput(assistantResult.content);
    normalizeProtagonistPresentation(parsedContinuation, resolveProtagonistIdentity(activeConfig.persona, session.memory));
    const consistency = validateNarrativeHardFacts(parsedContinuation.reply.content, session.memory);
    const continuationFrame = resolveNarrativeTurnFrame(parsedContinuation.turnFrame, {
      profiles: assembled.journey ? activeConfig.worldBook : [],
      consistencyValid: consistency.valid,
      content: parsedContinuation.reply.content,
      memory: session.memory
    });
    const usage = buildUsageSnapshot({
      provider,
      assembled,
      content: parsedContinuation.reply.content,
      providerResult: assistantResult
    });
    appendUsageLedgerEntry(session, {
      taskKey: 'chat',
      messageId: lastMessage.id,
      usage,
      routing: assistantResult.routing
    });
    if (!consistency.valid) {
      lastMessage.rejectedContinuations = [
        ...(Array.isArray(lastMessage.rejectedContinuations) ? lastMessage.rejectedContinuations : []),
        {
          content: String(parsedContinuation.reply.content || ''),
          consistency,
          rejectedAt: new Date().toISOString()
        }
      ].slice(-8);
      lastMessage.narrativeConsistency = consistency;
      lastMessage.roleplayPanels = applyConsistencyNotice(lastMessage.roleplayPanels || {}, consistency);
      lastMessage.updatedAt = new Date().toISOString();
      session.updatedAt = lastMessage.updatedAt;
      await this.sessionService.saveSession(session);
      return { session, reply: lastMessage, debug: assembled };
    }
    const mvuUpdate = applyAssistantMvuUpdate(session, parsedContinuation);
    const continuedContent = continuationContent + '\n' + String(parsedContinuation.reply.content || '').trim();
    // 继续生成仍走唯一的角色扮演协议解析器。此前这里再跑一次旧解析器，
    // 会把上一条天机块与本次协议块交叉合并，并且导致 UI 与落盘不同步。
    const parsedReply = parseRoleplayResponse(continuedContent);

    lastMessage.content = parsedReply.content;
    if (assistantResult?.reasoning) {
      const nextReasoning = String(assistantResult.reasoning).trim();
      lastMessage.reasoning = lastMessage.reasoning ? `${lastMessage.reasoning}\n\n${nextReasoning}` : nextReasoning;
    }
    lastMessage.turnFrame = continuationFrame;
    if (assembled.sections?.cognitivePlan) {
      lastMessage.agentTrace = structuredClone(assembled.sections.cognitivePlan);
    }
    if (!lastMessage.turnFrame) delete lastMessage.turnFrame;
    if (parsedContinuation.turnFrameError) lastMessage.turnFrameError = parsedContinuation.turnFrameError;
    else delete lastMessage.turnFrameError;
    const continuationModelEnvelope = mergeActionEnvelopes(lastMessage.actionEnvelope, parsedContinuation.actionEnvelope);
    const fallbackStateEnvelope = buildTurnFrameStateEnvelope(continuationFrame, session.memory, continuationModelEnvelope, {
      content: parsedReply.content
    });
    lastMessage.actionEnvelope = mergeActionEnvelopes(continuationModelEnvelope, fallbackStateEnvelope);
    if (!lastMessage.actionEnvelope) delete lastMessage.actionEnvelope;
    if (parsedContinuation.actionError) {
      lastMessage.actionError = {
        code: parsedContinuation.actionError.code,
        detail: String(parsedContinuation.actionError.detail || parsedContinuation.actionError.message || '')
      };
    }
    lastMessage.mvuPatches = [
      ...(Array.isArray(lastMessage.mvuPatches) ? lastMessage.mvuPatches : []),
      ...mvuUpdate.patches
    ].slice(-64);
    if (!lastMessage.mvuPatches.length) delete lastMessage.mvuPatches;
    if (mvuUpdate.error) lastMessage.mvuError = structuredClone(mvuUpdate.error);
    lastMessage.roleplayPanels = mergeRoleplayPanels(
      lastMessage.roleplayPanels,
      {
        ...materializeTurnFramePanels(continuationFrame),
        ...parsedContinuation.roleplayPanels
      },
      assembled
    );
    attachNarrativeQuality(lastMessage, {
      userMessage: findLatestMeaningfulUserMessage(session.messages),
      messages: session.messages.slice(0, -1),
      playerName: activeConfig.persona?.name || session.memory?.worldState?.protagonist?.name || '',
      surfaceRuntimeNotice: false
    });
    const continuationDecisionMemory = this.worldSimulationService.projectDecisionMemory({
      session,
      assistantMessage: lastMessage,
      actionEnvelope: lastMessage.actionEnvelope
    });
    const latestUserMessage = findLatestMeaningfulUserMessage(session.messages);
    const recommendationPlan = resolveRecommendationPlan(
      parsedContinuation.reply.recommendedActions,
      continuationDecisionMemory,
      {
        userMessage: latestUserMessage,
        assistantContent: lastMessage.content,
        recentMessages: session.messages.slice(0, -1),
        generationType: 'continue',
        roleplayMode: activeConfig?.settings?.roleplayMode || session.settings?.roleplayMode,
        characterCard: activeConfig?.characterCard,
        groupMembers: activeConfig?.groupMembers,
        turnFrame: continuationFrame,
        executionMode: assembled.sections.executionMode,
        actionSuggestions: typeof session.settings?.agentEnhancements?.actionSuggestions === 'boolean'
          ? session.settings.agentEnhancements.actionSuggestions
          : Boolean(assembled.sections.enhancements?.actionSuggestions || assembled.journey),
        recommendationPresentation: parsedContinuation.reply.recommendedActionPresentation
      }
    );
    lastMessage.recommendedActions = recommendationPlan.actions;
    lastMessage.recommendedActionOptions = recommendationPlan.actionOptions;
    const recommendationPresentation = recommendationPlan.presentation;
    if (recommendationPresentation) {
      lastMessage.recommendedActionPresentation = structuredClone(recommendationPresentation);
    } else {
      delete lastMessage.recommendedActionPresentation;
    }
    lastMessage.decisionNode = recommendationPlan.decision;
    recordPromptRuntime(session, assembled);
    lastMessage.worldBookActivation = structuredClone(assembled.sections.worldBookActivation);
    delete lastMessage.adjudication;
    lastMessage.swipes = normalizeSwipes(lastMessage.swipes, lastMessage.content);
    lastMessage.activeSwipeIndex = Math.max(0, lastMessage.swipes.indexOf(lastMessage.content));
    lastMessage.swipeMetadata = normalizeSwipeMetadata(lastMessage, lastMessage.swipes);
    lastMessage.swipeMetadata[lastMessage.activeSwipeIndex] = metadataFromMessage(lastMessage);
    lastMessage.updatedAt = new Date().toISOString();

    session.memory = this.memoryService.rebuildRange({ session, messages: session.messages });
    this.worldSimulationService.refreshCurrentAct(session, lastMessage);
    this.invalidateVectorIndex(session);

    const persistContinuation = async () => {
      session.turnViewSnapshot = buildTurnViewSnapshot({ session, assistantMessage: lastMessage });
      session.updatedAt = new Date().toISOString();
      signal?.throwIfAborted();
      onCommitStart?.();
      await this.sessionService.saveSession(session, {
        checkpoints: [{ message: lastMessage, triggerKind: 'continue' }]
      });
    };

    if (typeof onTurnReady === 'function') {
      await persistContinuation();
      try {
        await onTurnReady({ session, reply: lastMessage });
      } catch {
        // 客户端断开不应阻止已经提交的续写和后续长期记忆整理。
      }
    }
    if (typeof onTurnReady === 'function') {
      this.backgroundMaintenance.schedule({ session, provider, assembled, globalConfig });
      return { session, reply: lastMessage, debug: assembled };
    }
    const memoryMaintained = await this.runMemoryMaintenanceIfNeeded({ session, provider, assembled, globalConfig });
    if (typeof onTurnReady !== 'function' || memoryMaintained) {
      await persistContinuation();
    }
    return { session, reply: lastMessage, debug: assembled };
  }

  async runMemoryMaintenanceIfNeeded({ session, provider, assembled, globalConfig }) {
    if (!resolveEnhancements(session.settings).memoryRecall) return false;
    const shouldRunMaintenance = shouldSummarize({
      unsummarizedTurnCount: session.memory.unsummarizedTurnCount,
      promptTokenEstimate: assembled.tokenEstimate,
      maxPromptTokens: session.settings.maxPromptTokens
    });
    if (!shouldRunMaintenance) return false;

    const consecutiveFailures = Number(session.memory.consecutiveSummaryFailures || 0);
    if (consecutiveFailures >= MAX_CONSECUTIVE_SUMMARY_FAILURES) {
      session.memory.lastSummaryError = session.memory.lastSummaryError || 'summary paused after repeated failures';
      return false;
    }

    // fact/summary 可使用独立 provider，并按任务回退链或全局回退链重试。
    const config = globalConfig || await this.configService.getAll();
    const factProvider = getProviderForTask(config, session, 'fact');
    const factFallback = getProviderChain(config, session, factProvider, 'fact').slice(1);
    const summaryProvider = getProviderForTask(config, session, 'summary');
    const summaryFallback = getProviderChain(config, session, summaryProvider, 'summary').slice(1);
    const narrativeContext = resolveNarrativeContext({
      memory: session.memory,
      mode: session.settings?.narrativeMode
    });
    await this.tryExtractFacts({ session, provider: factProvider, fallbackChain: factFallback, narrativeContext });
    await this.trySummarize({ session, provider: summaryProvider, fallbackChain: summaryFallback, narrativeContext });
    return true;
  }

  async tryExtractFacts({ session, provider, fallbackChain = [], narrativeContext }) {
    const unsummarizedTurnCount = Number(session.memory.unsummarizedTurnCount || 0);
    const messageWindow = Math.min(40, Math.max(8, unsummarizedTurnCount * 2));
    const recent = filterNarrativeContextMessages(session.messages, session.memory)
      .filter((message) => !message.excluded)
      .slice(-messageWindow);
    try {
      const messages = buildFactExtractionPrompt({
        worldState: session.memory.worldState,
        messages: recent,
        narrativeContext,
        canonicalContext: buildCanonicalSourceDigest(session.config, recent)
      });
      const result = await this.completeWithFallback({
        primaryProvider: provider,
        fallbackChain,
        messages,
        taskKey: 'fact'
      });
      const usage = buildUsageSnapshot({ provider, messages, content: result.content, providerResult: result });
      appendUsageLedgerEntry(session, {
        taskKey: 'fact',
        usage,
        routing: result.routing
      });
      const facts = prepareExtractedFacts(result.content);
      const latestAssistant = [...(Array.isArray(session.messages) ? session.messages : [])]
        .reverse()
        .find((message) => message?.role === 'assistant' && message?.excluded !== true && message?.contextExcluded !== true);
      const allowWorldStatePatch = latestAssistant?.adjudication?.unresolvedItemRejection !== true
        && (turnFrameAllowsFactAdmission(latestAssistant?.turnFrame)
          || ['accepted', 'partial'].includes(String(latestAssistant?.adjudication?.status || '')));
      session.memory = applyFactExtractionResult(session.memory, facts.content, {
        narrativeContext,
        allowWorldStatePatch,
        evidenceContext: buildFactEvidenceContext(session.config, recent),
        registryContext: {
          characterCard: session.config?.characterCard,
          characterPresets: session.config?.characterPresets,
          groupMembers: session.config?.groupMembers,
          worldBook: session.config?.worldBook,
          assistantMessage: latestAssistant,
          turnId: latestAssistant?.id
        }
      });
      session.memory.lastFactExtractionRepaired = facts.repaired;
      if (allowWorldStatePatch) {
        await this.appendDynamicWorldBookEntries({ session, content: facts.content, narrativeContext });
      }
    } catch (error) {
      session.memory.lastFactExtractionRepaired = false;
      session.memory.lastFactExtractionError = error.message;
    }
  }

  async appendDynamicWorldBookEntries({ session, content, narrativeContext }) {
    const entries = normalizeDynamicWorldBookEntries(content, { narrativeContext, evidenceContext: buildFactEvidenceContext(session.config, session.messages) });
    if (!entries.length) return;
    // Maintenance works only on the detached session config; never persist here.
    const activeConfig = session.config;
    if (!activeConfig) return;
    const existing = Array.isArray(activeConfig.worldBook) ? activeConfig.worldBook : [];
    const existingKeys = new Set(existing.map(worldBookIdentity));
    const nextEntries = entries.filter((entry) => !existingKeys.has(worldBookIdentity(entry)));
    if (!nextEntries.length) return;
    activeConfig.worldBook = [...existing, ...nextEntries];
    session.config = activeConfig;
  }

  async trySummarize({ session, provider, fallbackChain = [], narrativeContext }) {
    const unsummarizedTurnCount = Number(session.memory.unsummarizedTurnCount || 0);
    const messageWindow = Math.min(40, Math.max(8, unsummarizedTurnCount * 2));
    const recent = filterNarrativeContextMessages(session.messages, session.memory).slice(-messageWindow);
    try {
      const messages = buildSummaryPrompt({
        rollingSummary: session.memory.rollingSummary,
        messages: recent,
        narrativeContext,
        canonicalContext: buildCanonicalSourceDigest(session.config, recent)
      });
      const result = await this.completeWithFallback({
        primaryProvider: provider,
        fallbackChain,
        messages,
        taskKey: 'summary'
      });
      const usage = buildUsageSnapshot({ provider, messages, content: result.content, providerResult: result });
      appendUsageLedgerEntry(session, {
        taskKey: 'summary',
        usage,
        routing: result.routing
      });
      const summary = parseSummaryResult(result.content);
      if (!summary.rollingSummary) throw new Error('SUMMARY_OUTPUT_EMPTY');
      const nextRollingSummary = summary.rollingSummary;
      session.memory.rollingSummary = nextRollingSummary;
      if (summary.sceneSummary) {
        this.memoryService.recordSceneSummary({
          session,
          title: summary.sceneTitle,
          summary: summary.sceneSummary,
          messages: recent
        });
      }
      session.memory.rollingSummary = nextRollingSummary;
      session.memory.unsummarizedTurnCount = 0;
      session.memory.lastSummaryError = '';
      session.memory.consecutiveSummaryFailures = 0;
    } catch (error) {
      session.memory.lastSummaryError = error.message;
      session.memory.consecutiveSummaryFailures = Number(session.memory.consecutiveSummaryFailures || 0) + 1;
    }
  }

  async completeWithFallback({ primaryProvider, fallbackChain = [], messages, taskKey = 'chat', tools = null, signal = null }) {
    return runCompleteWithFallback({
      providerClient: this.providerClient,
      primaryProvider,
      fallbackChain,
      messages,
      taskKey,
      tools,
      signal
    });
  }

  async completeWithToolLoop({ provider, fallbackChain, messages, taskKey = 'chat', tools = null, onToken = null, onReasoning = null, signal = null }) {
    return runCompleteWithToolLoop({
      agentRuntime: this.agentRuntime,
      providerClient: this.providerClient,
      listTools: () => this.listMcpTools(),
      executeTool: (call, toolSignal) => this.executeMcpToolCall(call, toolSignal),
      completeWithFallback: (options) => this.completeWithFallback(options),
      streamWithFallback: (options) => this.streamWithFallback(options),
      provider,
      fallbackChain,
      messages,
      taskKey,
      tools,
      onToken,
      onReasoning,
      signal
    });
  }

  async listMcpTools() {
    return listConnectedMcpTools(this.mcpRegistry);
  }

  async executeMcpToolCall(call, signal = null) {
    if (!this.mcpRegistry) return JSON.stringify({ error: 'MCP registry not available' });
    const tool = await this.resolveMcpToolByName(call.name);
    if (!tool) return JSON.stringify({ error: `Tool ${call.name} not found` });
    return callMcpToolByName(this.mcpRegistry, call, signal);
  }

  async resolveMcpToolByName(name) {
    const tools = await this.listMcpTools();
    return tools.find((tool) => tool.toolName === name || tool.name === name) || null;
  }

  async streamWithFallback({ primaryProvider, fallbackChain = [], messages, onToken, onReasoning = null, taskKey = 'chat', signal = null, tools = null }) {
    return runStreamWithFallback({
      providerClient: this.providerClient,
      primaryProvider,
      fallbackChain,
      messages,
      onToken,
      onReasoning,
      taskKey,
      signal,
      tools
    });
  }

  refreshHistoryView(session) {
    const tail = session.messages.at(-1);
    session.turnViewSnapshot = tail?.role === 'assistant'
      ? buildTurnViewSnapshot({ session, assistantMessage: tail }) : null;
    this.invalidateVectorIndex(session);
  }

  applyHistoryCheckpoint(session, checkpoint) {
    this.stateTimeMachine.applyCheckpointToSession(session, checkpoint);
    if (!Array.isArray(checkpoint.state?.memory?.eventLedger)) {
      // v1 snapshots have no event ledger. Rebuild only the missing projection.
      session.memory.eventLedger = this.memoryService.rebuildRange({
        session, messages: session.messages.slice(0, checkpoint.floorNumber)
      }).eventLedger;
    }
  }

  restoreSessionStateToHistory(session, survivingMessages, branchId = session.timeline?.activeBranchId || 'root') {
    const messages = session.messages;
    const hit = this.stateTimeMachine?.findNearestAncestorCheckpoint({
      sessionId: session.id, branchId, survivingMessages
    });
    if (hit?.checkpoint) {
      this.applyHistoryCheckpoint(session, hit.checkpoint);
      if (!messages.slice(hit.matchedIndex + 1).some(m => m.role === 'assistant')) return;
    }
    // rebuildRange expects the whole history, including each assistant's user
    // message. Passing a suffix would discard earlier MVU updates and episodes.
    session.memory = this.memoryService.rebuildRange({ session, messages });
    if (hit?.checkpoint) replayPromiseUpdates(session, messages.slice(hit.matchedIndex + 1));
  }

  async preparePipelinePreflight({
    session,
    globalConfig,
    activeConfig,
    userMessage,
    resolvedSpeaker = '',
    pacingBeat = '',
    continuation = false,
    signal = null
  }) {
    const mode = resolveNarrativePipelineMode(session.settings);
    // 1.5 仅开启副导演的用户沿用原有 suggest 路由，不自动启用改稿和结算。
    const legacy = !session.settings?.narrativePipelineMode && session.settings?.coDirectorPreflight === true;
    const task = legacy ? 'suggest' : 'preflight';
    let fastProvider = null;
    let fastFallback = [];
    if (mode === 'dual' && !continuation) {
      try {
        fastProvider = getProviderForTask(globalConfig, session, task);
        fastFallback = getProviderChain(globalConfig, session, fastProvider, task).slice(1);
      } catch {
        fastProvider = null;
      }
    }
    const result = await runStageManagerPreflight({
      mode,
      continuation,
      isJourney: isJourneySetupContent(userMessage?.content || ''),
      session,
      activeConfig,
      userMessage,
      resolvedSpeaker,
      pacingBeat,
      fastProvider,
      fallbackChain: fastFallback,
      signal,
      completeFn: ({ provider: p, fallbackChain: fc, messages: msgs }) => (
        this.completeWithFallback({ primaryProvider: p, fallbackChain: fc, messages: msgs, taskKey: task, signal })
      )
    });
    if (result.providerResult && result.messages && fastProvider) {
      const usage = buildUsageSnapshot({
        provider: fastProvider,
        messages: result.messages,
        content: result.providerResult.content || '',
        providerResult: result.providerResult
      });
      appendUsageLedgerEntry(session, { taskKey: task, usage, routing: result.providerResult.routing });
    }
    const mvuEnabled = Boolean(session?.memory?.lightFrontendState?.enabled);
    const hasPromises = Array.isArray(session?.authoring?.promises) && session.authoring.promises.some((p) => p && (p.status === 'open' || p.status === 'advanced'));
    if (legacy) return { ...result, mode: 'preflight', pureProseWriter: false };
    const pureProseWriter = mode === 'dual' && !continuation && (mvuEnabled || hasPromises);
    return { ...result, pureProseWriter };
  }

  async maybeSelfHealAssistantResult({
    preflight,
    assistantResult,
    session,
    activeConfig,
    userMessage,
    assembled,
    provider,
    fallbackChain = [],
    signal = null,
    onPhase = null
  }) {
    const mode = preflight?.mode || 'standard';
    if ((mode !== 'self-heal' && mode !== 'dual') || assembled?.journey) {
      return { assistantResult, selfHealSummary: null };
    }
    const playerName = activeConfig?.persona?.name || session?.memory?.worldState?.protagonist?.name || '';
    const roleplayMode = String(activeConfig?.settings?.roleplayMode || session?.settings?.roleplayMode || 'dm');
    const checkAgency = roleplayMode !== 'director';
    const audit = auditDraftContinuity({
      rawContent: assistantResult?.content || '',
      memory: session.memory,
      userMessage,
      playerName,
      departedActors: preflight?.departedActors || [],
      checkAgency
    });
    if (audit.passed) return { assistantResult, selfHealSummary: null };

    await emitStreamPhase(onPhase, 'self-healing');
    const healed = await healContinuityDraft({
      rawContent: assistantResult?.content || '',
      audit,
      userMessage,
      characterName: activeConfig?.characterCard?.name || '',
      memory: session.memory,
      playerName,
      departedActors: preflight?.departedActors || [],
      checkAgency,
      provider,
      fallbackChain,
      completeFn: (opts) => this.completeWithFallback(opts),
      signal
    });
    if (healed.providerResult && healed.messages) {
      const usage = buildUsageSnapshot({
        provider,
        messages: healed.messages,
        content: healed.providerResult.content || '',
        providerResult: healed.providerResult
      });
      appendUsageLedgerEntry(session, { taskKey: 'chat', usage, routing: healed.providerResult.routing });
    }
    signal?.throwIfAborted();
    let content = healed.healed ? healed.content : '';
    let final = content && inspectAgreementReply(content, session.memory, userMessage, { roleplayMode, playerName });
    if (!content || final.issues.length) {
      content = verifiedLocationReply(session.memory, userMessage);
      final = content && inspectAgreementReply(content, session.memory, userMessage, { roleplayMode, playerName });
      const safe = content && !final.issues.length && auditDraftContinuity({
        rawContent: content, memory: session.memory, userMessage, playerName,
        departedActors: preflight?.departedActors || [], checkAgency
      }).passed;
      if (!safe) {
        const error = new Error('CONTINUITY_REPAIR_FAILED');
        error.code = error.message;
        error.issues = final?.issues?.length ? final.issues : audit.violations;
        throw error;
      }
      healed.groundedFallback = true;
      healed.healed = true;
      healed.resolvedViolations = audit.violations;
      healed.remainingViolations = [];
    }
    return {
      assistantResult: {
        ...assistantResult,
        content,
        agreementIntegrity: {
          ...assistantResult.agreementIntegrity,
          checked: Boolean(final.active || assistantResult.agreementIntegrity?.checked),
          finalRechecked: true
        }
      },
      selfHealSummary: healed
    };
  }

  async maybeSettlePipelineTurn({
    preflight,
    selfHealSummary = null,
    session,
    globalConfig,
    userMessage,
    assistantMessage,
    signal = null,
    onPhase = null
  }) {
    if (!assistantMessage) return null;
    const mode = preflight?.mode || 'standard';
    let settlement = null;
    if (mode === 'dual' && assistantMessage.contextExcluded !== true) {
      let fastProvider = null;
      let fastFallback = [];
      try {
        fastProvider = getProviderForTask(globalConfig, session, 'settlement');
        fastFallback = getProviderChain(globalConfig, session, fastProvider, 'settlement').slice(1);
      } catch {
        fastProvider = null;
      }
      if (fastProvider) {
        await emitStreamPhase(onPhase, 'settling');
        settlement = await settleTurnStateWithFastBrain({
          session,
          assistantMessage,
          userMessage,
          fastProvider,
          fallbackChain: fastFallback,
          completeFn: (opts) => this.completeWithFallback(opts),
          signal
        });
        if (settlement?.providerResult && settlement?.messages) {
          const usage = buildUsageSnapshot({
            provider: fastProvider,
            messages: settlement.messages,
            content: settlement.providerResult.content || '',
            providerResult: settlement.providerResult
          });
          appendUsageLedgerEntry(session, {
            taskKey: 'settlement',
            messageId: assistantMessage.id,
            usage,
            routing: settlement.providerResult.routing
          });
        }
      }
    }

    assistantMessage.pipelineReport = buildPipelineReport({
      preflight,
      pureProseWriter: preflight?.pureProseWriter === true,
      selfHeal: selfHealSummary,
      settlement
    });
    if (Array.isArray(assistantMessage.swipeMetadata)) {
      const activeIdx = Math.max(0, Math.min(Number(assistantMessage.activeSwipeIndex || 0), assistantMessage.swipeMetadata.length - 1));
      if (assistantMessage.swipeMetadata[activeIdx]) {
        assistantMessage.swipeMetadata[activeIdx] = metadataFromMessage(assistantMessage);
      }
    }
    return assistantMessage.pipelineReport;
  }

  invalidateVectorIndex(session) {
    if (typeof this.vectorMemoryService?.dropIndex !== 'function') return;
    this.vectorMemoryService.dropIndex(session?.id || 'main');
  }
}

function collectPresentActorNamesForSpeaker(session = {}) {
  const worldState = session?.memory?.worldState || {};
  const loc = String(worldState.location?.current || worldState.location || '').trim().toLowerCase();
  const actors = Array.isArray(session?.memory?.simulation?.actors) ? session.memory.simulation.actors : [];
  if (!loc) return [];
  return actors
    .filter((a) => a?.enabled !== false && String(a?.location || '').trim().toLowerCase() === loc)
    .map((a) => String(a.name || '').trim())
    .filter(Boolean);
}

// 同一会话的读-改-写入口统一加会话级互斥锁，防止并发请求互相覆盖会话数据
const SESSION_LOCKED_METHODS = [
  'sendMessage',
  'sendMessageStream',
  'editMessage',
  'switchMessageSwipe',
  'regenerateAssistantMessage',
  'suggestMessageActions',
  'rewriteText',
  'impersonateUser',
  'rewriteMessageSelection',
  'toggleMessageVisibility',
  'toggleMessageBookmark',
  'continueMessage',
  'forkTimelineAtMessage',
  'switchTimeline',
  'renameTimelineBranchLabel',
  'removeTimelineBranch',
  'listStateCheckpoints',
  'restoreStateCheckpoint'
];
for (const methodName of SESSION_LOCKED_METHODS) {
  const original = AgentService.prototype[methodName];
  AgentService.prototype[methodName] = function lockedSessionMethod(...args) {
    return this.withSessionLock(args[0]?.sessionId, () => original.apply(this, args));
  };
}
