export function buildRewriteMessages({ target, text, instruction, context = '' }) {
  const normalizedTarget = normalizeRewriteTarget(target);
  const recommendedActionRules = normalizedTarget === 'recommended-action'
    ? [
        '这是玩家已经选定的行动意图，请把它展开成当前主角真正会说、会做的一段行动。',
        '使用第一人称或与最近玩家消息一致的视角，控制在一至三句。',
        '体现角色的身份、性格、措辞和现场环境；需要询问时写出自然、明确的台词。',
        '只能补充动作、语气、观察和表达方式，不得新增行动结果、隐藏知识、NPC回应或新的核心决定。'
      ]
    : [];
  const system = [
    '# Magic Rewrite 改写器',
    '你负责把用户提供的文本改写得更适合沉浸式角色扮演创作。',
    '只输出改写后的文本，不要解释，不要加标题，不要使用 Markdown 代码块。',
    '保持原意、视角和用户已经决定的行动，不新增关键剧情事实，不替用户做新的核心选择。',
    '可以增强节奏、感官细节、语气、画面感和角色扮演可读性。',
    normalizedTarget === 'chat-input' ? '请在保留原意的基础上切实优化表达与神态动作细节（贴合当前剧本语风，避免原封不动复述原文）。' : '',
    ...recommendedActionRules
  ].join('\n');
  const user = [
    `目标字段：${normalizedTarget}`,
    `改写要求：${String(instruction || '').trim() || '更有画面感，适合作为下一轮角色行动或旁白输入。'}`,
    context ? `\n当前扮演上下文：\n${context}` : '',
    '',
    normalizedTarget === 'recommended-action' ? '选定行动意图：' : '原文：',
    text
  ].filter((line) => line !== '').join('\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: user }
  ];
}

export function buildRecommendedActionContext({ session, characterCard }) {
  const card = characterCard && typeof characterCard === 'object' ? characterCard : {};
  const memory = session?.memory && typeof session.memory === 'object' ? session.memory : {};
  const worldState = memory.worldState && typeof memory.worldState === 'object' ? memory.worldState : {};
  const protagonist = worldState.protagonist && typeof worldState.protagonist === 'object'
    ? worldState.protagonist
    : {};
  const narrativeState = memory.narrativeState && typeof memory.narrativeState === 'object'
    ? memory.narrativeState
    : {};
  const explicitRole = card.role && card.role !== card.creator ? card.role : '';
  const messages = Array.isArray(session?.messages) ? session.messages : [];
  const recentMessages = messages.slice(-4).map((message) => {
    const speaker = message.role === 'user' ? '玩家' : (message.speaker || '旁白');
    return `${speaker}：${compactRewriteContext(message.content, 900)}`;
  });
  const latestAssistant = [...messages].reverse().find((message) => message?.role === 'assistant');
  const panels = latestAssistant?.roleplayPanels && typeof latestAssistant.roleplayPanels === 'object'
    ? latestAssistant.roleplayPanels
    : {};

  return [
    ['主角', protagonist.name || card.name],
    ['身份', explicitRole || protagonist.realm],
    ['性格与行动习惯', card.personality],
    ['人物背景', card.description],
    ['角色语言示例', card.exampleDialog],
    ['当前地点', worldState.location?.current || worldState.location],
    ['当前主线', narrativeState.activeArc || worldState.activeArc || worldState.quest],
    ['本幕环境', panels.sceneStatus],
    ['本幕人物状态', panels.characterStatus],
    ['最近对话', recentMessages.join('\n')]
  ]
    .map(([label, value]) => [label, compactRewriteContext(value, label === '最近对话' ? 2400 : 700)])
    .filter(([, value]) => value)
    .map(([label, value]) => `${label}：${value}`)
    .join('\n');
}

export function compactRewriteContext(value, maxLength = 700) {
  if (value === undefined || value === null || value === '') return '';
  const text = Array.isArray(value)
    ? value.map((item) => compactRewriteContext(item, maxLength)).filter(Boolean).join('；')
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value);
  const compact = text.replace(/\s+/g, ' ').trim();
  return compact.length > maxLength ? `${compact.slice(0, maxLength)}…` : compact;
}

export function normalizeRewriteTarget(target) {
  const value = String(target || '').trim();
  return value || 'chat-input';
}

export function buildImpersonateMessages({ session, characterCard, persona, draftHint = '' }) {
  const playerPersona = persona && persona.enabled ? persona : {};
  const playerName = playerPersona.name || session?.memory?.worldState?.protagonist?.name || '主角';
  const context = buildRecommendedActionContext({ session, characterCard });
  const system = [
    '# 玩家行动代写器 (Impersonate)',
    '你正在协助玩家起草下一句行动或台词草稿，方便玩家直接发送或略作修改。',
    '只输出玩家角色自己的一段行动、神态观察或台词（1至3句），不要输出标题、引号说明或代码块。',
    '严格站在玩家角色视角，不得替 NPC 说话、行动，也不得擅自判定行动是否成功或推进结果。'
  ].join('\n');
  const user = [
    `玩家角色：${playerName}`,
    playerPersona.personality ? `玩家性格：${compactRewriteContext(playerPersona.personality, 300)}` : '',
    playerPersona.description ? `玩家背景：${compactRewriteContext(playerPersona.description, 400)}` : '',
    context ? `\n当前局势：\n${context}` : '',
    String(draftHint || '').trim() ? `\n玩家初步想法：${String(draftHint).trim()}` : ''
  ].filter(Boolean).join('\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: user }
  ];
}

export function buildPartialSelectionRewriteMessages({ fullContent, selectedText, instruction = '', context = '' }) {
  const system = [
    '# 正文局部选段改写器',
    '你负责按用户要求局部改写小说正文中的指定片段。',
    '只输出改写后的该片段本身，不要输出前后文、不要解释、不要加引号或 Markdown 代码块。',
    '严格保持与前后文语法、人称、时态与已确认事实衔接自然，不得新增与上下文冲突的关键设定。'
  ].join('\n');
  const excerpt = compactRewriteContext(fullContent, 1600);
  const user = [
    context ? `当前设定背景：\n${context}` : '',
    `所在段落上下文：\n${excerpt}`,
    `\n需要改写的原片段：\n${selectedText}`,
    `\n改写要求：${String(instruction || '').trim() || '增强文笔、神态细节与画面感，保持剧情一致。'}`
  ].filter(Boolean).join('\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: user }
  ];
}

export function cleanRewriteText(content) {
  const text = String(content || '').trim();
  const fenced = text.match(/^```(?:\w+)?\s*([\s\S]*?)\s*```$/);
  const unfenced = fenced ? fenced[1].trim() : text;
  return unfenced
    .replace(/^(改写后|润色后|结果|输出)[:：]\s*/i, '')
    .trim();
}
