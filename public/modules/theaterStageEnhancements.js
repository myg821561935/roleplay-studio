import { rollFateCheck, renderFateCheckCard } from './fateCheckRoller.js';
import { createVnStageOverlayController } from './vnStageOverlay.js';
import {
  createGreetingCarouselNode,
  openIllustrationLightbox,
  requestGenerateIllustration,
  requestRemoveIllustration,
  requestSwitchOpeningGreeting
} from './sceneIllustrationAndGreetings.js';
import { createFateBranchDrawerController } from './fateBranchDrawer.js';
import { createAmbientSoundscapeController, pickVoiceForSpeaker } from './ambientSoundscape.js';
import { createPacingDirectorController, formatHudDraftAction } from './pacingDirector.js';
import { createComposerCoPilotController } from './composerCoPilot.js';
import { createEnsembleForeshadowingBarController } from './ensembleForeshadowingBar.js';
import { createBackgroundStreamReconnectController } from './backgroundStreamReconnect.js';
import { createStateTimeMachineController } from './stateTimeMachineUi.js';

export function enhanceDialogueSpeechButtons({
  messagesEl,
  enabled = false,
  documentObject = globalThis.document
} = {}) {
  if (!messagesEl || !enabled || typeof documentObject?.createElement !== 'function') return;
  const blocks = [...(messagesEl.querySelectorAll?.('blockquote.narrative-block--dialogue') || [])];
  blocks.forEach((block, index) => {
    if (block.querySelector?.('.narrative-dialogue-speak')) return;
    const btn = documentObject.createElement('button');
    btn.type = 'button';
    btn.className = 'narrative-dialogue-speak';
    btn.dataset.dialogueSpeakIndex = String(index);
    btn.textContent = '🔊';
    btn.title = '仅朗读此句角色台词';
    btn.setAttribute?.('aria-label', '仅朗读此句角色台词');
    block.append?.(btn);
  });
}

