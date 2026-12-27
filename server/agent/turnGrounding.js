import { inspectSceneTime, inspectSignalOrder } from './sceneContinuity.js';
import { confirmedSceneCompanions } from '../simulation/actorPresence.js';
import { currentNarrativeClauses } from '../lib/narrativeEvidence.js';
import { inspectQuestionAttribution } from './questionHistory.js';
import { inspectInventedPlayerReply } from './responseAgency.js';
import { mentionedItemNames } from '../simulation/itemReferences.js';
import { classifyGroundingRequest } from './turnIntent.js';
export { classifyGroundingRequest } from './turnIntent.js';
import { initialItemLedger, groundTurnLedgerEnvelope, applyGroundedLedgerAction } from '../simulation/groundedLedger.js';
import { movementRecipient } from '../simulation/actorReferences.js';
import { inspectContainerLocationHistory, inspectMovementDialogue, renderContainerLocationHistory } from './containerLocationHistory.js';

const rows = value => Array.isArray(value) ? value : [];
const text = value => String(value?.content ?? value ?? '');
const unique = values => [...new Set(values.filter(Boolean))];
const escape = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const place = item => item?.holder || item?.location || '位置未记录';

// Read accepted public effects, never prose summaries or the model's action
// claims. Resource/inventory projections of the same move are not extra events.
export function groundedItemHistory(memory = {}, { limit = 24 } = {}) {
  const events = [], seen = new Set();
  for (const entry of rows(memory?.eventLedger)) {
    if (entry.status === 'rejected') continue;
    const accepted = new Set(rows(entry.actions).filter(a => a.status === 'accepted').map(a => a.id));
    for (const effect of rows(entry.effects)) {
      if (effect.visibility !== 'public' || effect.path !== 'worldState.itemLedger'
        || !['item.move', 'item.transfer'].includes(effect.type)) continue;
      if (rows(entry.actions).length && !accepted.has(effect.actionId)) continue;
      const key = `${entry.sourceMessageId || entry.id}|${effect.actionId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // Older ledgers omitted the first itemLedger before-value. The same
      // accepted action's public inventory snapshot can establish that origin.
      const legacyBefore = rows(entry.effects).find(x => x.actionId === effect.actionId
        && x.path === 'worldState.protagonist' && x.visibility === 'public')?.before;
      const before = Array.isArray(effect.before) ? effect.before
        : legacyBefore ? initialItemLedger({ worldState: { protagonist: legacyBefore } }) : [];
      for (const item of rows(effect.after)) {
        const prior = before.find(x => x.id === item.id)
          || before.find(x => x.id === String(item.id).split(':')[0] && x.name === item.name);
        if (!prior || !item.name) continue;
        if (prior.holder === item.holder && prior.location === item.location
          && prior.container === item.container && prior.owner === item.owner) continue;
        events.push({ item: item.name, itemId: item.id, quantity: item.quantity,
          from: place(prior), to: place(item), fromHolder: prior.holder || '', holder: item.holder || '',
          owner: item.owner || '', container: item.container || '',
          sourceMessageId: entry.sourceMessageId || '', actionId: effect.actionId });
      }
    }
  }
  const receipts = [], received = new Set();
  for (const event of events) {
    if (!event.holder || event.holder === event.fromHolder) continue;
    const receiptKey = JSON.stringify([event.sourceMessageId, event.actionId, event.item, event.holder]);
    if (received.has(receiptKey)) continue;
    received.add(receiptKey);
    let record = receipts.find(x => x.item === event.item && x.actor === event.holder);
    if (!record) receipts.push(record = { item: event.item, actor: event.holder, count: 0 });
    record.count++;
  }
  const handlers = unique(events.map(event => event.item)).map(item => {
    const actors = unique(events.filter(event => event.item === item).flatMap(event => [event.fromHolder, event.holder]));
    return { item, actors, count: actors.length };
  });
  return { events: events.slice(-Math.max(1, limit)), receipts, handlers, omitted: Math.max(0, events.length - limit) };
}


function requestedActionExamples(memory, user) {
  // Project only explicit player-authored moves so "put on counter; ask NPC to
  // store it" can name the receiving NPC. This clone is never persisted.
  const projected = structuredClone(memory || {});
  const context = { userMessage: { id: 'prompt-user', content: user }, assistantMessage: { content: '' } };
  for (const action of rows(groundTurnLedgerEnvelope(projected, null, context)?.actions)) {
    try { applyGroundedLedgerAction(projected, action, context); } catch { /* no invented preconditions */ }
  }
  const items = initialItemLedger(projected), player = memory?.worldState?.protagonist?.name;
  const people = unique(rows(memory?.simulation?.actors).map(x => x.name));
  const examples = [];
  if (/没有明确|未明确|未指明|没有指明/u.test(user) && /不要移动|不移动/u.test(user)) {
    return ['本轮代词未指明对象：只询问指哪位，不执行或假定任何交接。'];
  }
  for (const row of user.split(/[。！？\n；;]/u)) {
    if (!/请|麻烦/u.test(row) || /不要|别把|不交|如果|假如/u.test(row)) continue;
    const request = row.slice(row.search(/请|麻烦/u)).split(/[，,]/u);
    // A preamble before 请 is not the requested action. Keep an immediate
    // continuation such as '从匣子取出，放回柜台', but not another item's status.
    const clause = request[0] + (request[1] && /^(?:再|然后)?(?:放回|放到|放在|交给|递给|收进)/u.test(request[1].trim()) ? '，' + request[1] : '');
    const names = mentionedItemNames({items,content:clause});
    const recipient = movementRecipient({ quote: clause, content: user, actors: [player, ...people], actor: player });
    for (const name of names) {
      const lots = items.filter(x => x.name === name);
      const holders = unique(lots.map(x => x.custodian || x.holder));
      const sender = holders.length === 1 ? holders[0] : '';
      if (sender && sender !== player && recipient.matches.length === 1 && recipient.matches[0] !== sender) {
        examples.push(`${sender}把${name}交给${recipient.matches[0]}。`);
      } else if (/放回|放到|放在/u.test(clause) && /柜台|台面|桌面/u.test(clause) && sender && sender !== player) {
        examples.push(`${sender}把${name}放回柜台。`);
      } else if (/放进|收进/u.test(clause)) {
        const actors = people.filter(x => clause.includes(x));
        const container = clause.match(/(?:放进|收进)(木匣|铁匣|青瓷匣|瓷匣|竹匣|铜匣|玉匣|抽屉|布袋)/u)?.[1];
        if (actors.length === 1 && container && lots.some(x => !x.holder || x.holder === actors[0])) {
          examples.push(`${actors[0]}把${name}放进${container}。`);
        }
      }
    }
  }
  return unique(examples).slice(0, 4);
}

export function renderTurnGrounding(memory = {}, userMessage = '') {
  const user = text(userMessage), intent = classifyGroundingRequest(user);
  const allItems = initialItemLedger(memory);
  const named = allItems.filter(x => user.includes(x.name));
  const names = unique((named.length ? named : allItems).map(x => x.name)).slice(0, 8);
  const history = groundedItemHistory(memory);
  const events = history.events.filter(x => names.includes(x.item));
  const receipts = history.receipts.filter(x => names.includes(x.item));
  const handlers = history.handlers.filter(x => names.includes(x.item));
  const examples = requestedActionExamples(memory, user);
  const containerLocations = renderContainerLocationHistory(memory);
  const travelRequested = /(?:^|[，,。：「」\n])(?:请|麻烦)[^。！？]{0,35}(?:出发|离开|去.{0,12}(?:送药|办事|救人))/u.test(user);
  if (!intent.verify && !events.length && !examples.length && !travelRequested && !containerLocations && !rows(memory?.sceneContinuity?.questions).length) return '';
  const current = allItems.filter(x => names.includes(x.name)).map(({ name, quantity, owner, holder, custodian, location, container }) => ({ name, quantity, owner, holder: holder || '无人持有', custodian, location, container }));
  return ['# 本轮事实与响应顺序',
    rows(memory?.sceneContinuity?.questions).length ? `已接受对话中的提问人记录（不要倒置谁问谁；不确定的提问人未记录）：${JSON.stringify(memory.sceneContinuity.questions)}` : '',
    containerLocations,
    intent.verify ? '本轮有明确核对或询问：在正文开头先逐项回答所问对象、状态或历史，人物不知道的就说明不知道。回答可以符合人物口吻，不必写成报告；不能用反问或下一步选项代替答案。' : '',
    intent.history ? '历史核对先给最短而准确的顺序、次数或有无结论。下面的序号按实际发生先后排列，不同物品也共用同一顺序；不能把后放回的物品说成先放回。只补充记录里有的细节，不编造先前说错的解释、交接姿势或精确持续时间。' : '',
    intent.pausePlot ? '这是确认回合：回答后自然收束。既有危机可保持背景，但不要借新危机、来客或倒计时抢走答复，不新增交接、不跳时、不替玩家采取应对行动。原卡文风与辅助区块格式仍保留。' : '',
    '以下是本轮输入之前已经接受的公开物品变更，属于事实资料而不是人物必须说出的台词。只在涉及这些物品时使用；角色不能因此知道幕后事实。',
    current.length ? `当前物品（同名分批数量相加）：${JSON.stringify(current)}` : '',
    events.length ? `经手与放置顺序：${events.map((x, i) => `${i + 1}. ${x.item}×${x.quantity}：${x.from}→${x.to}${x.container ? `（仍在${x.container}内）` : ''}`).join('；')}` : '',
    receipts.length ? `保留记录中的接收次数：${receipts.map(x => `${x.actor}接到${x.item}${x.count}次`).join('；')}` : '',
    handlers.length ? `保留记录中的不同经手人（包含最初持有人，同一人重复接收只计一人）：${handlers.map(x => `${x.item}共${x.count}人：${x.actors.join('、')}`).join('；')}。人数与接收次数是不同问题；逐项列出人名时，不要另写一个与名单不一致的总人数。` : '',
    '接收次数只计持有人实际改变：换手姿势、包装、被提及、交出去、重复状态栏都不算再次接收。现在空手不等于此前没拿过；不要把拿过说成只看过、把一次说成两次，或把第一次放置说成又回到。没有记录不证明从未发生；更早经历不明确就不补写精确次数。',
    history.omitted ? `这里只列最近的${history.events.length}条变更，另有${history.omitted}条未展开；次数来自保留的公开变更，不能声称覆盖整个角色生平。` : '',
    examples.length ? `本轮明确动作的执行要点（尚未发生，不是完成证据）：${examples.join(' ')}\n确实办妥时，用上述人物、物品和去向写出一条完整的完成句，放在动作第一次发生的位置，再接其他描写；不能只写成代词、包装或递向，也不能用历史中的其他容器替换本轮指定容器；同一动作写一次即可，不在结尾重复做一遍。未执行就如实说明。` : '',
    travelRequested ? '本轮请求人物离场：只有真正离开才写一句含人物姓名、离开原场景及实际路线的叙述；还在途中不能在状态中提前写已抵达。玩家没有声明跟随，就让玩家留在原地，不补写其跨出门槛、随行或同意落锁。' : ''
  ].filter(Boolean).join('\n');
}

// Deliberately narrow checks: a direct answer must mention its subjects, and an
// explicit named denial must not contradict an accepted public receipt. Unknown
// history and uncertain dialogue attribution are left uncertain, not guessed.
export function inspectTurnGrounding(content, memory = {}, userMessage = '') {
  const user = text(userMessage), intent = classifyGroundingRequest(user), issues = [
    ...inspectSceneTime(content, memory, user),
    ...inspectSignalOrder(content, memory, user),
    ...inspectQuestionAttribution(text(content),memory,user),
    ...inspectContainerLocationHistory(text(content),memory,user),
    ...inspectMovementDialogue(text(content),memory,user),
    ...inspectInventedPlayerReply(text(content),memory,user)
  ];
  const narrative = text(content);
  if (intent.pausePlot && !/离开|离去|离场|出门|走出|只剩|独处|独自|一个人|单独留下/u.test(user)) {
    const player = memory?.worldState?.protagonist?.name;
    const companions = confirmedSceneCompanions(memory);
    if (player && companions.length) {
      const alone = new RegExp('(?:屋里|屋中|屋内|铺中|铺内|铺子里|店内|室内|房里|这里|现场|在场)(?:现在|如今|此刻)?(?:只剩|只余|仅剩|只有)(?:下|了)?(?:' + escape(player) + '|你)(?:一人|一个人?)(?=[，,。；\\s*]|$)', 'u');
      const claim = currentNarrativeClauses(narrative).find(line => alone.test(line) && !/原来|先前|之前|方才|那时|早先|以为|仿佛|好像|当时|并非|不是/u.test(line));
      if (claim) issues.push({ kind: 'unexpected-solitude', evidence: '当前仍在场的同伴有' + companions.join('、') + '。只核对已知事实，不能因另一人离开就改写为玩家独处。' });
    }
  }
  if (intent.verify) {
    const items = initialItemLedger(memory);
    const named = unique(items.filter(x => user.includes(x.name)).map(x => x.name));
    const mentioned = mentionedItemNames({ items, content: narrative.slice(0, 900), question: user, memory });
    const missing = named.filter(name => !mentioned.includes(name));
    if (missing.length) issues.push({ kind: 'confirmation-unanswered', evidence: `正文开头未回应核对对象：${missing.join('、')}。先逐项回答当前问题，再自然收束，不以新剧情替代。` });
  }
  for (const { item, actor, count } of groundedItemHistory(memory).receipts) {
    const denial = new RegExp(`${escape(actor)}(?:此前|之前|刚才)?(?:从未|从没|未曾|没有)(?:拿过|接过|碰过|经手过|保管过)(?:这封|那封|这枚|那枚)?${escape(item)}`, 'u');
    if (denial.test(narrative)) issues.push({ kind: 'history-denial-conflict', evidence: `已接受的公开记录至少有${actor}接到${item}${count}次，不能把经手历史否认成从未拿过。只纠正事实，保留人物口吻。` });
  }
  return { active: issues.length>0 || intent.verify || groundedItemHistory(memory).events.length > 0, issues };
}
