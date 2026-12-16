import { cleanJourneyOpening } from '../../public/modules/journeyText.js';

const opening = /^\[ 开局设定[：:]/;
const optionHeading = /^[*> \t-]*(?:\[?天机选项[：:]|选项[一1]\**[：:])/m;
export function isJourney(history, user) {
  return opening.test(user) || history?.some(m => m.role === 'user' && !m.excluded && !m.contextExcluded && opening.test(m.content));
}

// For the interactive journey only. Explicit faithful playback keeps the imported preset intact.
export function conflictsWithJourney(module) {
  if (/^(阳：收到！|<System>\s*<Core_Identity>|<Admin>\s*# <user>\s*- 忘掉)/.test(module.content || '')) return true;
  return /第三人称叙事|上帝视角|内部传音|日月神识传音|人格.*日月|思维.*(?:三界|区间结束)|思考预填充|身份首应|身份预填充|行动选项栏|代写.*抢话|内心话/.test(module.title || module.name || '');
}
const optionLine = /^\s*[-*>\s]*选项\s*([1234一二三四])\**\s*[：:]\s*(.+)$/gm;

export function storyOnly(value) {
  return String(value || '').split(optionHeading)[0]
    .replace(/<(time|ri_tucao|yue_tucao|npc_thought)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/?options>/gi, '').trim();
}

export function resolveJourneyChoice(user, previous, actions = []) {
  const number = String(user).trim().match(/^选项\s*([123一二三])$/)?.[1];
  if (!number) return '';
  const index = n => '一二三四'.indexOf(n) + 1 || Number(n);
  const action = actions?.[index(number)-1];
  if (typeof action === 'string' && action.trim()) return action.slice(0,400);
  const options = String(previous || '');
  const found = [...options.matchAll(optionLine)].filter(m => index(m[1]) === index(number));
  return found.length === 1 ? found[0][2].replaceAll('**','').slice(0,400) : '';
}

export function actorFacts(entries) {
  const facts = [];
  for (const entry of entries || []) {
    const name = String(entry.title || '').match(/^(?:详细人物|人物详情)[：:]\s*([^，；\n]{2,12})$/)?.[1];
    if (!name || entry.enabled === false) continue;
    const profile = String(entry.content || '');
    const description = profile.match(/(?:外观|外貌|性别)[：:]([^\n]+)/)?.[1] || '';
    const male = /少年|男子|男生|^男$/.test(description);
    const female = /少女|女子|女生|^女$/.test(description);
    if (male !== female) facts.push({name, sex:male ? '男' : '女'});
  }
  return facts;
}

export function prepareJourney(messages, history, user, entries) {
  if (!isJourney(history, user)) return null;
  const lastReply = history.findLast(m => m.role === 'assistant' && !m.contextExcluded && !m.excluded);
  const previous = lastReply?.content || '';
  const scene = lastReply?.turnFrame?.scene;
  const choice = resolveJourneyChoice(user, previous, lastReply?.recommendedActions);
  const actors = actorFacts(entries);
  for (const m of messages) {
    if (m.role === 'user') m.content = cleanJourneyOpening(m.content);
    if (m.role === 'system' && m.content.startsWith('# 本轮演绎校准')) {
      m.content = m.content.replace(/正文旁白采用第三人称[^。\n]*。?/g,'正文使用第二人称“你”。');
    }
  }
  const last = messages.findLast(m => m._promptKind === 'current-user') || messages.findLast(m=>m.role==='user');
  if (last && choice) last.content += '\n本轮选择的原文：' + choice;
  if (last) last.content += '\n请直接从【故事时间｜所在地点】开始，接着写场景正文，最后给出四个天机选项。仅写本次选择的后果，不复述前文，不代写玩家对白，不输出作者发言。';
  const rules = [
    '# 本轮开局与续写约束',
    '遵循世界书人物档案。未指定玩家身份时称“你”，不得将书名、规则、其他角色的身份赋给玩家。没有依据不得新增主仆关系。',
    '本轮输出优先使用第二人称有限视角，覆盖预设中冲突的第三人称、创作者讨论和标签格式。只写故事正文和天机选项。禁止输出创作分析、系统标签或重复开场。',
    '首行用【时间｜地点】标明当前故事时间和地点，沿用上轮时空。不要套用现实工作日。不要代玩家发言或决定下一步。',
    '正文后写 > [天机选项：当前情境] 和四行 - 选项1：具体行动，编号递增，第四项自定义。',
    actors.length ? '已激活人物档案：'+actors.map(a=>a.name+'（'+a.sex+'）').join('、') : '',
    scene ? '前一幕时空：' + [scene.time, scene.location].filter(Boolean).join('｜') : '',
    previous ? '直接从上次停下处续写，第一段写出本次选择产生的新反应，禁止重述此前环境与对白。' : ''
  ].filter(Boolean).join('\n');
  messages.splice(Math.max(0,messages.lastIndexOf(last)),0,{role:'system',content:rules,_promptKind:'journey-contract'});
  return { actors, previous:storyOnly(previous), choice, scene };
}

export function inspectJourney(raw, guard) {
  const content = String(raw || '').replace(/^(?:\*\*)?[日月阴阳](?:\*\*)?[：:]\s*(?:收到|主人|好啦|日兄|月妹)[^\n]*\n*/gm,'')
    .replace(/<(ri_tucao|yue_tucao|npc_thought)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi,'')
    .replace(/<time\b[^>]*>([\s\S]*?)<\/time>/gi, (_, block) => {
      const when = block.match(/^时辰节令[：:]([^\n]{1,80})$/m)?.[1];
      const where = block.match(/^地界方位[：:]([^\n]{1,80})$/m)?.[1];
      return when && where ? '【'+when+'｜'+where+'】' : '';
    })
    .replace(/<\/?options>/gi,'').trim();
  const prose = storyOnly(content);
  const issues = [];
  // Detect long shared spans even if punctuation or paragraph boundaries differ.
  if (guard.previous && repeatsPassage(prose, guard.previous)) {
    issues.push('整段重复，请只写新发生的事');
  }
  for (const {name,sex} of guard.actors) {
    const escaped = name.replace(/[.*+?^$()|[\]\\]/g,'\\$&');
    const other = sex === '男' ? '少女|女子|女生' : '少年|男子|男生';
    if (new RegExp('(?:'+other+')(?:正是|名叫|就是)?'+escaped+'|'+escaped+'(?:是|是个|是一名|是个穿红衣的)(?:'+other+')').test(prose)) {
      issues.push(name+'的档案性别为'+sex+'，修正人物身份');
    }
  }
  if (!prose) issues.push('缺少故事正文');
  return {content,issues};
}

function repeatsPassage(prose, previous) {
  const novel = prose.replace(/\s/g, '');
  const original = previous.replace(/\s/g, '');
  const chunks = new Set();
  for (let i = 0; i + 60 <= original.length; i += 10) chunks.add(original.slice(i, i+60));
  for (let i = 0; i + 60 <= novel.length; i++) {
    if (chunks.has(novel.slice(i, i+60))) return true;
  }
  return false;
}

export function reconcileJourneyMenu(reply) {
  if (!reply.recommendedActions?.length) return;
  const start = reply.content.search(optionHeading);
  if (start < 0) return;
  const tail = reply.content.slice(start);
  if ([...tail.matchAll(optionLine)].length >= 2 && reply.content.slice(0,start).trim()) {
    reply.content = reply.content.slice(0,start).trim();
  }
}
