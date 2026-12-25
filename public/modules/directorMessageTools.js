export const GUIDED_REGENERATE_PRESETS = Object.freeze([
  { label: '👗 校准衣着/伤势/位置', value: '严格校准在场人物的衣着、伤势、手持物品与站位连续性' },
  { label: '🛑 禁替玩家越权', value: '绝对禁止替玩家说话、做决定或抢写主角动作' },
  { label: '⚡ 加快冲突推进', value: '减少冗余环境铺陈，直接推进关键冲突与实质后果' },
  { label: '💬 深化对白张力', value: '加强对话潜台词、语气层次与人物间情绪拉扯' },
  { label: '⏳ 推进时间转场', value: '自然推进半刻钟并平滑过渡到下一场景动作' },
  { label: '📜 贴合原卡文风', value: '严格回归角色卡原始性格边界与文风语感' }
]);

export const GUIDED_PARTIAL_REWRITE_PRESETS = Object.freeze([
  { label: '✨ 凝练文学质感', value: '凝练措辞、增强意象与画面感，保留原意与事实' },
  { label: '💬 强化角色语气', value: '让台词与口癖更贴合角色性格与当下心境' },
  { label: '🔍 补充动作细节', value: '细化神态、微动作与环境光影互动细节' },
  { label: '✂️ 删减心理独白', value: '精简重复的心理独白，改用外部动作和留白表达' }
]);

/**
 * 导演控场消息工具栏扩展：微调重掷（Guided Swipe）与正文局部选段改写。
 */
export function appendAssistantDirectorTools({ wrap, moreWrap = wrap, messageId, createToolButton }) {
  wrap.append(createToolButton('guidedRegenerate', messageId, '微调重掷'));
  moreWrap.append(createToolButton('partialRewrite', messageId, '局部改写'));
  moreWrap.append(createToolButton('timeMachine', messageId, '⏪ 时光机'));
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
  const guidance = await requestPrompt(
    '输入本轮重生成的导演微调指令（仅本次生效，不写入设置）',
    '',
    '无法打开微调输入框',
    { presets: GUIDED_REGENERATE_PRESETS }
  );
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
  const instruction = await requestPrompt(
    '输入针对该片段的改写要求（留空则仅润色文笔与细节）',
    '',
    '无法打开改写要求框',
    { presets: GUIDED_PARTIAL_REWRITE_PRESETS }
  );
  if (instruction === null || instruction === undefined) return null;
  return runMutation({
    path: `/api/messages/${encodeURIComponent(messageId)}/rewrite-selection`,
    body: { selectedText: String(selectedText).trim(), instruction: String(instruction || '').trim() },
    pendingMessage: '正在局部改写选定片段...',
    successMessage: '已完成局部改写并生成新分支',
    errorPrefix: '局部改写失败'
  });
}
