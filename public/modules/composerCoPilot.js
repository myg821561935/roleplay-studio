export function createComposerCoPilotController({
  els = {},
  documentObject = globalThis.document
} = {}) {
  let bound = false;
  let copilotBar = null;
  let impersonateChip = null;
  let rewriteChip = null;

  function syncDraftState() {
    const input = els.chatInput;
    if (!input) return;
    const text = String(input.value || '');
    const hasDraft = text.trim().length > 0;
    impersonateChip?.classList?.toggle?.('is-recommended', !hasDraft);
    rewriteChip?.classList?.toggle?.('is-recommended', hasDraft);
    if (rewriteChip) rewriteChip.disabled = !hasDraft;

    if (typeof input.scrollHeight === 'number' && input.style) {
      input.style.height = 'auto';
      const nextHeight = Math.max(36, Math.min(136, input.scrollHeight || 36));
      input.style.height = `${nextHeight}px`;
    }
  }

  function ensureBar() {
    if (typeof documentObject?.createElement !== 'function') return null;
    const rail = documentObject.querySelector?.('.composer-command-rail');
    if (!rail) return null;
    const existing = rail.querySelector?.('.composer-copilot-inline');
    if (existing) {
      copilotBar = existing;
      impersonateChip = existing.querySelector('[data-copilot-action="impersonate"]');
      rewriteChip = existing.querySelector('[data-copilot-action="rewrite"]');
      return existing;
    }

    copilotBar = documentObject.createElement('div');
    copilotBar.className = 'composer-copilot-inline';
    copilotBar.setAttribute('role', 'group');
    copilotBar.setAttribute('aria-label', '灵犀创作副驾');

    impersonateChip = documentObject.createElement('button');
    impersonateChip.type = 'button';
    impersonateChip.className = 'copilot-pill is-recommended';
    impersonateChip.dataset.copilotAction = 'impersonate';
    impersonateChip.textContent = '🎭 灵犀代写';
    impersonateChip.title = '结合主角人设与当前局势起草下一句行动';

    rewriteChip = documentObject.createElement('button');
    rewriteChip.type = 'button';
    rewriteChip.className = 'copilot-pill';
    rewriteChip.dataset.copilotAction = 'rewrite';
    rewriteChip.textContent = '✨ 润色';
    rewriteChip.title = '润色输入框中的行动或台词描写';

    copilotBar.append(impersonateChip, rewriteChip);
    const stageActions = rail.querySelector?.('.stage-actions');
    if (stageActions && typeof rail.insertBefore === 'function') {
      rail.insertBefore(copilotBar, stageActions);
    } else {
      rail.append?.(copilotBar);
    }
    return copilotBar;
  }

  function bind() {
    if (bound) return;
    bound = true;
    const bar = ensureBar();
    bar?.addEventListener?.('click', (event) => {
      const btn = event.target?.closest?.('[data-copilot-action]');
      if (!btn) return;
      const action = btn.dataset.copilotAction;
      if (action === 'impersonate') {
        documentObject.getElementById?.('impersonate-chat-input')?.click?.();
      } else if (action === 'rewrite') {
        documentObject.getElementById?.('rewrite-chat-input')?.click?.();
      }
    });
    els.chatInput?.addEventListener?.('input', syncDraftState);
    syncDraftState();
  }

  function sync() {
    ensureBar();
    syncDraftState();
  }

  return { bind, sync, syncDraftState };
}
