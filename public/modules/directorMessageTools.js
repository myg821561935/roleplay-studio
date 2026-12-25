/**
 * 导演控场消息工具栏扩展：微调重掷（Guided Swipe）与正文局部选段改写。
 */
export function appendAssistantDirectorTools({ wrap, moreWrap = wrap, messageId, createToolButton }) {
  wrap.append(createToolButton('guidedRegenerate', messageId, '微调重掷'));
  moreWrap.append(createToolButton('partialRewrite', messageId, '局部改写'));
}

export function readSelectedMessageFragment(control, windowObject = globalThis.window) {
  const selectionText = String(windowObject?.getSelection?.()?.toString?.() || '').trim();
  if (!selectionText) return '';
  const article = control?.closest?.('article.message');
  const articleText = String(article?.textContent || '');
  if (articleText && !articleText.includes(selectionText)) return '';
  return selectionText;
}

export async function runGuidedRegenerateAction({
  messageId,
  findMessage,
  isBusy,
  reportBusy,
  requestPrompt,
  runMutation
}) {
  const message = findMessage(messageId);
  if (!message || message.role !== 'assistant') return null;
  if (isBusy()) { reportBusy(); return null; }
  const guidance = await requestPrompt('输入本轮重生成的导演微调指令（仅本次生效，不写入设置）', '', '无法打开微调输入框');
  if (guidance === null || guidance === undefined || !String(guidance).trim()) return null;
  return runMutation({
    path: `/api/messages/${encodeURIComponent(messageId)}/regenerate`,
    body: { directorGuidance: String(guidance).trim() },
    pendingMessage: '正在按导演指令微调重掷...',
    successMessage: '已生成定向微调的新 Swipe',
    errorPrefix: '微调重掷失败'
  });
}

export async function runPartialRewriteAction({
  messageId,
  control,
  findMessage,
  isBusy,
  reportBusy,
  requestPrompt,
  setStatus,
  els,
  runMutation,
  windowObject = globalThis.window
}) {
  const message = findMessage(messageId);
  if (!message || message.role !== 'assistant') return null;
  if (isBusy()) { reportBusy(); return null; }
  const preselected = readSelectedMessageFragment(control, windowObject);
  const selectedText = preselected || await requestPrompt(
    '请确认或输入需要局部改写的原文片段',
    String(message.content || '').slice(0, 120),
    '无法打开片段选择框'
  );
  if (!selectedText || !String(selectedText).trim()) return null;
  if (!String(message.content || '').includes(String(selectedText).trim())) {
    setStatus(els.sessionStatus, '未在消息正文找到匹配的原文片段，请精准选取片段', 'error');
    return null;
  }
  const instruction = await requestPrompt('输入针对该片段的改写要求（留空则仅润色文笔与细节）', '', '无法打开改写要求框');
  if (instruction === null || instruction === undefined) return null;
  return runMutation({
    path: `/api/messages/${encodeURIComponent(messageId)}/rewrite-selection`,
    body: { selectedText: String(selectedText).trim(), instruction: String(instruction || '').trim() },
    pendingMessage: '正在局部改写选定片段...',
    successMessage: '已完成局部改写并生成新分支',
    errorPrefix: '局部改写失败'
  });
}
