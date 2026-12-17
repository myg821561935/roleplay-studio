const AI_CLICHE_PATTERNS = [
  '眼神微凛',
  '目光微凝',
  '嘴角勾起',
  '空气仿佛凝固',
  '深吸一口气',
  '眼中闪过一丝',
  '不禁暗自',
  '喉结微动',
  '指尖微颤'
];

const HIGH_TENSION_PATTERN = /剑|刀|杀|血|攻|危|逼近|质问|破绽|压迫|对抗|冷笑|警告|陷阱|追兵|背叛|死|伤|怒|敌|惊/u;
const INTRIGUE_TENSION_PATTERN = /试探|秘密|线索|暗中|查|疑|传音|打探|交易|条件|秘密|筹码|隐瞒|约定|旧案/u;
const CALM_PATTERN = /茶|休息|睡|笑谈|闲|庭院|晨光|煮|日常|散步|归来|平静|暖/u;

const TENSION_PHASE_BANDS = [
  { min: 80, id: 'climax', label: '白热交锋', directive: '正面对峙或剧烈转折已达顶点：果断兑现交锋代价与局面改写，避免反复堆砌前置条件或无谓试探。' },
  { min: 60, id: 'rising', label: '锋芒逼近', directive: '张力正在爬升：放大双方利益碰撞、环境压迫与微动作反馈，推向明确的临界选择。' },
  { min: 38, id: 'intrigue', label: '暗流试探', directive: '试探与隐瞒并行：善用双关对白与神态克制传递潜台词，保留信息差而不是直接挑明一切。' },
  { min: 20, id: 'aftermath', label: '余波沉降', directive: '余波未平：稳住刚落地的事实变化与人物心境微调，交代行动后留下的真实痕迹。' },
  { min: 0, id: 'calm', label: '静水潜流', directive: '日常或探索节奏：用具体五感细节与人物习惯动作立住生活质感，自然埋下一两条可追问的线头。' }
];

function nonExcludedAssistantMessages(messages = []) {
  return (Array.isArray(messages) ? messages : []).filter((msg) => (
    msg && msg.role === 'assistant' && !msg.excluded && !msg.contextExcluded
  ));
}

export function estimateDramaticTension({
  messages = [],
  userMessage = '',
  memory = {},
  pacingBeat = 'auto'
} = {}) {
  const recentAssistants = nonExcludedAssistantMessages(messages).slice(-3);
  const sampleText = [
    String(userMessage?.content ?? userMessage ?? ''),
    ...recentAssistants.map((msg) => String(msg.content || '').slice(-320))
  ].join('\n');

  let score = 34;
  const highHits = (sampleText.match(new RegExp(HIGH_TENSION_PATTERN.source, 'gu')) || []).length;
  const intrigueHits = (sampleText.match(new RegExp(INTRIGUE_TENSION_PATTERN.source, 'gu')) || []).length;
  const calmHits = (sampleText.match(new RegExp(CALM_PATTERN.source, 'gu')) || []).length;

  score += Math.min(42, highHits * 6);
  score += Math.min(18, intrigueHits * 4);
  score -= Math.min(18, calmHits * 4);

  const openCommitments = Array.isArray(memory?.episodicMemory?.commitments)
    ? memory.episodicMemory.commitments.filter((c) => c && c.status === 'active').length
    : 0;
  score += Math.min(12, openCommitments * 4);

  const beat = String(pacingBeat || 'auto').trim().toLowerCase();
  if (beat === 'climax') score = Math.max(score, 84);
  else if (beat === 'tension') score = Math.max(score, 66);
  else if (beat === 'buildup') score = Math.max(42, Math.min(score, 62));
  else if (beat === 'aftermath') score = Math.min(Math.max(score, 22), 45);

  const boundedScore = Math.max(10, Math.min(98, Math.round(score)));
  const band = TENSION_PHASE_BANDS.find((item) => boundedScore >= item.min) || TENSION_PHASE_BANDS.at(-1);
  return {
    score: boundedScore,
    phaseId: band.id,
    phaseLabel: band.label,
    directive: band.directive
  };
}