export function createTheaterStageEnhancementsController({
  state = {},
  els = {},
  apiRequest = async () => ({}),
  getCurrentSessionId = () => 'main',
  replaceSession = () => state.session,
  renderMessages = () => {},
  setStatus = () => {},
  humanizeApiError = (error) => error?.message || String(error),
  isProviderConfigured = () => false,
  onSpeakLine = async () => {},
  onInspectCharacters = () => {},
  onTargetSpeakerChanged = () => {},
  onOpenAuthoring = () => {},
  refreshInspector = () => {},
  setStreamingState = () => {},
  documentObject = globalThis.document,
  windowObject = globalThis.window,
  storage = globalThis.localStorage
} = {}) {
  let bound = false;

  const vnStage = createVnStageOverlayController({
    state,
    els,
    onInspectCharacters,
    documentObject,
    windowObject,
    storage
  });

  const branchDrawer = createFateBranchDrawerController({
    state,
    els,
    apiRequest,
    getCurrentSessionId,
    replaceSession,
    renderMessages,
    setStatus,
    documentObject
  });

  const soundscape = createAmbientSoundscapeController({
    state,
    documentObject,
    windowObject,
    storage
  });

  const pacingDirector = createPacingDirectorController({
    state,
    documentObject
  });

  const composerCoPilot = createComposerCoPilotController({
    els,
    documentObject
  });

  const stateTimeMachine = createStateTimeMachineController({
    state,
    els,
    apiRequest,
    getCurrentSessionId,
    replaceSession,
    renderMessages,
    refreshInspector,
    setStatus,
    humanizeApiError,
    documentObject
  });

  const ensembleRadar = createEnsembleForeshadowingBarController({
    state,
    els,
    apiRequest,
    getCurrentSessionId,
    replaceSession,
    setStatus,
    humanizeApiError,
    onTargetSpeakerChanged,
    onOpenAuthoring,
    onOpenTimeMachine: () => { void stateTimeMachine.open(); },
    documentObject
  });

  const backgroundReconnect = createBackgroundStreamReconnectController({
    state,
    els,
    apiRequest,
    getCurrentSessionId,
    replaceSession,
    renderMessages,
    refreshInspector,
    setStreamingState,
    setStatus,
    documentObject
  });

  function syncGreetingCarousel() {
    if (!els.messages) return;
    els.messages.querySelectorAll?.('.greeting-carousel-bar').forEach((node) => node.remove?.());
    const carousel = createGreetingCarouselNode({ session: state.session, state, documentObject });
    if (!carousel) return;
    const firstAssistant = els.messages.querySelector?.('article.message.assistant');
    if (firstAssistant?.prepend) firstAssistant.prepend(carousel);
  }

  function handleMessageAreaClick(event) {
    const target = event?.target;
    if (!target?.closest) return;

    const fateRollBtn = target.closest('[data-fate-check-roll], [data-fate-check-reroll]');
    if (fateRollBtn) {
      const panel = fateRollBtn.closest('.recommended-actions');
      if (panel) renderFateCheckCard({ container: panel, state, rollResult: rollFateCheck(), documentObject });
      return;
    }

    const timeMachineBtn = target.closest('[data-time-machine]');
    if (timeMachineBtn) {
      void stateTimeMachine.open({ focusMessageId: timeMachineBtn.dataset.timeMachine || '' });
      return;
    }

    const fateToggleBtn = target.closest('[data-fate-check-toggle]');
    if (fateToggleBtn && state.pendingFateCheck) {
      state.pendingFateCheck.enabled = !state.pendingFateCheck.enabled;
      const enabled = state.pendingFateCheck.enabled;
      fateToggleBtn.classList?.toggle?.('is-active', enabled);
      fateToggleBtn.textContent = enabled ? '✓ 已带入' : '已取消带入';
      return;
    }

    const greetingBtn = target.closest('[data-opening-greeting-index]');
    if (greetingBtn) {
      const greetingIndex = Number(greetingBtn.dataset.openingGreetingIndex);
      void requestSwitchOpeningGreeting({
        greetingIndex,
        apiRequest,
        getCurrentSessionId,
        replaceSession,
        state,
        renderMessages,
        setStatus,
        els,
        humanizeApiError
      });
      return;
    }

    const illustrateBtn = target.closest('[data-illustrate-message]');
    if (illustrateBtn) {
      void requestGenerateIllustration({
        messageId: illustrateBtn.dataset.illustrateMessage,
        apiRequest,
        getCurrentSessionId,
        replaceSession,
        state,
        renderMessages,
        setStatus,
        els,
        humanizeApiError
      });
      return;
    }

    const removeIllustBtn = target.closest('[data-remove-illustration]');
    if (removeIllustBtn) {
      void requestRemoveIllustration({
        messageId: removeIllustBtn.dataset.removeIllustration,
        apiRequest,
        getCurrentSessionId,
        replaceSession,
        state,
        renderMessages,
        setStatus,
        els,
        humanizeApiError
      });
      return;
    }

    const zoomImg = target.closest('[data-illustration-zoom]');
    if (zoomImg) {
      openIllustrationLightbox(zoomImg.dataset.illustrationZoom, zoomImg.alt, documentObject);
      return;
    }

    const hudChip = target.closest('[data-hud-chip-value], [data-hud-action-value]');
    if (hudChip && els.chatInput) {
      const key = hudChip.dataset.hudChipKey || hudChip.dataset.hudActionKey || '';
      const val = hudChip.dataset.hudChipValue || hudChip.dataset.hudActionValue || '';
      const draft = formatHudDraftAction(key, val);
      if (draft) {
        const existing = String(els.chatInput.value || '').trim();
        els.chatInput.value = existing ? `${existing} ${draft}` : draft;
        els.chatInput.dispatchEvent?.(new Event('input', { bubbles: true }));
        els.chatInput.focus?.();
        setStatus(els.composerStatus || els.sessionStatus, `已带入「${val}」到输入框，可编辑后发送`, 'ok');
      }
      return;
    }

    const dialogueSpeakBtn = target.closest('.narrative-dialogue-speak');
    if (dialogueSpeakBtn) {
      const block = dialogueSpeakBtn.closest('blockquote.narrative-block--dialogue');
      const speaker = block?.querySelector?.('.narrative-speaker span')?.textContent?.trim() || '';
      const lineCopy = block?.querySelector?.('.narrative-dialogue-copy')?.textContent?.trim() || '';
      const article = block?.closest?.('article.message');
      const idBase = article?.querySelector?.('[data-edit-message]')?.dataset?.editMessage || `line-${Date.now()}`;
      if (lineCopy) {
        void onSpeakLine({
          id: `${idBase}#line-${dialogueSpeakBtn.dataset.dialogueSpeakIndex || '0'}`,
          content: lineCopy,
          speaker,
          voiceOverride: pickVoiceForSpeaker(speaker)
        });
      }
    }
  }

  function handleMessageAreaKeyDown(event) {
    if (event?.key !== 'Enter' && event?.key !== ' ') return;
    const hudChip = event?.target?.closest?.('[data-hud-chip-value], [data-hud-action-value]');
    if (!hudChip) return;
    event.preventDefault?.();
    handleMessageAreaClick(event);
  }

  function bind() {
    if (bound) return;
    bound = true;
    vnStage.bind();
    branchDrawer.bind();
    soundscape.bind();
    pacingDirector.bind();
    composerCoPilot.bind();
    ensembleRadar.bind();
    backgroundReconnect.bind();
    els.messages?.addEventListener?.('click', handleMessageAreaClick);
    els.messages?.addEventListener?.('keydown', handleMessageAreaKeyDown);
  }

  function sync() {
    syncGreetingCarousel();
    enhanceDialogueSpeechButtons({
      messagesEl: els.messages,
      enabled: isProviderConfigured(state.config?.providers),
      documentObject
    });
    vnStage.sync();
    branchDrawer.sync();
    soundscape.sync();
    pacingDirector.sync();
    composerCoPilot.sync();
    ensembleRadar.sync();
    backgroundReconnect.sync();
  }

  return {
    bind,
    sync,
    vnStage,
    branchDrawer,
    soundscape,
    pacingDirector,
    composerCoPilot,
    ensembleRadar,
    backgroundReconnect,
    stateTimeMachine,
    stopBackgroundStream: () => backgroundReconnect.requestServerAbort()
  };
}
