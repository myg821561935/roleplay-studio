import { normalizeAuthoringLedger } from '../authoring/authoringLedger.js';

const STOPWORDS = new Set([
  '主角', '玩家', '自己', '对方', '我们', '他们', '她们', '这里', '那里', '当前',
  '之后', '以前', '继续', '剧情', '场景', '回合', '推进', '开始', '结束', '已经',
  '还是', '但是', '如果', '因为', '所以', '必须', '不要', '没有', '一个', '一些',
  '什么', '怎么', '如何', '时候', '事情', '问题', '可能', '应该', '发现', '确认',
  '保持', '避免', '注意', '需要', '进行', '出现', '暂时', '后续', '本场', '本轮'
]);

const HOOK_SENTENCE_PATTERN = /(?:约定|承诺|伏笔|真相|秘密|未解|迟早|终有一日|三日后|明日|下次|暗中|线索|契约|誓言|隐患|待揭|悬念|托付|信物|欠下|埋下|交代)/u;

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function normalizeMatchKey(value) {
  return String(value || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

function extractMeaningfulTerms(text = '') {
  const source = normalizeText(text);
  if (!source) return [];
  const terms = new Set();

  // Latin/numeric tokens
  for (const match of source.matchAll(/[A-Za-z0-9]{2,24}/g)) {
    const token = match[0].toLowerCase();
    if (!STOPWORDS.has(token)) terms.add(token);
  }

  // Split CJK runs into compact semantic phrases (2..4 char sliding n-grams on short chunks or whole chunks)
  const segments = source.split(/[\s,，。；;：:、!！?？()（）【】[\]「」『』《》“”"'·—–-]+/u);
  for (const raw of segments) {
    const seg = raw.trim();
    if (!seg || seg.length < 2) continue;
    if (/^[\u4e00-\u9fff]+$/u.test(seg)) {
      if (seg.length <= 4) {
        if (!STOPWORDS.has(seg)) terms.add(seg);
      } else {
        terms.add(seg.slice(0, 6));
        for (let i = 0; i <= seg.length - 2; i += 2) {
          const chunk = seg.slice(i, i + 2);
          if (!STOPWORDS.has(chunk)) terms.add(chunk);
        }
        for (let i = 0; i <= seg.length - 3; i += 3) {
          const chunk = seg.slice(i, i + 3);
          if (!STOPWORDS.has(chunk)) terms.add(chunk);
        }
      }
    }
  }
  return [...terms].slice(0, 24);
}

function collectPresentActorNames({ memory = {}, presentActors = [] } = {}) {
  const names = new Set();
  for (const name of Array.isArray(presentActors) ? presentActors : []) {
    const clean = normalizeText(name);
    if (clean.length >= 2) names.add(clean);
  }
  const continuity = memory?.sceneContinuity || {};
  const list = [
    ...(Array.isArray(continuity.presentActors) ? continuity.presentActors : []),
    ...(Array.isArray(continuity.actors)
      ? continuity.actors
          .filter((item) => item && item.status !== 'departed' && item.status !== 'absent')
          .map((item) => item.actor || item.name)
      : [])
  ];
  for (const item of list) {
    const clean = normalizeText(typeof item === 'string' ? item : item?.name || item?.actor);
    if (clean.length >= 2) names.add(clean);
  }
  return [...names];
}

function collectGraphEntityNames(memory = {}) {
  const graph = memory?.knowledgeGraph || {};
  const nodes = Array.isArray(graph.nodes)
    ? graph.nodes
    : Array.isArray(graph.entities)
      ? graph.entities
      : [];
  return [...new Set(nodes
    .map((node) => normalizeText(typeof node === 'string' ? node : node?.name || node?.label || node?.id))
    .filter((name) => name.length >= 2 && name.length <= 24))].slice(0, 60);
}

export function detectTriggeredPromises({
  authoring = {},
  memory = {},
  userMessage = '',
  recentMessages = [],
  presentActors = []
} = {}) {
  const ledger = normalizeAuthoringLedger(authoring);
  const activePromises = ledger.promises.filter((item) => item.status === 'open' || item.status === 'advanced');
  if (!activePromises.length) return { triggeredPromises: [], activeCount: 0 };

  const userText = normalizeText(userMessage);
  const recentText = (Array.isArray(recentMessages) ? recentMessages : [])
    .slice(-2)
    .map((msg) => normalizeText(msg?.content || ''))
    .filter(Boolean)
    .join('\n');
  const combinedText = `${userText}\n${recentText}`;
  const combinedLower = combinedText.toLowerCase();
  const userLower = userText.toLowerCase();
  const recentLower = recentText.toLowerCase();

  const actors = collectPresentActorNames({ memory, presentActors });
  const graphEntities = collectGraphEntityNames(memory);
  const location = normalizeText(
    memory?.worldState?.location?.current
    || (typeof memory?.worldState?.location === 'string' ? memory.worldState.location : '')
    || ledger.scene?.location
    || ''
  );

  const scored = [];
  for (const promise of activePromises) {
    const promiseText = `${promise.title}\n${promise.target}\n${promise.note}`;
    const promiseLower = promiseText.toLowerCase();
    let score = 0;
    const matchReasons = [];

    for (const actor of actors) {
      if (promiseText.includes(actor) && (combinedText.includes(actor) || actors.length <= 8)) {
        score += 45;
        matchReasons.push(`在场人物关联：${actor}`);
        break;
      }
    }

    if (location && location.length >= 2 && promiseText.includes(location)) {
      score += 35;
      matchReasons.push(`当前地点触达：${location}`);
    }

    for (const entity of graphEntities) {
      if (promiseText.includes(entity) && combinedText.includes(entity)) {
        score += 20;
        if (matchReasons.length < 3) matchReasons.push(`图谱实体共现：${entity}`);
        break;
      }
    }

    const terms = extractMeaningfulTerms(promiseText);
    const matchedTerms = [];
    for (const term of terms) {
      if (userLower.includes(term)) {
        score += 25;
        matchedTerms.push(term);
      } else if (recentLower.includes(term)) {
        score += 15;
        matchedTerms.push(term);
      }
      if (matchedTerms.length >= 2) break;
    }
    if (matchedTerms.length) {
      matchReasons.push(`剧情触及：${matchedTerms.join('、')}`);
    }

    if (score >= 25) {
      if (promise.importance === 'core') score += 15;
      else if (promise.importance === 'major') score += 8;
      if (promise.status === 'advanced') score += 5;

      scored.push({
        id: promise.id,
        title: promise.title,
        importance: promise.importance,
        status: promise.status,
        target: promise.target,
        note: promise.note,
        score,
        matchReasons: matchReasons.slice(0, 3)
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return {
    triggeredPromises: scored.slice(0, 3),
    activeCount: activePromises.length
  };
}

function cleanCandidateTitle(raw = '') {
  return String(raw || '')
    .replace(/^[#>*\-\s\d.、]+/u, '')
    .replace(/[“”"'`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 56);
}

export function extractCandidatePromisesFromSession(session = {}) {
  const ledger = normalizeAuthoringLedger(session?.authoring || {});
  const seenKeys = new Set(ledger.promises.map((p) => normalizeMatchKey(p.title)).filter(Boolean));
  const candidates = [];

  const pushCandidate = (titleRaw, sourceLabel, { importance = 'major', note = '' } = {}) => {
    const title = cleanCandidateTitle(titleRaw);
    if (title.length < 6) return;
    const key = normalizeMatchKey(title);
    if (!key || seenKeys.has(key)) return;
    seenKeys.add(key);
    candidates.push({
      candidateId: `cand-${candidates.length + 1}-${key.slice(0, 12)}`,
      title,
      sourceLabel,
      importance,
      note: normalizeText(note).slice(0, 240)
    });
  };

  // 1. 世界状态未解线索与任务
  const worldState = session?.memory?.worldState || {};
  const listBuckets = [
    ['openThreads', '世界线程'],
    ['threads', '未结线索'],
    ['quests', '待办委托'],
    ['clues', '关键线索'],
    ['unresolvedQuestions', '未解之谜']
  ];
  for (const [field, label] of listBuckets) {
    const list = Array.isArray(worldState[field]) ? worldState[field] : [];
    for (const item of list) {
      if (candidates.length >= 5) break;
      const text = typeof item === 'string' ? item : (item?.title || item?.summary || item?.content || '');
      pushCandidate(text, label, { importance: 'major', note: `自动发现自${label}` });
    }
  }

  // 2. 情景记忆里的未解钩子或伏笔句
  const episodes = Array.isArray(session?.memory?.episodicMemory?.episodes)
    ? session.memory.episodicMemory.episodes.slice(-12)
    : [];
  for (const ep of episodes) {
    if (candidates.length >= 5) break;
    if (ep?.status && ep.status !== 'confirmed') continue;
    const hooks = [
      ...(Array.isArray(ep.openThreads) ? ep.openThreads : []),
      ...(Array.isArray(ep.unresolvedHooks) ? ep.unresolvedHooks : [])
    ];
    for (const hook of hooks) {
      pushCandidate(hook, '记忆钩子', { importance: 'major', note: ep.title || '情景记忆未决钩子' });
      if (candidates.length >= 5) break;
    }
    if (candidates.length < 5 && ep?.summary && HOOK_SENTENCE_PATTERN.test(ep.summary)) {
      const parts = String(ep.summary).split(/[。！？!?；;\n]+/u);
      for (const part of parts) {
        if (HOOK_SENTENCE_PATTERN.test(part) && part.trim().length >= 8) {
          pushCandidate(part, '记忆摘要', { importance: 'minor', note: ep.title || '提炼自近期记忆摘要' });
          break;
        }
      }
    }
  }

  // 3. 最近旁白中的承诺 / 伏笔句
  const messages = (Array.isArray(session?.messages) ? session.messages : [])
    .filter((m) => m && m.role === 'assistant' && !m.excluded)
    .slice(-8)
    .reverse();
  for (const msg of messages) {
    if (candidates.length >= 5) break;
    const content = String(msg.content || '').replace(/<[^>]+>/g, ' ');
    const sentences = content.split(/[。！？!?；;\n]+/u);
    for (const raw of sentences) {
      const sent = raw.trim();
      if (sent.length < 10 || sent.length > 56) continue;
      if (!HOOK_SENTENCE_PATTERN.test(sent)) continue;
      pushCandidate(sent, '近期正文', { importance: 'minor', note: '从近期旁白中识别到的潜在约定或伏笔' });
      if (candidates.length >= 5) break;
    }
  }

  return candidates.slice(0, 5);
}

export function applyPromiseQuickAction(authoring = {}, { action, promiseId = '', candidate = null } = {}) {
  const ledger = normalizeAuthoringLedger(authoring);
  let affectedId = '';

  if (action === 'adopt') {
    const title = normalizeText(candidate?.title).slice(0, 200);
    if (!title) {
      throw new Error('EMPTY_PROMISE_TITLE');
    }
    const existing = ledger.promises.find((p) => normalizeMatchKey(p.title) === normalizeMatchKey(title));
    if (existing) {
      affectedId = existing.id;
    } else {
      affectedId = `promise-${Date.now()}-${ledger.promises.length + 1}`;
      ledger.promises.push({
        id: affectedId,
        title,
        status: 'open',
        importance: ['minor', 'major', 'core'].includes(candidate?.importance) ? candidate.importance : 'major',
        target: normalizeText(candidate?.target).slice(0, 200),
        note: normalizeText(candidate?.note || candidate?.sourceLabel).slice(0, 1000),
        introducedAt: new Date().toISOString(),
        lastAdvancedAt: ''
      });
    }
  } else if (action === 'advance' || action === 'fulfill') {
    const target = ledger.promises.find((p) => p.id === String(promiseId || ''));
    if (!target) {
      throw new Error('PROMISE_NOT_FOUND');
    }
    target.status = action === 'advance' ? 'advanced' : 'fulfilled';
    target.lastAdvancedAt = new Date().toISOString();
    affectedId = target.id;
  } else {
    throw new Error('INVALID_PROMISE_ACTION');
  }

  const nextLedger = normalizeAuthoringLedger({
    ...ledger,
    updatedAt: new Date().toISOString()
  });
  return { ledger: nextLedger, affectedId };
}

export function buildSessionDirectorRadarSnapshot(session = {}, activeConfig = {}, { query = '' } = {}) {
  const ledger = normalizeAuthoringLedger(session?.authoring || {});
  const activePromises = ledger.promises.filter((item) => item.status === 'open' || item.status === 'advanced');
  const recentMessages = (Array.isArray(session?.messages) ? session.messages : [])
    .filter((m) => m && !m.excluded)
    .slice(-3);
  const presentActorNames = collectPresentActorNames({ memory: session?.memory || {} });
  const presentSet = new Set(presentActorNames.map((name) => name.toLowerCase()));

  const { triggeredPromises } = detectTriggeredPromises({
    authoring: ledger,
    memory: session?.memory || {},
    userMessage: query,
    recentMessages,
    presentActors: presentActorNames
  });

  const candidatePromises = extractCandidatePromisesFromSession(session);
  const groupMembersRaw = Array.isArray(activeConfig?.groupMembers)
    ? activeConfig.groupMembers
    : Array.isArray(session?.config?.groupMembers)
      ? session.config.groupMembers
      : [];
  const members = groupMembersRaw
    .filter((member) => member && member.enabled !== false && normalizeText(member.name))
    .map((member) => {
      const name = normalizeText(member.name);
      return {
        id: String(member.id || ''),
        name,
        role: normalizeText(member.role || ''),
        talkativeness: Number.isFinite(Number(member.talkativeness)) ? Number(member.talkativeness) : 0.6,
        present: presentSet.has(name.toLowerCase())
      };
    });

  const lastAssistant = [...(Array.isArray(session?.messages) ? session.messages : [])]
    .reverse()
    .find((m) => m && m.role === 'assistant' && !m.excluded);

  return {
    activePromises,
    triggeredPromises,
    candidatePromises,
    ensembleStatus: {
      mainCharacter: normalizeText(activeConfig?.characterCard?.name || session?.config?.characterCard?.name || ''),
      strategy: activeConfig?.settings?.groupSpeakerStrategy || session?.settings?.groupSpeakerStrategy || 'talkativeness',
      members,
      lastSpeaker: normalizeText(lastAssistant?.speaker || '')
    }
  };
}