export function detectProseEchoAndCliches({ messages = [], userMessage = '' } = {}) {
  const history = Array.isArray(messages) ? messages : [];
  const assistants = nonExcludedAssistantMessages(history).slice(-4);
  const joinedAssistants = assistants.map((m) => String(m.content || '')).join('\n');

  const detectedCliches = [];
  for (const phrase of AI_CLICHE_PATTERNS) {
    const count = joinedAssistants.split(phrase).length - 1;
    if (count >= 2) detectedCliches.push(phrase);
  }

  const openerCounts = new Map();
  const echoedOpeners = [];
  for (const msg of assistants.slice(-3)) {
    const cleanHead = String(msg.content || '')
      .replace(/^[\s#>*`"“「『【]+/u, '')
      .replace(/\s+/g, '')
      .slice(0, 6);
    if (cleanHead.length >= 6) {
      const next = (openerCounts.get(cleanHead) || 0) + 1;
      openerCounts.set(cleanHead, next);
      if (next === 2) echoedOpeners.push(cleanHead);
    }
  }

  const stripLeadingActor = (s) => String(s || '')
    .replace(/[\s，。！？、“”「」]/g, '')
    .replace(/^(?:你|我|主角)/u, '');

  let userEchoDetected = false;
  for (let i = 1; i < history.length; i += 1) {
    const msg = history[i];
    const prev = history[i - 1];
    if (!msg || msg.role !== 'assistant' || msg.excluded || !prev || prev.role !== 'user') continue;
    const prevClean = stripLeadingActor(prev.content);
    const firstSentence = stripLeadingActor(String(msg.content || '').split(/[。！？\n]/u)[0]);
    if (prevClean.length >= 9 && firstSentence.includes(prevClean.slice(0, 9))) {
      userEchoDetected = true;
      break;
    }
  }
  const latestUser = stripLeadingActor(userMessage?.content ?? userMessage ?? '');
  if (!userEchoDetected && latestUser.length >= 9 && assistants.at(-1)) {
    const tailSentence = stripLeadingActor(String(assistants.at(-1).content || '').split(/[。！？\n]/u)[0]);
    if (tailSentence.includes(latestUser.slice(0, 9))) userEchoDetected = true;
  }

  const formulaicEndingDetected = assistants
    .slice(-2)
    .some((msg) => /(?:你打算怎么做|你要如何选择|接下来你会如何|你将作何抉择)[？?]?/u.test(String(msg.content || '').slice(-120)));

  const rules = [];
  if (detectedCliches.length) {
    rules.push(`禁用近期高频套话（${detectedCliches.slice(0, 3).join('、')}），改用更具体、有身体或环境摩擦的动词与细节。`);
  }
  if (echoedOpeners.length) {
    rules.push(`严禁以相同句式起笔（避免重复「${echoedOpeners[0]}…」），本轮直接从动作结果、视线焦点或人物打断切入。`);
  }
  if (userEchoDetected) {
    rules.push('禁止开篇复述或改写玩家刚刚说出的动作，直接写出对方听完或看见该动作后的即时后果。');
  }
  if (formulaicEndingDetected) {
    rules.push('正文结尾停在真实未决的事件或人物反应本身，不要附加「你打算怎么做？」之类的元问题。');
  }

  return {
    detectedCliches: detectedCliches.slice(0, 5),
    echoedOpeners,
    userEchoDetected,
    formulaicEndingDetected,
    rules
  };
}

export function buildSubtextAndMindFrame({
  memory = {},
  sceneContinuity = null,
  targetSpeaker = '',
  characterCard = null
} = {}) {
  const candidates = [];
  const pushActor = (name) => {
    const clean = String(name || '').trim();
    if (!clean || clean === '旁白' || clean === '你' || clean === '玩家' || candidates.includes(clean)) return;
    candidates.push(clean);
  };

  pushActor(targetSpeaker);
  (Array.isArray(sceneContinuity?.presentActors) ? sceneContinuity.presentActors : []).forEach(pushActor);
  (Array.isArray(sceneContinuity?.actors) ? sceneContinuity.actors : []).forEach((item) => pushActor(item?.actor || item));
  pushActor(characterCard?.name);

  const presentActors = candidates.slice(0, 3);
  const edges = [
    ...(Array.isArray(memory?.knowledgeGraph?.edges) ? memory.knowledgeGraph.edges : []),
    ...(Array.isArray(memory?.worldState?.relationships) ? memory.worldState.relationships : [])
  ];

  const cues = [];
  for (const actor of presentActors.slice(0, 2)) {
    const matchedEdge = edges.find((edge) => (
      edge && (String(edge.source || edge.from || '') === actor || String(edge.target || edge.to || '') === actor)
      && (edge.relation || edge.attitude || edge.stance || edge.note)
    ));
    if (matchedEdge) {
      const stance = String(matchedEdge.relation || matchedEdge.attitude || matchedEdge.stance || '').trim();
      cues.push(`${actor}（当前关系姿态：${stance.slice(0, 20)}）：只依据其亲见与立场合乎情理地有所保留，避免全知剧透。`);
    } else {
      cues.push(`${actor}：开口与举止需保持自身信息边界，先考量此刻利害与顾忌，再决定言辞深浅。`);
    }
  }

  return { presentActors, cues };
}

export function buildCognitiveTurnPlan({
  messages = [],
  userMessage = '',
  memory = {},
  sceneContinuity = null,
  targetSpeaker = '',
  characterCard = null,
  pacingBeat = 'auto',
  faithful = false,
  journey = false,
  enhancements = {},
  worldBookActivation = null,
  memoryContext = null
} = {}) {
  const tension = estimateDramaticTension({ messages, userMessage, memory, pacingBeat });
  const antiEcho = detectProseEchoAndCliches({ messages, userMessage });
  const subtext = buildSubtextAndMindFrame({ memory, sceneContinuity, targetSpeaker, characterCard });
  const triggeredLoreCount = Array.isArray(worldBookActivation?.activated)
    ? worldBookActivation.activated.length
    : Number(worldBookActivation?.count || 0);
  const dietSavedTokens = Number(worldBookActivation?.dietReport?.savedTokens || 0);
  const recalledMemoryCount = (Array.isArray(memoryContext?.episodicHits) ? memoryContext.episodicHits.length : 0)
    + (Array.isArray(memoryContext?.vectorHits) ? memoryContext.vectorHits.length : 0);

  const trace = {
    phaseId: tension.phaseId,
    phaseLabel: tension.phaseLabel,
    tensionScore: tension.score,
    presentActors: subtext.presentActors,
    subtextCount: subtext.cues.length,
    antiEchoRulesCount: antiEcho.rules.length,
    detectedCliches: antiEcho.detectedCliches,
    triggeredLoreCount,
    dietSavedTokens,
    recalledMemoryCount,
    executionMode: faithful ? 'faithful' : 'enhanced'
  };

  if (journey === true) {
    return { trace, directiveText: '' };
  }

  if (faithful) {
    if (antiEcho.rules.length < 2) {
      return { trace, directiveText: '' };
    }
    const directiveText = [
      '# 行文去重护栏',
      ...antiEcho.rules.slice(0, 2)
    ].join('\n');
    return { trace, directiveText };
  }

  const lines = ['# 灵枢认知导演（潜台词与行文护栏）'];
  if (!pacingBeat || pacingBeat === 'auto') {
    lines.push(`- 局势张力（${tension.phaseLabel} · ${tension.score}/100）：${tension.directive}`);
  }
  if (subtext.cues.length && (enhancements?.plotGuidance !== false)) {
    lines.push(...subtext.cues.slice(0, 2).map((cue) => `- 角色心智与潜台词｜${cue}`));
  }
  if (antiEcho.rules.length) {
    lines.push(...antiEcho.rules.slice(0, 3).map((rule) => `- 去套话护栏｜${rule}`));
  }

  const directiveText = lines.length > 1 ? lines.join('\n') : '';
  return { trace, directiveText };
}
