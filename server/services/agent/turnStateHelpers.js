import { resolveEnhancements } from '../../agent/enhancements.js';
import { findLatestMeaningfulUserMessage } from '../../agent/interactionContract.js';
import { tickOffscreenSimulation } from '../../simulation/offscreenSimulation.js';
import { evaluateStoryGraph } from '../../simulation/storyGraph.js';

export function createMessage(role, content, extras = {}) {
  const message = {
    id: `${role}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    role,
    content: String(content || ''),
    createdAt: new Date().toISOString()
  };
  message.swipes = [message.content];
  message.activeSwipeIndex = 0;
  if (Array.isArray(extras.recommendedActions) && extras.recommendedActions.length) {
    message.recommendedActions = extras.recommendedActions;
  }
  if (Array.isArray(extras.recommendedActionOptions) && extras.recommendedActionOptions.length) {
    message.recommendedActionOptions = structuredClone(extras.recommendedActionOptions);
  }
  if (extras.recommendedActionPresentation && typeof extras.recommendedActionPresentation === 'object') {
    message.recommendedActionPresentation = structuredClone(extras.recommendedActionPresentation);
  }
  if (extras.decisionNode && typeof extras.decisionNode === 'object' && !Array.isArray(extras.decisionNode)) {
    message.decisionNode = structuredClone(extras.decisionNode);
  }
  if (extras.turnFrame && typeof extras.turnFrame === 'object' && !Array.isArray(extras.turnFrame)) {
    message.turnFrame = structuredClone(extras.turnFrame);
  }
  if (extras.turnFrameError && typeof extras.turnFrameError === 'object' && !Array.isArray(extras.turnFrameError)) {
    message.turnFrameError = structuredClone(extras.turnFrameError);
  }
  if (extras.agreementIntegrity) message.agreementIntegrity = structuredClone(extras.agreementIntegrity);
  if (extras.narrativeConsistency && typeof extras.narrativeConsistency === 'object') {
    message.narrativeConsistency = structuredClone(extras.narrativeConsistency);
  }
  if (extras.usage && typeof extras.usage === 'object' && !Array.isArray(extras.usage)) {
    message.usage = extras.usage;
  }
  if (extras.actionEnvelope && typeof extras.actionEnvelope === 'object') {
    message.actionEnvelope = structuredClone(extras.actionEnvelope);
  }
  if (extras.actionError) {
    message.actionError = {
      code: String(extras.actionError.code || 'ACTION_PARSE_FAILED'),
      detail: String(extras.actionError.detail || extras.actionError.message || '')
    };
  }
  if (Array.isArray(extras.mvuPatches) && extras.mvuPatches.length) {
    message.mvuPatches = structuredClone(extras.mvuPatches);
  }
  if (extras.mvuError) {
    message.mvuError = {
      code: String(extras.mvuError.code || 'MVU_PATCH_FAILED'),
      detail: String(extras.mvuError.detail || extras.mvuError.message || '')
    };
  }
  if (Array.isArray(extras.lifecycleReports) && extras.lifecycleReports.length) {
    message.lifecycleReports = structuredClone(extras.lifecycleReports);
  }
  if (extras.kind) message.kind = String(extras.kind);
  if (extras.hiddenFromChat === true) message.hiddenFromChat = true;
  if (extras.aborted === true) {
    message.aborted = true;
    message.abortedAt = String(extras.abortedAt || new Date().toISOString());
    message.abortReason = String(extras.abortReason || 'user-stopped').slice(0, 40);
  }
  if (extras.contextExcluded === true) {
    message.contextExcluded = true;
    message.contextExclusionReason = String(extras.contextExclusionReason || 'context-excluded').slice(0, 160);
    message.contextExcludedAt = new Date().toISOString();
  }
  if (extras.speaker) message.speaker = String(extras.speaker).slice(0, 30);
  if (extras.reasoning) message.reasoning = String(extras.reasoning);
  if (extras.emotion) message.emotion = String(extras.emotion).slice(0, 40);
  if (extras.directorGuidance) message.directorGuidance = String(extras.directorGuidance).slice(0, 400);
  if (extras.roleplayPanels && typeof extras.roleplayPanels === 'object' && !Array.isArray(extras.roleplayPanels)) {
    message.roleplayPanels = structuredClone(extras.roleplayPanels);
  }
  if (extras.worldBookActivation && typeof extras.worldBookActivation === 'object' && !Array.isArray(extras.worldBookActivation)) {
    message.worldBookActivation = structuredClone(extras.worldBookActivation);
  }
  if (extras.agentTrace && typeof extras.agentTrace === 'object' && !Array.isArray(extras.agentTrace)) {
    message.agentTrace = structuredClone(extras.agentTrace);
  }
  if (extras.pipelineReport && typeof extras.pipelineReport === 'object' && !Array.isArray(extras.pipelineReport)) {
    message.pipelineReport = structuredClone(extras.pipelineReport);
  }
  message.swipeMetadata = [metadataFromMessage(message)];
  return message;
}

export function mergeRoleplayPanels(previousPanels, currentPanels, assembled) {
  const previous = previousPanels && typeof previousPanels === 'object' ? previousPanels : {};
  const current = currentPanels && typeof currentPanels === 'object' ? currentPanels : {};
  const next = { ...previous, ...current };
  const notice = buildRoleplayRuntimeNotice(next, assembled?.sections);
  if (notice) next.runtimeNotice = notice;
  else delete next.runtimeNotice;
  return next;
}

export function buildRoleplayRuntimeNotice(panels = {}, sections = {}) {
  const notices = [];
  const suppressedBundles = Array.isArray(sections?.communityPresetIntegrity?.finalSuppressed)
    ? sections.communityPresetIntegrity.finalSuppressed
    : [];
  if (suppressedBundles.length) {
    const titles = suppressedBundles
      .map((bundle) => String(bundle?.title || '社区预设').trim())
      .filter(Boolean)
      .slice(0, 2);
    notices.push(`本轮未运行完整预设${titles.length ? `《${titles.join('》《')}》` : ''}：它会超过当前成套运行范围。系统没有执行半套规则，请在预设设置中精简或调整运行预算后再试。`);
  }
  const isFaithfulMode = sections?.executionMode === 'faithful' || sections?.promptStudio?.executionMode === 'faithful';
  const hasStructuredInteraction = ['sceneStatus', 'characterStatus', 'relationshipStatus', 'nextCharacter']
    .some((key) => String(panels?.[key] || '').trim());
  if (!hasStructuredInteraction && !isFaithfulMode) {
    notices.push('本轮未生成结构化交互信息；正文已保留，但人物、关系与场景不会据此自动补写。下一轮将以角色卡、世界书和已确认事实重新校正。');
  }
  return notices.join('\n');
}

export function consistencyConflictDetail(consistency) {
  if (!consistency || consistency.valid) return '';
  const conflicts = Array.isArray(consistency.conflicts) ? consistency.conflicts : [];
  if (!conflicts.length) return '';
  return conflicts
    .map((entry) => `硬事实「${entry.fact || entry.id || '未知'}」与正文片段「${entry.matched || ''}」冲突`)
    .join('；');
}

export function skippedLifecycle(event, reason) {
  return {
    envelopes: [],
    report: {
      event: String(event || ''),
      skipped: true,
      reason: String(reason || '')
    }
  };
}

export function applyConsistencyNotice(panels, consistency) {
  if (!panels || typeof panels !== 'object') return panels;
  if (!consistency || consistency.valid) return panels;
  const detail = consistencyConflictDetail(consistency);
  if (!detail) return panels;
  const existing = String(panels.runtimeNotice || '').trim();
  const notice = `叙事一致性校验未通过：${detail}。已回滚本轮记忆更新，下一轮将基于已确认硬事实重新生成。`;
  return {
    ...panels,
    runtimeNotice: existing ? `${existing}\n${notice}` : notice
  };
}

export async function emitStreamPhase(onPhase, phase) {
  if (typeof onPhase !== 'function') return;
  try {
    await onPhase(phase);
  } catch {
    // UI transport notifications must never interrupt persistence of a completed turn.
  }
}

export function findMessageIndex(session, messageId) {
  const index = (session.messages || []).findIndex((message) => message.id === messageId);
  if (index < 0) throw new Error('MESSAGE_NOT_FOUND');
  return index;
}

export function normalizeSwipes(swipes, fallbackContent) {
  const values = Array.isArray(swipes) ? swipes.map((item) => String(item || '')).filter(Boolean) : [];
  const fallback = String(fallbackContent || '');
  if (fallback && !values.includes(fallback)) values.push(fallback);
  return values;
}

export function mergeActionEnvelopes(left, right) {
  if (!left && !right) return null;
  if (!left) return structuredClone(right);
  if (!right) return structuredClone(left);
  return {
    spec: left.spec || right.spec || 'lra.action/v1',
    id: left.id || right.id,
    actorId: right.actorId || left.actorId || 'narrator',
    summary: [left.summary, right.summary].filter(Boolean).join('；').slice(0, 240),
    baseRevision: null,
    actions: [
      ...(Array.isArray(left.actions) ? structuredClone(left.actions) : []),
      ...(Array.isArray(right.actions) ? structuredClone(right.actions) : [])
    ].slice(0, 20)
  };
}

export function normalizeSwipeMetadata(message, swipes) {
  const metadata = Array.isArray(message?.swipeMetadata)
    ? message.swipeMetadata.map(normalizeSwipeMetadataEntry)
    : [];
  while (metadata.length < swipes.length) metadata.push(emptySwipeMetadata());
  const activeIndex = Number(message?.activeSwipeIndex || 0);
  if (metadata[activeIndex]) {
    const entry = metadata[activeIndex];
    const needsFullBackfill = !entry.actionEnvelope && !entry.mvuPatches?.length && !entry.worldBookActivation
      && (message?.actionEnvelope || message?.mvuPatches?.length || message?.worldBookActivation);
    if (needsFullBackfill) {
      metadata[activeIndex] = metadataFromMessage(message);
    } else {
      if (!entry.reasoning && message?.reasoning) entry.reasoning = String(message.reasoning);
      if (!entry.usage && message?.usage) entry.usage = structuredClone(message.usage);
    }
  }
  return metadata.slice(0, swipes.length);
}

export function normalizeSwipeMetadataEntry(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return emptySwipeMetadata();
  return {
    actionEnvelope: value.actionEnvelope ? structuredClone(value.actionEnvelope) : null,
    actionError: value.actionError ? structuredClone(value.actionError) : null,
    mvuPatches: Array.isArray(value.mvuPatches) ? structuredClone(value.mvuPatches) : [],
    mvuError: value.mvuError ? structuredClone(value.mvuError) : null,
    adjudication: value.adjudication ? structuredClone(value.adjudication) : null,
    recommendedActions: Array.isArray(value.recommendedActions) ? structuredClone(value.recommendedActions) : [],
    recommendedActionOptions: Array.isArray(value.recommendedActionOptions) ? structuredClone(value.recommendedActionOptions) : [],
    recommendedActionPresentation: value.recommendedActionPresentation ? structuredClone(value.recommendedActionPresentation) : null,
    decisionNode: value.decisionNode ? structuredClone(value.decisionNode) : null,
    turnFrame: value.turnFrame ? structuredClone(value.turnFrame) : null,
    turnFrameError: value.turnFrameError ? structuredClone(value.turnFrameError) : null,
    agreementIntegrity: value.agreementIntegrity ? structuredClone(value.agreementIntegrity) : null,
    narrativeQuality: value.narrativeQuality ? structuredClone(value.narrativeQuality) : null,
    narrativeConsistency: value.narrativeConsistency ? structuredClone(value.narrativeConsistency) : null,
    roleplayPanels: value.roleplayPanels ? structuredClone(value.roleplayPanels) : null,
    worldBookActivation: value.worldBookActivation ? structuredClone(value.worldBookActivation) : null,
    speaker: value.speaker ? String(value.speaker).slice(0, 30) : '',
    reasoning: value.reasoning ? String(value.reasoning) : '',
    usage: value.usage && typeof value.usage === 'object' ? structuredClone(value.usage) : null,
    emotion: value.emotion ? String(value.emotion).slice(0, 40) : '',
    directorGuidance: value.directorGuidance ? String(value.directorGuidance).slice(0, 400) : '',
    pipelineReport: value.pipelineReport && typeof value.pipelineReport === 'object' && !Array.isArray(value.pipelineReport)
      ? structuredClone(value.pipelineReport)
      : null
  };
}

export function metadataFromMessage(message) {
  return normalizeSwipeMetadataEntry({
    actionEnvelope: message?.actionEnvelope,
    actionError: message?.actionError,
    mvuPatches: message?.mvuPatches,
    mvuError: message?.mvuError,
    adjudication: message?.adjudication,
    recommendedActions: message?.recommendedActions,
    recommendedActionOptions: message?.recommendedActionOptions,
    recommendedActionPresentation: message?.recommendedActionPresentation,
    decisionNode: message?.decisionNode,
    turnFrame: message?.turnFrame,
    turnFrameError: message?.turnFrameError,
    agreementIntegrity: message?.agreementIntegrity,
    narrativeQuality: message?.narrativeQuality,
    narrativeConsistency: message?.narrativeConsistency,
    roleplayPanels: message?.roleplayPanels,
    worldBookActivation: message?.worldBookActivation,
    speaker: message?.speaker,
    reasoning: message?.reasoning,
    usage: message?.usage,
    emotion: message?.emotion,
    directorGuidance: message?.directorGuidance,
    pipelineReport: message?.pipelineReport
  });
}

export function emptySwipeMetadata() {
  return {
    actionEnvelope: null,
    actionError: null,
    mvuPatches: [],
    mvuError: null,
    adjudication: null,
    recommendedActions: [],
    recommendedActionOptions: [],
    recommendedActionPresentation: null,
    decisionNode: null,
    turnFrame: null,
    turnFrameError: null,
    agreementIntegrity: null,
    narrativeConsistency: null,
    roleplayPanels: null,
    worldBookActivation: null,
    speaker: '',
    reasoning: '',
    usage: null,
    emotion: '',
    directorGuidance: '',
    pipelineReport: null
  };
}

export function applySwipeMetadata(message, metadata) {
  clearMessageWorldUpdate(message);
  const normalized = normalizeSwipeMetadataEntry(metadata);
  if (normalized.actionEnvelope) message.actionEnvelope = normalized.actionEnvelope;
  if (normalized.actionError) message.actionError = normalized.actionError;
  if (normalized.mvuPatches.length) message.mvuPatches = normalized.mvuPatches;
  if (normalized.mvuError) message.mvuError = normalized.mvuError;
  if (normalized.adjudication) message.adjudication = normalized.adjudication;
  if (normalized.recommendedActions.length) message.recommendedActions = normalized.recommendedActions;
  else delete message.recommendedActions;
  if (normalized.recommendedActionOptions.length) message.recommendedActionOptions = normalized.recommendedActionOptions;
  else delete message.recommendedActionOptions;
  if (normalized.recommendedActionPresentation) message.recommendedActionPresentation = normalized.recommendedActionPresentation;
  else delete message.recommendedActionPresentation;
  if (normalized.decisionNode) message.decisionNode = normalized.decisionNode;
  else delete message.decisionNode;
  if (normalized.turnFrame) message.turnFrame = normalized.turnFrame;
  else delete message.turnFrame;
  if (normalized.turnFrameError) message.turnFrameError = normalized.turnFrameError;
  else delete message.turnFrameError;
  if (normalized.agreementIntegrity) message.agreementIntegrity = normalized.agreementIntegrity;
  else delete message.agreementIntegrity;
  if (normalized.narrativeQuality) message.narrativeQuality = normalized.narrativeQuality;
  else delete message.narrativeQuality;
  if (normalized.narrativeConsistency) message.narrativeConsistency = normalized.narrativeConsistency;
  else delete message.narrativeConsistency;
  if (normalized.roleplayPanels) message.roleplayPanels = normalized.roleplayPanels;
  if (normalized.worldBookActivation) message.worldBookActivation = normalized.worldBookActivation;
  if (normalized.speaker) message.speaker = normalized.speaker;
  if (normalized.reasoning) message.reasoning = normalized.reasoning;
  if (normalized.usage) message.usage = normalized.usage;
  if (normalized.emotion) message.emotion = normalized.emotion;
  if (normalized.directorGuidance) message.directorGuidance = normalized.directorGuidance;
  if (normalized.pipelineReport) message.pipelineReport = normalized.pipelineReport;
}

export function clearMessageWorldUpdate(message) {
  delete message.actionEnvelope;
  delete message.actionError;
  delete message.mvuPatches;
  delete message.mvuError;
  delete message.adjudication;
  delete message.recommendedActionOptions;
  delete message.recommendedActionPresentation;
  delete message.decisionNode;
  delete message.turnFrame;
  delete message.turnFrameError;
  delete message.narrativeQuality;
  delete message.narrativeConsistency;
  delete message.roleplayPanels;
  delete message.worldBookActivation;
  delete message.speaker;
  delete message.reasoning;
  delete message.usage;
  delete message.emotion;
  delete message.directorGuidance;
  delete message.pipelineReport;
}

export function buildContinuationRetrievalQuery(messages, fallback = '') {
  const source = Array.isArray(messages) ? messages : [];
  const latestUser = findLatestMeaningfulUserMessage(source);
  const latestAssistant = [...source].reverse().find((message) => (
    String(message?.role || '').toLowerCase() === 'assistant'
    && String(message?.content || '').trim()
  ));
  return [latestUser?.content, latestAssistant?.content]
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .join('\n\n') || String(fallback || '').trim();
}

export function isJourneySetupContent(content) {
  return /^\s*\[\s*(?:命途|开局)设定\s*[：:]?/u.test(String(content || ''));
}

export function buildCanonicalSourceDigest(config, messages, maxChars = 6500) {
  const activeConfig = config && typeof config === 'object' ? config : {};
  const character = activeConfig.characterCard && typeof activeConfig.characterCard === 'object'
    ? activeConfig.characterCard
    : {};
  const transcript = (Array.isArray(messages) ? messages : [])
    .map((message) => String(message?.content || ''))
    .join('\n')
    .slice(-14000);
  const characterDigest = [
    character.name ? `名称：${character.name}` : '',
    character.role ? `身份：${character.role}` : '',
    character.description ? `描述：${String(character.description).slice(0, 1500)}` : '',
    character.personality ? `性格：${String(character.personality).slice(0, 900)}` : '',
    character.scenario ? `场景：${String(character.scenario).slice(0, 1200)}` : '',
    character.firstMessage ? `开场：${String(character.firstMessage).slice(0, 1000)}` : ''
  ].filter(Boolean).join('\n');
  const worldBook = (Array.isArray(activeConfig.worldBook) ? activeConfig.worldBook : [])
    .filter((entry) => entry && entry.enabled !== false)
    .map((entry, index) => ({
      entry,
      index,
      score: scoreCanonicalWorldBookEntry(entry, transcript)
    }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, 12)
    .map(({ entry }) => {
      const title = String(entry.title || entry.name || '未命名世界书条目').trim();
      return `【${title}】${String(entry.content || '').trim().slice(0, 850)}`;
    });
  return [`【角色卡】\n${characterDigest}`, worldBook.length ? `【已启用世界书摘录】\n${worldBook.join('\n')}` : '']
    .filter(Boolean)
    .join('\n\n')
    .slice(0, maxChars);
}

function scoreCanonicalWorldBookEntry(entry, transcript) {
  const keywords = [
    entry?.title,
    ...(Array.isArray(entry?.keywords) ? entry.keywords : []),
    ...(Array.isArray(entry?.secondaryKeywords) ? entry.secondaryKeywords : [])
  ].map((value) => String(value || '').trim()).filter((value) => value.length >= 2);
  const matchScore = keywords.reduce(
    (score, keyword) => score + (transcript.includes(keyword) ? 400 : 0),
    0
  );
  return matchScore + (entry?.constant ? 180 : 0) + Number(entry?.priority || 0);
}

export function chunkText(text) {
  const value = String(text || '');
  const chunks = value.match(/[\s\S]{1,24}/g);
  return chunks || [];
}

export function applyTurnStatePostProcessing(session, { assistantMessage, activeConfig, speaker } = {}) {
  if (!session || typeof session !== 'object') return;
  if (!session.memory || typeof session.memory !== 'object') session.memory = {};
  if (!session.memory.worldState || typeof session.memory.worldState !== 'object') {
    session.memory.worldState = {};
  }
  const worldState = session.memory.worldState;

  const frameDelta = assistantMessage?.turnFrame?.stateDelta;
  if (frameDelta) {
    if (Array.isArray(frameDelta.foreshadowing) && frameDelta.foreshadowing.length) {
      const existingHooks = Array.isArray(worldState.foreshadowing) ? [...worldState.foreshadowing] : [];
      for (const hook of frameDelta.foreshadowing) {
        if (!hook || !hook.id) continue;
        const idx = existingHooks.findIndex((h) => h.id === hook.id);
        if (idx >= 0) existingHooks[idx] = { ...existingHooks[idx], ...hook };
        else existingHooks.push(hook);
      }
      worldState.foreshadowing = existingHooks;
    }
    if (frameDelta.characterKnowledge && typeof frameDelta.characterKnowledge === 'object') {
      worldState.characterKnowledge = {
        ...(worldState.characterKnowledge || {}),
        ...frameDelta.characterKnowledge
      };
    }
  }

  const rejectedIds = new Set((assistantMessage?.adjudication?.rejected || []).map((item) => item.id));
  const hasVisibleClockAdvance = ['accepted', 'partial'].includes(assistantMessage?.adjudication?.status)
    && (assistantMessage?.actionEnvelope?.actions || [])
      .some((action) => action.type === 'clock.advance' && !rejectedIds.has(action.id));
  const offscreenResult = tickOffscreenSimulation({
    worldState,
    groupMembers: activeConfig?.groupMembers || session.settings?.groupMembers || [],
    activeActor: speaker || assistantMessage?.speaker,
    currentLocation: worldState.location,
    narrativeText: assistantMessage?.content,
    simulation: session.memory.simulation,
    allowAmbientAdvance: false,
    allowOffscreenEvents: hasVisibleClockAdvance && resolveEnhancements(session.settings).npcSimulation
  });
  worldState.clock = offscreenResult.clock;
  worldState.offscreenEvents = offscreenResult.offscreenEvents;

  if (worldState.storyGraph && resolveEnhancements(session.settings).plotGuidance) {
    const graphResult = evaluateStoryGraph({
      graph: worldState.storyGraph,
      worldState,
      memoryCards: session.memory.memoryCards,
      timeline: worldState.timeline
    });
    worldState.storyGraph = graphResult.graph;
  }
}
