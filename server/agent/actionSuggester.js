import { cleanJourneyOpening } from '../../public/modules/journeyText.js';

const VALID_STRATEGIES = new Set(['回应', '试探', '观察', '回避', '博弈', '对抗', '合作', '行动']);
const STRATEGY_INTENTS = Object.freeze({
  回应: 'engage',
  试探: 'clarify',
  观察: 'observe',
  回避: 'withhold',
  博弈: 'deceive',
  对抗: 'confront',
  合作: 'engage',
  行动: 'act'
});
const INTENT_STANCES = Object.freeze({
  engage: 'cooperate',
  clarify: 'probe',
  observe: 'observe',
  withhold: 'evade',
  deceive: 'probe',
  confront: 'confront',
  act: 'open'
});
const CLICHE_PATTERN = /^(?:收敛心神.*细细梳理|面上维持如常神色.*按部就班|暗自调息并检查随身所携之物|观察四周动静|等待对方反应|思考下一步)/u;
const PROTOCOL_LEAK_PATTERN = /(?:<\/?(?:think|analysis|plot|turn_frame|recommended_actions|normal_status|relationship_status)\b|```)/i;

function compact(value, maxLength = 240) {
  const text = String(value || '')
    .replace(/```(?:html|xml|markdown|md|json|ya?ml)?[\s\S]*?```/gi, ' ')
    .replace(/<\/?[A-Za-z][^>]*>/g, ' ')
    .replace(/(?:系统指令|核心规则|NPC情绪稳定规则|创作约束|输出要求)[：:][\s\S]*/gi, ' ')
    .replace(/禁止[^\n。；;]*使用以下词汇[：:][\s\S]*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

function resolveLocation(session, assistantMessage) {
  const raw = assistantMessage?.sceneLocation
    ?? assistantMessage?.turnFrame?.scene?.location
    ?? session?.memory?.worldState?.location?.current
    ?? session?.memory?.worldState?.location;
  return typeof raw === 'string' ? raw.trim() : '';
}

function collectRecentActions(messages = [], excludeMessageId = '') {
  const items = [];
  for (const msg of (Array.isArray(messages) ? messages : []).slice(-6)) {
    if (msg?.role !== 'assistant' || msg?.id === excludeMessageId) continue;
    for (const action of (Array.isArray(msg.recommendedActions) ? msg.recommendedActions : [])) {
      const cleaned = String(action || '').trim();
      if (cleaned && !items.includes(cleaned)) items.push(cleaned);
    }
  }
  return items.slice(-6);
}

/**
 * 构建极轻量的旁路提词器请求（只携带主角锚点 + 当前场景 + 最新正文尾部，不带全量世界书）。
 * 目标输入 ~800-1400 tokens，配合快模型关思考可在 1-2s 内返回 3 条具象剧情选项。
 */
export function buildActionSuggesterMessages({
  session = {},
  assistantMessage = {},
  userMessage = null,
  characterCard = {},
  persona = {},
  avoidActions = []
} = {}) {
  const card = characterCard && typeof characterCard === 'object' ? characterCard : {};
  const playerPersona = persona && persona.enabled ? persona : {};
  const protagonistName = compact(
    playerPersona.name || session?.memory?.worldState?.protagonist?.name || card.name || '主角',
    40
  );
  const identity = compact(playerPersona.description || card.role || session?.memory?.worldState?.protagonist?.realm, 120);
  const personality = compact(playerPersona.personality || card.personality, 180);
  const location = compact(resolveLocation(session, assistantMessage), 80);
  const sceneTime = compact(assistantMessage?.turnFrame?.scene?.time, 60);
  const sceneStatus = compact(assistantMessage?.roleplayPanels?.sceneStatus, 180);

  const rawUser = String(userMessage?.content || '').trim();
  const isSetup = /^\s*\[\s*(?:开局|命途)设定\s*[：:]/u.test(rawUser);
  const prevUserLine = isSetup ? compact(cleanJourneyOpening(rawUser).slice(-220), 220) : compact(rawUser, 260);
  const proseTail = String(assistantMessage?.content || '').trim().slice(-1500);

  const recentAvoid = Array.from(new Set([
    ...collectRecentActions(session?.messages, assistantMessage?.id),
    ...(Array.isArray(avoidActions) ? avoidActions : []).map((a) => String(a || '').trim()).filter(Boolean)
  ])).slice(-8);

  const system = [
    '你是互动叙事引擎的旁路行动提词器（只负责给玩家推荐本轮可点击的 3 条下一步行动）。',
    '核心铁律：',
    '1. 严禁万金油套话（禁止出现“收敛心神细细梳理”、“继续按部就班处理事务”、“观察四周动静”、“等待对方回应”这类脱离场景的空话）。',
    '2. 每条选项必须紧扣下方正文尾部刚出现的具体人物、器物、地形、招式或话头（写出具体名词与动作）。',
    '3. 只写玩家角色此刻可采取的起手动作或简短台词（16~48字），不要替 NPC 做反应，不要直接宣布成功结果。',
    '4. 严格输出 3 条风险与战术维度完全不同的选项：',
    '   - 第1条 risk="low"（稳健周旋 / 观察试探 / 借掩体自保，strategy 取 "观察"|"试探"|"回应"|"回避"）',
    '   - 第2条 risk="medium"（话术博弈 / 筹码交换 / 借势破局，strategy 取 "博弈"|"试探"|"合作"）',
    '   - 第3条 risk="high"（果断亮牌 / 冒险奇袭 / 强硬对抗，strategy 取 "对抗"|"博弈"）',
    '5. 只输出一个紧凑 JSON 对象，禁止 Markdown 代码块、禁止分析过程、禁止任何多余文字：',
    '{"hint":"一句话点明眼前抉择焦点（≤36字）","options":[{"text":"...","strategy":"试探","risk":"low"},{"text":"...","strategy":"博弈","risk":"medium"},{"text":"...","strategy":"对抗","risk":"high"}]}'
  ].join('\n');

  const user = [
    `主角：${protagonistName}${identity ? `（${identity}）` : ''}`,
    personality ? `性格倾向：${personality}` : '',
    [sceneTime, location].filter(Boolean).length ? `当前时空：${[sceneTime, location].filter(Boolean).join('｜')}` : '',
    sceneStatus ? `局势摘要：${sceneStatus}` : '',
    prevUserLine ? `上一轮玩家行动：${prevUserLine}` : '',
    recentAvoid.length ? `请勿重复以下选项：${recentAvoid.join('；')}` : '',
    '',
    '【本轮刚发生的正文（请从中抓取具体人物/器物/冲突）】',
    proseTail || '（当前场景刚开启）'
  ].filter(Boolean).join('\n');

  return [
    { role: 'system', content: system },
    { role: 'user', content: user }
  ];
}

function normalizeRisk(value, index) {
  const raw = String(value || '').trim().toLowerCase();
  if (raw === 'high' || raw === '高危' || raw === 'extreme' || raw === 'critical') return 'high';
  if (raw === 'medium' || raw === 'moderate' || raw === '博弈' || raw === 'mid') return 'medium';
  if (raw === 'low' || raw === '稳健' || raw === 'safe') return 'low';
  return ['low', 'medium', 'high'][Math.min(index, 2)];
}

function inferStrategyFromText(text, risk) {
  const value = String(text || '');
  if (/(?:迎击|反击|出手|拔剑|冲撞|抢先|突袭|引爆|强硬|威胁|硬闯|扑向|搏命|砸向)/u.test(value)) return '对抗';
  if (/(?:假意|佯装|赌|诈|筹码|交换|要挟|借势|套话|博弈|条件)/u.test(value)) return '博弈';
  if (/(?:反问|追问|询问|试探|打听|确认|求证)/u.test(value)) return '试探';
  if (/(?:观察|查看|检查|盯住|留意|打量|辨认|感知)/u.test(value)) return '观察';
  if (/(?:后退|撤|藏|隐|避|沉默|绕开|收回|暂不)/u.test(value)) return '回避';
  if (/(?:答应|配合|递出|亮出|合作|联手|示意)/u.test(value)) return '合作';
  if (risk === 'high') return '对抗';
  if (risk === 'medium') return '博弈';
  return '观察';
}

function normalizeOptionText(value) {
  return String(value || '')
    .replace(/^\s*(?:[-*•·]\s*)?(?:选项\s*)?(?:[A-F1-4一二三四][\s.:：、)）-]+)?/iu, '')
    .replace(/^\*\*(.+)\*\*$/u, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseJsonCandidate(raw) {
  const stripped = String(raw || '')
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const candidates = [stripped];
  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  if (start >= 0 && end > start) candidates.push(stripped.slice(start, end + 1));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      // Fall back below.
    }
  }
  return null;
}

/**
 * 解析轻量 LLM 提词输出；不足 2 条有效具象选项时返回 null（保留原兜底不覆盖）。
 */
export function parseActionSuggesterResponse(rawContent, { fallbackTitle = '天机选项' } = {}) {
  const payload = parseJsonCandidate(rawContent);
  let rawOptions = [];
  let hint = '';

  if (payload) {
    hint = compact(payload.hint || payload.focus || '', 60);
    rawOptions = Array.isArray(payload.options)
      ? payload.options
      : Array.isArray(payload.actions)
        ? payload.actions
        : [];
  } else {
    const cleaned = String(rawContent || '').replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '').trim();
    rawOptions = cleaned
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /^(?:[-*•]|\d+[.、:：)]|选项[1-4一二三四][:：])/u.test(line))
      .slice(0, 3);
  }

  const seen = new Set();
  const normalized = [];
  rawOptions.forEach((item, index) => {
    const text = normalizeOptionText(typeof item === 'string' ? item : item?.text || item?.action || item?.label);
    if (text.length < 6 || text.length > 96) return;
    if (PROTOCOL_LEAK_PATTERN.test(text) || CLICHE_PATTERN.test(text)) return;
    if (seen.has(text)) return;
    seen.add(text);

    const risk = normalizeRisk(typeof item === 'object' ? item?.risk : '', index);
    const rawStrategy = typeof item === 'object' ? String(item?.strategy || '').trim() : '';
    const strategy = VALID_STRATEGIES.has(rawStrategy) ? rawStrategy : inferStrategyFromText(text, risk);
    const intent = STRATEGY_INTENTS[strategy] || 'act';
    normalized.push({
      text,
      strategy,
      risk,
      intent,
      stance: INTENT_STANCES[intent] || 'open'
    });
  });

  if (normalized.length < 2) return null;
  const options = normalized.slice(0, 3);
  if (options.length === 3 && new Set(options.map((o) => o.risk)).size === 1) {
    options[0].risk = 'low';
    options[1].risk = 'medium';
    options[2].risk = 'high';
  }

  return {
    actions: options.map((o) => o.text),
    actionOptions: options.map((o) => ({
      text: o.text,
      intent: o.intent,
      strategy: o.strategy,
      stance: o.stance,
      target: '',
      worldValid: true,
      playerControlled: true,
      resolvesNode: true,
      risk: o.risk,
      anchors: [],
      groundingSources: ['llm-suggester'],
      guaranteedOutcome: false
    })),
    presentation: {
      source: 'llm-action-suggester',
      title: String(fallbackTitle || '天机选项').trim(),
      hint
    }
  };
}
