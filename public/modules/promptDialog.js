/**
 * 轻量应用内输入弹窗，替代浏览器原生 window.prompt()（保持暗色主题一致性）。
 * 返回 Promise<string | null>：确认时返回输入字符串，取消或 Esc 时返回 null。
 */
export function openInAppPromptDialog({
  title = '请输入',
  initialValue = '',
  placeholder = '',
  confirmText = '确认',
  cancelText = '取消',
  documentObject = globalThis.document
} = {}) {
  if (!documentObject?.createElement || !documentObject?.body) {
    return Promise.resolve(globalThis.window?.prompt?.(title, initialValue) ?? null);
  }

  return new Promise((resolve) => {
    let settled = false;
    const overlay = documentObject.createElement('div');
    overlay.className = 'lingshu-prompt-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');

    const card = documentObject.createElement('div');
    card.className = 'lingshu-prompt-dialog';

    const heading = documentObject.createElement('h3');
    heading.className = 'lingshu-prompt-title';
    heading.textContent = String(title || '请输入');

    const input = documentObject.createElement('textarea');
    input.className = 'lingshu-prompt-input';
    input.rows = 3;
    input.value = String(initialValue ?? '');
    input.placeholder = placeholder || '输入指令或内容...';

    const actions = documentObject.createElement('div');
    actions.className = 'lingshu-prompt-actions';

    const cancelBtn = documentObject.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'ghost-button compact';
    cancelBtn.textContent = cancelText;

    const confirmBtn = documentObject.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'primary-button compact';
    confirmBtn.textContent = confirmText;

    const finish = (value) => {
      if (settled) return;
      settled = true;
      documentObject.removeEventListener('keydown', onKeyDown, true);
      overlay.remove();
      resolve(value);
    };

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        finish(null);
      } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        event.stopPropagation();
        finish(input.value);
      }
    };

    cancelBtn.addEventListener('click', () => finish(null));
    confirmBtn.addEventListener('click', () => finish(input.value));
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) finish(null);
    });

    actions.append(cancelBtn, confirmBtn);
    card.append(heading, input, actions);
    overlay.append(card);
    documentObject.body.append(overlay);
    documentObject.addEventListener('keydown', onKeyDown, true);
    input.focus?.();
    input.select?.();
  });
}
