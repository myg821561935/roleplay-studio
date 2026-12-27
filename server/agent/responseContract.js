export const RESPONSE_LENGTH_MODES = Object.freeze(['compact', 'balanced', 'long']);

const RESPONSE_LENGTH_PROFILES = Object.freeze({
  compact: Object.freeze({
    label: '紧凑推进',
    target: '600-1000 个中文字符',
    beats: '至少完成 1 个清晰的场景节拍，并产生 1 项可见变化'
  }),
  balanced: Object.freeze({
    label: '标准推进',
    target: '1200-2000 个中文字符',
    beats: '完成 2-4 个相互承接的场景节拍，并产生至少 2 项可见变化'
  }),
  long: Object.freeze({
    label: '长篇推进',
    target: '2000-3200 个中文字符',
    beats: '完成 3-5 个相互承接的场景节拍，形成一个相对完整的场景单元'
  })
});

export function normalizeResponseLengthMode(value) {
  const mode = String(value || '').trim();
  return RESPONSE_LENGTH_MODES.includes(mode) ? mode : 'balanced';
}

export function buildResponseContractPrompt(value, { generationType = 'normal', roleplayMode = 'dm', pausePlot = false } = {}) {
  if (pausePlot) return [
    '# 本轮确认回答范围',
    roleplayMode !== 'director' ? '玩家是提问人。用旁白直接核对，或让在场且知情的其他角色回答。不要给玩家添加答复、发言标签或自问自答。' : '',
    '本轮只核对事实：按问题顺序给出答案，或说明人物所知的边界，然后自然结束。保留原卡的称呼、语气、视角和辅助区块格式。',
    '本轮不适用通用的最低篇幅、推进节拍、可见变化或结尾悬念要求；无需为了满足这些要求新增来客、任务、交接、倒计时或反问催促玩家选择。',
    '已有事实按记录回答，不能为了润色补造过去的动作、次序、姿势、对白或经过的时间。已存在的危机可以作为背景，不能借确认把它推进到新阶段。',
    '辅助状态区只反映当前事实。没有未决问题时决策类型用 open-state、requiresPlayerResponse 为 false；没有适当选项时可省略行动建议，原预设要求该区块时保留空区块。'
  ].join('\n');
  const mode = normalizeResponseLengthMode(value);
  const profile = RESPONSE_LENGTH_PROFILES[mode];

  return [
    `# 本轮正文篇幅与推进契约（${profile.label}）`,
    `正文目标：${profile.target}，不包含隐藏控制区、状态面板和行动选项。`,
    `场景推进：${profile.beats}。可见变化包括新事实、关系反应、资源得失、风险变化、事件时钟推进或即时后果。`,
    '先写人物反馈和实际后果，再在需要玩家决策的位置收束。同幕景物与时辰栏一致，转场、跳时和物品重新取用要有依据。',
    '不得替玩家决定重大选择，也不得用重复描写、复述设定、状态面板或选项列表凑篇幅。字数是参考而非下限。若当前互动已经自然完成或需要玩家决定，应及时收束；不得为凑篇幅添加空洞描写或新的前置条件。',
    '素材和原预设中的专属文风与格式仍然有效；用户在本轮明确要求简短、详细、快进或指定字数时，以用户要求为准。'
  ].join('\n');
}
