import { currentNarrativeClauses } from '../lib/narrativeEvidence.js';
import { buildQuestionHistory } from './questionHistory.js';
import { actorDepartureEvents, hasPersonMovementSubject } from '../simulation/actorMovementEvidence.js';
import { collectWorldBookCharacterNames } from '../character/characterContentMode.js';
import { sameSceneLocation } from '../simulation/actorPresence.js';

const rows = value => Array.isArray(value) ? value : [];
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Dialogue, thoughts, plans and control blocks are not evidence of occurrence.
export function continuityProse(value) {
  return String(value || '').replace(/<(npc_thought|thinking|think|analysis|planning|planing|time|ri_tucao|yue_tucao|options|UpdateVariable)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"/g, '');
}

export function actorPresenceEvents(content, name, knownActors = [name]) {
  const events = [];
  let priorProse = '';
  for (const sentence of continuityProse(content).split(/[。！？\n]/)) {
    const mentionedEarlier = priorProse.includes(name);
    priorProse = (priorProse + sentence).slice(-2400);
    if (/如果|若是|假如|回忆|想起|曾经|昨日|也许|可能|准备|打算|将要|不要|没有离开|尚未离开|并未离开|未曾离开/.test(sentence)) continue;
    // A sole remaining actor establishes absence without guessing who a pronoun refers to.
    const soleActor = knownActors.find(actor => new RegExp(`(?:只剩|只余|仅剩)(?:下|了)?${escape(actor)}(?:一人|一个人)`, 'u').test(sentence));
    if (soleActor && soleActor !== name && mentionedEarlier) {
      events.push({ actor: name, status: 'departed', evidence: sentence.trim().slice(0, 200), basis: 'sole-remaining-actor' });
    }
    for (const occurrence of sentence.matchAll(new RegExp(escape(name), 'gu'))) {
      if (!hasPersonMovementSubject(sentence.slice(occurrence.index).split(/[，,；;]/u)[0],name)) continue;
      let tail = sentence.slice(occurrence.index + name.length);
      // Stop at another named subject; do not attribute their movement to this actor.
      const nextActor = knownActors.map(actor => tail.indexOf(actor)).filter(index => index >= 0);
      if (nextActor.length) tail = tail.slice(0, Math.min(...nextActor));
      tail = tail.slice(0, 100);
      for (const movement of tail.matchAll(/返回|回到|折返|重新出现|走回|已经离开|已离开|离开了|离去了|走远了|退场|不在场|离去|没入|消失在/gu)) {
        if (/还没|尚未|没有|并未|未曾|不曾|想要|正要|即将|身影|背影|目送|看着|看向|望着|看见|望见|听见|朝|对着/.test(tail.slice(0, movement.index))) continue;
        if (/^的(?:方向|身影|地方|背影)/.test(tail.slice(movement.index + movement[0].length))) continue;
        const status = /^(?:返回|回到|折返|重新出现|走回)$/.test(movement[0]) ? 'present' : 'departed';
        if (status==='departed' && !actorDepartureEvents({content:continuityProse(content),quote:sentence,actors:knownActors}).some(event=>event.actor===name)) continue;
        events.push({ actor: name, status, evidence: sentence.trim().slice(0, 200) });
      }
    }
  }
  return events;
}

// 短期报时信号按同一场景、同一轮计数。对白中的旧口信不能把倒计时重新启动。
const soundCount = value => /^[1-9]$/u.test(value) ? Number(value) : '零一二三四五六七八九'.indexOf(value.replace('两', '二'));
const newSequence = /次日|翌日|次晨|第二天|次晚|隔日|天亮以后|下一轮|新一轮|又一轮|重新开始计|另(?:一座|一处|一口|一个)(?:钟|更鼓|梆子|鼓|铃|锣)/u;
const soundFact = /(梆子|更鼓|钟声|钟楼|铜钟|锣声|鼓声|铃声)(?:声)?(?:刚刚|已经|刚才|刚|已|接连|一连|连续|又|才|声)*(?:敲|鸣|响|落)(?:过|了|完|足|满){1,2}([一二两三四五六七八九1-9])(?:下|声|次|响)/gu;

export function recentSignals(messages = []) {
  const signals = new Map();
  let place = '';
  for (const message of messages.filter(m => (m?.role === 'user' || m?.role === 'assistant')
    && !m.excluded && !m.contextExcluded && !m.aborted).slice(-12)) {
    const scene = message.sceneLocation || '';
    if (scene && place && scene !== place) signals.clear();
    if (scene) place = scene;
    if (/[?？]/.test(message.content) && message.role === 'user' && !/[。！!]/.test(message.content)) continue;
    for (const clause of currentNarrativeClauses(message.content)) {
      if (newSequence.test(clause)) signals.clear();
      if (/是否|是不是|有没有|据说|听说|要是|假设|之前说|记得|(?:当|待|等到|等).{0,8}(?:响|敲)|[吗呢]$/.test(clause)) continue;
      for (const hit of clause.matchAll(soundFact)) {
        signals.set(hit[1], { name: hit[1], count: soundCount(hit[2]), sourceMessageId: message.id, evidence: hit[0] });
      }
    }
  }
  return [...signals.values()].slice(-4);
}

// 日月等预设会在时空栏之前附上旁评。只读开头的时空栏，不能拿引语里或第二幕的时间来校正首幕。
function sceneHeader(content) {
  const source = String(content || '').replace(/<(ri_tucao|yue_tucao)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, '');
  const header = source.match(/^\s*<time\b[^>]*>([\s\S]{1,1200}?)<\/time\s*>/iu);
  return header && { fields: header[1], body: source.slice(header[0].length) };
}

function dateStamp(header) {
  const fields = header?.fields || '';
  const date = fields.match(/^\s*历法纪年[：:][ \t]*([\p{Script=Han}]{1,12}历)[ \t]*([零〇一二两三四五六七八九十百千万\d]{1,14})(年|载)/mu);
  const place = fields.match(/^\s*地界方位[：:][ \t]*([^\n]{1,80})$/mu)?.[1].trim();
  if (!date || !place) return null;
  return { era: date[1], year: date[2], label: date[1] + date[2] + date[3], place,
    plane: fields.match(/^\s*当前位面[：:][ \t]*([^\n]{1,40})$/mu)?.[1].trim() || '' };
}

// 只检查同一地点、同一历法、连续两条回复的显式年份。只从有效历史重建，回溯或换分支不会沿用未来纪年。
function previousDate(messages) {
  const last = messages.findLast(m => m?.role === 'assistant' && !m.aborted && !m.contextExcluded && !m.excluded);
  if (!last) return null;
  const header = sceneHeader(last.content);
  return header && !/<time\b/iu.test(header.body) ? dateStamp(header) : null;
}

function inconsistentYear(header, previous, user) {
  if (!previous?.year || !header || /<time\b/iu.test(header.body)) return false;
  const next = dateStamp(header);
  if (!next || previous.era !== next.era || !sameSceneLocation(previous.place, next.place)) return false;
  // 位面栏可能将“世界·具体地点”改写为更宽泛的世界名。同名地点跨不同位面时保持独立。
  if (previous.plane !== next.plane && ![previous, next].some(date =>
    date.plane?.split(/[·/—–-]/u).some(part => part.length >= 3 && date.place.includes(part))
  )) return false;
  // 换算方式不明确时不拦截。支持二/两、〇/零和逐位年份，不将“二〇二六”与“2026”判成两年。
  const digits = year => year.replaceAll('两', '二').replaceAll('〇', '零')
    .replace(/[零一二三四五六七八九]/gu, digit => String('零一二三四五六七八九'.indexOf(digit)));
  const a = digits(previous.year), b = digits(next.year);
  if (a === b || /[十百千万]/u.test(a) !== /[十百千万]/u.test(b)) return false;
  const jump = /年|跨岁|除夕|元旦|正月初一|跳时|穿越|穿梭|转世|回溯|倒流|快进|回忆|改为|更正|纪元|光阴|岁月|时光|数载|载后|次日|翌日|第二天/u;
  return !jump.test(String(user?.content ?? user ?? '')) && !currentNarrativeClauses(header.body.slice(0, 260)).some(line => jump.test(line));
}

// 只比较同一幕的时辰栏与当下的景物。跳时、回忆、台词和自定义历法不做推断。
export function inspectSceneTime(content, memory, user) {
  const calendar = memory?.simulation?.systems?.calendar;
  if (calendar?.periods?.length || calendar?.profile?.periods?.length || calendar?.dayPeriods?.length || calendar?.profile?.dayPeriods?.length) return [];
  const header = sceneHeader(content);
  const previous = memory?.sceneContinuity?.date;
  if (inconsistentYear(header, previous, user)) {
    return [{ kind: 'inconsistent-scene-year', evidence: '上一幕为' + previous.label + '，本轮未跳时，请沿用原纪年，保留本轮时辰。' }];
  }
  const hour = header?.fields.match(/^\s*时辰节令[：:][^。\n]{0,30}?([卯辰巳未申酉])时/mu)?.[1];
  if (!hour) return [];
  const opposite = '卯辰巳'.includes(hour) ? '午后|下午|傍晚|黄昏' : '清晨|拂晓|早晨|上午';
  const light = new RegExp('(?:' + opposite + ')的(?:日头|阳光|日光|光|天光|斜阳|夕阳|太阳|暮色|晨光|晨雾)', 'u');
  const scene = header.body.slice(0, 900).split(/<time\b/iu)[0];
  for (const line of currentNarrativeClauses(scene)) {
    if (/次日|翌日|天色已变|过了|之后|以后|转眼|直到|等到|待到|时辰后|时辰过去|不知不觉|转至|到了|已是/u.test(line)) break;
    if (/仿佛|好似|犹如|恍如|像|不像|不似|不是|并非|明日|明天|当时|那天|往日|今早|先前|再过|届时|若|比/u.test(line)) continue;
    const cue = line.match(light)?.[0];
    if (cue) {
      return [{ kind: 'inconsistent-scene-time', evidence: '同一场景的时辰栏写着' + hour + '时，景物却用了「' + cue + '」。沿用当前时辰，修正光线或景物，不要擅自跳时。' }];
    }
  }
  return [];
}

export function inspectSignalOrder(content, memory, userMessage) {
  const user = String(userMessage?.content ?? userMessage ?? '');
  const active = rows(memory?.sceneContinuity?.signals);
  if (!active.length || newSequence.test(user)) return [];
  const visible = String(content || '').replace(/<(?:npc_thought|time|options|UpdateVariable)\b[^>]*>[\s\S]*?<\/(?:npc_thought|time|options|UpdateVariable)>/gi, '');
  for (const line of visible.split(/[。；！？\n]/u)) {
    if (newSequence.test(line)) break;
    if (/第?[一二三四五六七八九1-9]响(?:之前|之后|过后|以后|前|后)/u.test(line)) continue;
    if (/如果|若是|回忆|昨日|假如|当时|早先|先前|原以为|刚才还|误以为|曾经|别再|不是说/.test(line)) continue;
    for (const signal of active) {
      if (!signal?.name || !(signal.count > 0)) continue;
      const named = line.includes(signal.name);
      if (!named && (active.length !== 1 || !/[一二三四五六七八九1-9]响/.test(line))) continue;
      if (!named && /梆子|更鼓|钟声|钟楼|铜钟|锣声|鼓声|铃声/.test(line)) continue;
      const reversal = line.match(/(?:还没|尚未|还未|没)(?:有)?(?:听到|等到|到|响到|敲到)第?([一二三四五六七八九1-9])(?:响|声|下)/u)
        || line.match(/第?([一二三四五六七八九1-9])响(?:还没|还未|尚未|未到|不远了|[^。！？]{0,14}?(?:还|只)(?:剩|有)(?:下|小|大)?[半一二两三四五六七八九1-9])/u);
      if (reversal && soundCount(reversal[1]) <= signal.count) {
        return [{ kind: 'completed-signal-reversed', evidence: '同一轮报时已发生「' + signal.evidence + '」，不能说尚未到达或倒计时。若引用旧约定，请交代时间已经过去。' }];
      }
    }
  }
  return [];
}

export function buildSceneContinuity({ messages = [], memory = {}, worldBook = [], persona = {} } = {}) {
  const names = [...new Set([
    ...collectWorldBookCharacterNames(worldBook),
    ...rows(memory?.characterRegistry?.records).map(r => r.name),
    ...rows(memory?.simulation?.actors).map(r => r.name),
    ...rows(memory?.worldState?.characters).map(r => r.name),
    ...messages.filter(m => m?.role === 'assistant' && !m.excluded && !m.contextExcluded && !m.aborted)
      .flatMap(m => rows(m.sceneContinuityActors)),
    persona?.enabled ? persona.name : '', memory?.worldState?.protagonist?.name
  ].filter(v => typeof v === 'string' && v.trim()).map(v => v.trim()))].slice(0, 64);
  const actors = new Map(), completed = new Map(), sceneObservations = new Map();
  for (const message of messages) {
    if (message?.role !== 'assistant' || message.excluded || message.contextExcluded || message.aborted) continue;
    const source = { sourceMessageId: message.id || '', origin: 'accepted-prose-observation' };
    for (const name of names) for (const event of actorPresenceEvents(message.content, name, names)) actors.set(name, { ...event, ...source });
    const sentences = continuityProse(message.content).split(/[。！？\n]/).map(s => s.trim()).filter(Boolean);
    for (const [index, sentence] of sentences.entries()) {
      if (sentence.length > 240 || /如果|若是|假如|回忆|想起|曾经|也许|可能|准备|打算|将要|想要|正要|即将|并未|尚未|还没|没有|不要|未完成|如何|怎么|安排|计划|以为/.test(sentence)) continue;
      if (/(?:只剩|只余|仅剩)(?:下|了)?[^。！？]{1,16}(?:一人|一个人)|(?:身影|人影|背影|脚步声)[^。！？]{0,32}(?:隐进|隐入|消失|吞没|没入|远去|远下去)/.test(sentence)) {
        // Preserve indirect wording without inventing the identity of 他/她.
        const evidence = sentences.slice(Math.max(0, index - 2), index + 1).join('。').slice(-420);
        sceneObservations.delete(evidence); sceneObservations.set(evidence, { evidence, ...source });
      }
      if (!/(?:已经|已把|已将|已被|已)[^。！？]{0,70}(?:补好|填平|盖严|完成|修好|归还|交还|收好|覆好|压实|培好|填好|埋好|埋得严实)|(?:覆好|补好|修好|填平|盖严|压实|归还|交还|完成)(?:的|了|完毕)|覆土完毕|(?:压到|填到|覆到)最后[^。！？]{0,100}(?:才松开手|才收回手|才停下)/.test(sentence)) continue;
      const evidence = sentence.trim();
      completed.delete(evidence); completed.set(evidence, { evidence, ...source });
    }
  }
  return { spec: 'lra.scene-continuity/v1', date: previousDate(messages), signals: recentSignals(messages), questions:buildQuestionHistory(messages,names,memory?.worldState?.protagonist?.name || persona?.name || ''), actors: [...actors.values()].slice(-24), completedActions: [...completed.values()].slice(-12), sceneObservations: [...sceneObservations.values()].slice(-4) };
}

export function renderSceneContinuity(state) {
  const departed = state.actors.filter(a => a.status === 'departed');
  if (!departed.length && !state.completedActions.length && !state.sceneObservations?.length && !state.signals?.length && !state.date) return '';
  return ['# 已接受正文的连续性记录',
    '以下是历史正文中的观察记录，不是额外世界设定。原句描述当时发生的事，不保证状态永远不变。沿着其后果继续，不能无交代让已离场人物回到近处或重演已完成动作。若后来明确返回、重新损坏或主动重做，应按新事件推进；人物最新转场记录优先于更早的独处原句。',
    ...(state.date ? ['上一幕纪年为' + state.date.label + '。没有明确跳时、跨年或更正时，沿用该年份。'] : []),
    ...rows(state.signals).map(s => `本轮报时已发生「${s.evidence}」。旧口信只供回顾，不能再次等待已响过的信号，除非明确开始下一轮。`),
    ...state.completedActions.map(a => `已完成动作（来源 ${a.sourceMessageId}）：${a.evidence}`),
    ...(state.sceneObservations || []).map(a => `历史场景落点原句（来源 ${a.sourceMessageId}；代词须结合原文，不擅自指定人物）：${a.evidence}`),
    ...state.actors.map(a => `${a.status === 'departed' ? '离场人物' : '人物已明确返回'} ${a.actor}（最新转场来源 ${a.sourceMessageId}）：${a.evidence}`)
  ].join('\n');
}

export function renderExplicitTurnBoundary(userMessage) {
  const user = String(userMessage?.content ?? userMessage ?? '');
  const rules = [];
  if (/(?:暂不|不再|不要|不)(?:采取|进行|作出)新?行动/.test(user)) {
    rules.push('玩家明确不采取新行动。本轮只写被动观察和可感知的变化，保持已经确立的姿态与持物；不补写伸手、修补、拿取或移动，不制造新的损坏来驱动返工。没有新事件时可以短写，不以凑篇幅代替玩家行动。');
  }
  if (/保持当前的?地点/.test(user)) {
    rules.push('玩家明确要求保持当前地点。本轮回应结束后就停在当前场景，不自动执行对方此前交代的任务，不起身出发或走到另一个地点。对方已经离场时，不能为了接话让其重新出现在近处。');
  }
  return rules.length ? '# 玩家本轮明确边界\n' + rules.join('\n') : '';
}
