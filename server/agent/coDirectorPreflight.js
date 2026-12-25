export function buildCoDirectorPreflightMessages({
  characterCard = {},
  recentMessages = [],
  userMessage = '',
  authoring = {},
  pacingBeat = ''
} = {}) {
  const cardName = String(characterCard?.name || '主角团').trim();
  const excerpt = (Array.isArray(recentMessages) ? recentMessages : [])
    .slice(-3)
    .map((m) => `${m.role === 'user' ? '玩家' : (m.speaker || '旁白')}：${String(m.content || '').slice(0, 180)}`)
    .join('\n');
  const openPromises = (Array.isArray(authoring?.promises) ? authoring.promises : [])
    .filter((p) => p && (p.status === 'open' || p.status === 'advanced'))
    .slice(0, 3)
    .map((p) => p.title)
    .join('；');

  return [
    {
      role: 'system',
      content: [
        '你是互动叙事剧场的幕前副导演，只负责在主力作家动笔前写 3 行极简分镜提纲。',
        '严禁编写正文、严禁替玩家行动、严禁输出思考过程或 JSON。',
        '固定按 3 行输出（总字数 ≤ 180 字）：',
        '动机：<在场角色此刻真实心理与潜台词>',
        '节拍：<本幕推进重点与留白钩子>',
        '禁忌：<需规避的设定/衣着/位置/越权错误>'
      ].join('\n')
    },
    {
      role: 'user',
      content: [
        `核心角色：${cardName}`,
        pacingBeat && pacingBeat !== 'auto' ? `本轮节拍指令：${pacingBeat}` : '',
        openPromises ? `待回收伏笔：${openPromises}` : '',
        excerpt ? `近况：\n${excerpt}` : '',
        `玩家本轮行动：${String(userMessage || '').slice(0, 260)}`
      ].filter(Boolean).join('\n\n')
    }
  ];
}

export function formatCoDirectorGuidance(rawText = '') {
  const cleaned = String(rawText || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```[\s\S]*?```/g, '')
    .trim()
    .slice(0, 280);
  if (!cleaned) return '';
  return `【副导演幕前推演】\n${cleaned}`;
}

export async function maybeRunCoDirectorPreflight({
  enabled = false,
  provider = null,
  fallbackChain = [],
  completeFn = null,
  context = {}
} = {}) {
  if (!enabled || !provider || typeof completeFn !== 'function') return '';
  try {
    const messages = buildCoDirectorPreflightMessages(context);
    const result = await completeFn({
      provider,
      fallbackChain,
      messages,
      taskKey: 'suggest'
    });
    const text = typeof result === 'string' ? result : (result?.content || '');
    return formatCoDirectorGuidance(text);
  } catch {
    // 副导演预演属于增强层，任何异常静默降级，绝不阻断主力正文生成
    return '';
  }
}
