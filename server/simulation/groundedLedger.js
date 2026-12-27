import { actorScenePresence, indoorFixturePosition, sameSceneLocation } from './actorPresence.js';
import { itemMovementClauses, playerItemClauses, inheritsPlayerItemSubject, resolvedSurface, takenIntoActorHand } from './itemMovementEvidence.js';
import { activeCustodyCommitments, custodySurfaceReleaseAuthorized, custodyTransferAuthorized } from './commitmentAvailability.js';
import { resolveActingPerson, movementRecipient } from './actorReferences.js';
import { mentionedItemNames, resolveItemReferences, referenceQuantity, isItemReceipt, woodenContainerIn, containersEquivalent } from './itemReferences.js';
import { createHash } from 'node:crypto';
import { actorDepartureEvents, actorRoomEvents, hasPersonMovementSubject } from './actorMovementEvidence.js';
import { continuityProse } from '../agent/sceneContinuity.js';
import { counterpartyResponse, counterpartyCabinetOffers, counterpartyStorageOffers, counterpartyDisputeOffers, counterpartyDisclosureOffers, counterpartyEnumeratedOffers, counterpartySelfStoreOffers, counterpartySelfPlacementOffers, counterpartyInspectionOffers, counterpartyRetrievalOffers, offerDeadline } from './commitmentDialogue.js';

const clean = value => String(value || '').trim();
const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 16);
const list = value => Array.isArray(value) ? value : [];
const speculative = /如果|假如|要是|也许|可能|准备|打算|将要|想要|尚未|还没|并未|没有|未曾|不要|不曾|否认|谎称|声称|假装|回忆|昨日|昨天|曾经/;
const unexecutedMotion = (value,index) => {
  const prefix=value.slice(0,index).split(/[，,；;]/u).at(-1).split(/而是/u).at(-1);
  return /(?:不是|并非|没有|尚未|并未|还没|未曾|不曾|不要|打算|准备|想要|想|试图|未能|不能|即将|可能|没|未|不(?!动声色|紧不慢|慌不忙))[^，,；;。！？]{0,32}$/u.test(prefix);
};
// A fixed cabinet or drawer contains the item but does not physically hold it as a hand
// or a worn bag does. Require an actual put-in/landing, not its vicinity.
const fixedStoragePlacement = (quote,location) => {
  const fixed=/抽屉|暗屉|药屉|木屉|空屉|(?:柜|架)(?:子)?(?:中格|上格|下格|内格|底格|里|中|内|的?格子|的?格)|(?:柜台|柜|架|货架|药架)[^，,；;。！？]{0,12}(?:第[一二两三四五六七八九十\d]+|上|下|内|中)(?:个)?格/u.test(location);
  if(!fixed || /(?:上方|上空|旁边|附近|口|外|边沿)/u.test(location)
    || !/放进|放入|收进|置入|落进|落了进去|放回|推进|推入/u.test(quote))return false;
  // Entering a compartment and releasing it are distinct when the text
  // explicitly says the actor keeps holding the object.
  const after=quote.slice(Math.max(0,quote.search(/放进|放入|收进|置入|落进|落了进去|放回|推进|推入/u)));
  const held=[...after.matchAll(/(?:仍|还|一直|始终)(?:然|旧)?(?:用手|双手|手)?(?:托着|拿着|握着|抓着|扶着|提着)|手(?:仍|还|一直)(?:托着|拿着|握着|抓着|扶着)|(?:没有|并未|尚未|不曾|未曾|没)(?:松手|松开|放手)/gu)].at(-1);
  const released=[...after.matchAll(/(?:才|再|随后|然后)?(?:松开|松手|放手|收回手|抽回手)/gu)].filter(m=>!/(?:没有|并未|尚未|不曾|未曾|没)$/u.test(after.slice(Math.max(0,m.index-4),m.index))).at(-1);
  return !held || !!released && released.index>held.index;
};
const fail = (code, detail = '') => { throw Object.assign(new Error(code), { code, detail }); };
const playerName = memory => clean(memory?.worldState?.protagonist?.name) || '主角';
function actorName(memory, value) {
  if (value === 'player' || value === playerName(memory)) return playerName(memory);
  if (!value) return '';
  const actor = list(memory.simulation?.actors).find(x => x.id === value || x.name === value);
  if (!actor) fail('LEDGER_ACTOR_UNKNOWN', value);
  return actor.name;
}
function number(value) {
  if (/^\d+$/.test(value)) return Number(value);
  const digits = '零一二三四五六七八九';
  if (value === '两') return 2;
  if (value.includes('十')) { const [a,b] = value.split('十'); return (a ? digits.indexOf(a) : 1) * 10 + (b ? digits.indexOf(b) : 0); }
  return digits.indexOf(value);
}
export function initialItemLedger(memory = {}) {
  if (Array.isArray(memory?.worldState?.itemLedger)) return structuredClone(memory.worldState.itemLedger);
  const owner = playerName(memory), items = [];
  for (const value of list(memory?.worldState?.protagonist?.inventory)) {
    // Preserve opaque legacy records instead of guessing their quantities.
    if (typeof value !== 'string') continue;
    let name = value.trim(), quantity = 1, unit = '';
    const prefix = name.match(/^([一二两三四五六七八九十\d]+)(枚|个|张|封|瓶|颗|把|件|块|份)(.+)$/u);
    const suffix = name.match(/^(.+?)[×x*]\s*(\d+)(枚|个|张|封|瓶|颗|把|件|块|份)?$/u);
    if (prefix) { quantity = number(prefix[1]); unit = prefix[2]; name = prefix[3]; }
    else if (suffix) { name = suffix[1]; quantity = Number(suffix[2]); unit = suffix[3] || ''; }
    if (!name || !Number.isSafeInteger(quantity) || quantity < 1) continue;
    const id = `item-${hash(name)}`;
    const existing = items.find(x => x.id === id);
    if (existing) { existing.quantity += quantity; continue; }
    items.push({ id, name, quantity, unit, owner, holder: owner, location: '随身', source: 'legacy-inventory', evidence: value });
  }
  return items;
}
function observedActor(memory, content, quote) {
  return resolveActingPerson({content,quote,actors:[playerName(memory),...list(memory.simulation?.actors).map(x=>x.name)]});
}
function itemMention(memory, quote, item, source, context = {}) {
  const name=item.name;
  const references=resolveItemReferences({items:initialItemLedger(memory),quote,content:clean((source==='user'?context.userMessage:context.assistantMessage)?.content),actors:list(memory.simulation?.actors).map(x=>x.name),player:playerName(memory),actor:source==='user'?playerName(memory):observedActor(memory,clean(context.assistantMessage?.content),quote),source,messageId:context.assistantMessage?.id});
  if(references.matches.includes(item.id))return true;
  if(references.ambiguous || references.matches.length || references.basis==='relation')return false;
  if (source !== 'assistant') return false;
  const actor = observedActor(memory, clean(context.assistantMessage?.content), quote);
  const held = initialItemLedger(memory).filter(x=>x.holder===actor);
  if (actor && actor!==playerName(memory) && /纸包|油纸包/u.test(quote) && clean(context.userMessage?.content).includes(name)
    && held.length===1 && held[0].name===name && /纸|包/u.test(clean(held[0].evidence?.quote))) return true;
  const containers=['木匣','铁匣','纸包','油纸包'];
  if (actor && actor!==playerName(memory) && held.length===1 && held[0].name===name && containers.some(c=>quote.includes(c) && (clean(held[0].container)===c || clean(held[0].location).includes(c) || (c.endsWith('匣') && held[0].location==='匣')))) return true;
  const kind = ['丹','信','剑','灯','玉牌'].find(x=>name.endsWith(x));
  if (!kind) return false;
  const unique = new Set(initialItemLedger(memory).filter(x=>x.name.endsWith(kind)).map(x=>x.name)).size === 1;
  // Kind aliases were already checked by the resolver. A raw substring fallback
  // would turn unrelated words such as 信用账本 into the tracked letter.
  // A physical sentence can refer to the immediately preceding named object.
  // Keep this inside one prose paragraph and require exactly one held item.
  const content=clean(context.assistantMessage?.content), at=content.indexOf(quote);
  const prefix=continuityProse(content.slice(content.lastIndexOf('\n\n',at)+2,at)).slice(-120);
  return unique && actor && actor!==playerName(memory) && held.length===1 && held[0].name===name
    && /^(?:不是.{0,24}而是|(?:然后|随后)?她把(?:它|(?:那|这)?(?:油)?纸包))/u.test(quote) && prefix.includes(kind)
    && !initialItemLedger(memory).some(x=>x.name!==name && prefix.includes(x.name));
}
function evidence(action, context, { physical = false, itemName = '', items = [], actors = [] } = {}) {
  const source = action.evidence?.source;
  let quote = clean(action.evidence?.quote);
  const message = source === 'user' ? context?.userMessage : source === 'assistant' ? context?.assistantMessage : null;
  const content = clean(message?.content);
  if (!quote || quote.length < 4 || !content.includes(quote)) fail('LEDGER_EVIDENCE_MISSING');
  if (physical && source === 'user' && itemName && quote.includes(itemName)) {
    const candidates = playerItemClauses(content, items, actors).filter(row => row.includes(itemName) && (row.includes(quote) || quote.includes(row)));
    if (candidates.length !== 1) fail('LEDGER_EVENT_NOT_EXECUTED');
    quote = candidates[0];
  }
  const position = content.indexOf(quote);
  const start = Math.max(content.lastIndexOf('。', position), content.lastIndexOf('\n', position), content.lastIndexOf('！', position)) + 1;
  const end = content.slice(position + quote.length).search(/[。！？\n]/u);
  const sentence = content.slice(start, end < 0 ? content.length : position + quote.length + end);
  const motions=[...quote.matchAll(/放在|放到|放回|放进|塞进|收进|收下|收起|收回|取回|拿回|取出|拿起|递给|交给|交到|递到|滑到|移到|搬到|搬至|挪到|挪至|挪了|推进|推入|推到|推至|推了|端到|端至|接过|接住|接下|交还|归还|赠给|送给|赠与|转交|落了进去|落到|落入|落在|送到|托进|放入|置于|落进|送回|收入|置入|搁在|搁上|放下|留在|停在|完成|履行|办妥/gu)];
  const itemAt=itemName?quote.indexOf(itemName):-1;
  const clauseStart=itemAt<0?0:Math.max(quote.lastIndexOf('，',itemAt),quote.lastIndexOf(',',itemAt),quote.lastIndexOf('；',itemAt))+1;
  const afterItem=itemAt<0?-1:quote.slice(itemAt).search(/[，,；;]/u);
  const clauseEnd=afterItem<0?quote.length:itemAt+afterItem;
  const executedMotions=motions.filter(m=>!unexecutedMotion(quote,m.index));
  const motion=(itemAt>=0?executedMotions.find(m=>m.index>=clauseStart&&m.index<clauseEnd):null)||executedMotions[0];
  if(physical && motions.length && !motion)fail('LEDGER_EVENT_NOT_EXECUTED');
  const scopeEnd=motion?sentence.indexOf(quote)+motion.index+motion[0].length:sentence.length;
  // A later denial of a different act (handed over, but not put in a sleeve)
  // must not negate the completed transfer. Conditions before this act remain.
  const eventSentence=(source==='user' && physical ? quote.slice(0,motion ? motion.index+motion[0].length : quote.length) : sentence.slice(0,scopeEnd)).replace(/没有用手[^，。]*[，,]/u, '');
  const narratedRequest=source==='assistant' && /(?:请|麻烦)\s*$/u.test(sentence.slice(0,sentence.indexOf(quote)));
  const notExecuted = narratedRequest || /如果|假如|要是|也许|可能|准备|打算|将要|想要|未曾|不曾|回忆|昨日|昨天|曾经|谎称|声称|假装/u.test(eventSentence)
    || (source==='user' && /不是|并非/u.test(eventSentence))
    || /(?:不是|并非)(?:要|将|想|准备|打算)/u.test(eventSentence)
    || /(?:尚未|还没|并未|没有|没|不要|别|暂时不|暂不)(?:[^，。；—]{0,32})(?:放|收|取|拿|交|接|赠|送|滑|移|搬|挪|推|端|停|松手|松开|落(?!锁)|完成|履行|封存|办妥)/u.test(eventSentence)
    || /不(?:再|曾|直接)?(?:放|收|取|拿|交|接|赠|送|滑|移|搬|挪|推|端|停|完成|履行)/u.test(eventSentence)
    || /(?:没有|并未|尚未|未曾).{0,4}(?:发生|完成|执行|办妥)/u.test(source==='user' && physical ? quote.slice(motion ? motion.index+motion[0].length : quote.length) : sentence.slice(scopeEnd));
  if (physical && (!continuityProse(content).includes(quote) || notExecuted)) fail('LEDGER_EVENT_NOT_EXECUTED');
  return { source, quote, sentence, messageId: message.id || '', userMessageId: context?.userMessage?.id || '' };
}
// 同一句中可能出现不在物品账的道具。整句提到某物不代表动作作用在它上面。
// 先核对该次放置的受事，再允许附近的短称和容器指代补足省略。
function otherPlacementObject(quote, item, items, destination) {
  if (!destination || destination === '随身') return false;
  const mentions = part => mentionedItemNames({ items, content: part }).includes(item.name);
  const moves = quote.matchAll(/放在|放到|放回|放进|放入|置于|搁在|搁上|推到|挪到|移到|留在/gu);
  for (const move of moves) {
    const after = quote.slice(move.index + move[0].length).split(/[，,；;。！？]/u)[0];
    if (!after.includes(destination)) continue;
    const prefix = quote.slice(0, move.index);
    const parts = prefix.split(/[，,；;。！？]/u);
    if (mentions(parts.at(-1))) continue;
    // 取出另一物后连续放下。仅查看本分句和紧邻前句，不跨越明确的受事或容器。
    const local = parts.slice(-2).join('，');
    const last = [...local.matchAll(/拿出|取出|拈出|拿起|取来|抓起|举起|抽出|捧起|端起|把|将/gu)].at(-1);
    const object = last && local.slice(last.index + last[0].length).split('，')[0].replace(/^了/u, '');
    if (object && !mentions(object) && !/它|其中|纸包|包裹|托盘|匣|盒|袋|铺着|垫着|装着|盛着/u.test(object)
      && /^(?:[这那一两三四五六七八九十数几]+[面把张件只盏枚根支柄个本块封颗瓶碗片串].+|.{0,10}(?:镜|杯|笔|碗|盘|布|茶盏|茶壶|药杵|纸张))/u.test(object)) return true;
    // “把铜镜搁在桌沿，不动玉牌”不能让否定分句变成移动证据。
    if (!mentions(prefix) && /(?:不动|不碰|不挪|没动|没碰|未动|没有碰|没有动|不去碰|不曾碰)/u.test(quote.slice(move.index))) return true;
  }
  return false;
}

// Completion consumes the same accepted, current-turn receipts as item custody.
// A model's "finished" claim is not a second, independent source of truth.
function custodyExecutionReceipts(memory, record, context) {
  const user=clean(context.userMessage?.content), message=context.assistantMessage;
  if (!message?.id || !context.userMessage?.id || !user.includes(record.title)
    || !/现在可以|实际收存|请.{0,24}收好/u.test(user)
    || /(?:不要|尚未|不能|不可以).{0,12}(?:收存|收好|执行)/u.test(user)) return [];
  const items=initialItemLedger(memory);
  const namedInTerms=items.filter(item=>clean(record.terms).includes(item.name));
  const names=[...new Set((namedInTerms.length?namedInTerms:items.filter(item=>user.includes(item.name))).map(item=>item.name))];
  if (!names.length) return [];
  const requestedContainer=user.match(/(?:放进|放入|收进|收存到|寄存到)(?:那只|这只|一只)?(青瓷匣|瓷匣|竹匣|铜匣|玉匣|木匣|铁匣|抽屉|暗屉|药屉)/u)?.[1];
  const receipts=items.filter(item=>names.includes(item.name) && item.owner===(record.actor||playerName(memory))
    && (item.custodian||item.holder)===record.counterparty
    && (item.holder===record.counterparty || item.container || /抽屉|暗屉|药屉|药柜|木匣|铁匣|瓷匣/u.test(item.location||''))
    && (!requestedContainer || `${item.container||''} ${item.location||''}`.includes(requestedContainer) || containersEquivalent(requestedContainer,item.container))
    && item.evidence?.source==='assistant' && item.evidence.messageId===message.id
    && item.evidence.userMessageId===context.userMessage.id);
  for (const name of names) {
    const quantityText=clean(record.terms).includes(name)?clean(record.terms):user;
    const explicit=quantityText.match(new RegExp(`([一二两三四五六七八九十\\d]+)(?:枚|个|张|封|瓶|颗|把|件|块|份)${escape(name)}`,'u'));
    const required=explicit?number(explicit[1]):1;
    if (receipts.filter(item=>item.name===name).reduce((sum,item)=>sum+item.quantity,0)<required) return [];
  }
  return receipts;
}
function syncViews(state, player) {
  const items = state.itemLedger;
  if (Array.isArray(items)) {
    const opaque = list(state.protagonist?.inventory).filter(x => typeof x !== 'string');
    const carried = new Map();
    for (const item of items.filter(x => x.holder === player)) {
      const key = item.name; const row = carried.get(key) || { ...item, quantity: 0 };
      row.quantity += item.quantity; carried.set(key, row);
    }
    state.protagonist = { ...state.protagonist, inventory: [...opaque, ...[...carried.values()].map(x => x.quantity === 1 && !x.unit ? x.name : `${x.name}×${x.quantity}${x.unit}`)] };
    state.resourceLedger = [...list(state.resourceLedger).filter(x => x?.source !== 'grounded-item-ledger'), ...items.map(x => ({ ...x, source: 'grounded-item-ledger', title: x.name, details: `数量 ${x.quantity}${x.unit}；所有者 ${x.owner}；持有人 ${x.holder || '无（放置中）'}${x.custodian?`；保管责任 ${x.custodian}`:''}；位置 ${x.location}${x.container ? `；仍在${x.container}内` : ''}` }))];
  }
  if (Array.isArray(state.commitments)) {
    const labels = { proposed: '待协商', committed: '已承诺', executed: '已执行', rejected: '已拒绝' };
    state.obligations = [...list(state.obligations).filter(x => x?.source !== 'grounded-commitment-ledger'), ...state.commitments.map(x => ({ ...x, source: 'grounded-commitment-ledger', title: x.title, details: `${labels[x.status]}：${x.terms}`, responsible: x.actor }))];
  }
}
function mentionsNamedOffer(record, value, {forRejection=false}={}) {
  const ref=record.offerReference, text=clean(value);
  if(ref?.kind==='retrieval-condition') {
    const named=String(record.terms||'').match(/丹名|药名|名字|姓名|身份|凭证|口令|字据/u)?.[0];
    if(!named || !text.includes(named) || !/(?:取|拿|领)[^。！？]{0,20}(?:报|说|告知|出示|提供|登记)/u.test(text))return false;
    return forRejection || !/(?:不|不要|不愿|拒绝|不会|无需|不用|不允许)[^，,；;。！？]{0,20}(?:报|说|告知|出示|提供|登记)/u.test(text);
  }
  if(ref?.kind==='inspection-condition') {
    if(!/(?:验看|查验|检查|验丹|验一下)/u.test(text))return false;
    const kinds=['丹','信','剑','玉牌','灯'], named=kinds.filter(k=>text.includes(k));
    if(named.length && kinds.some(k=>String(record.terms||'').includes(k)) && !named.some(k=>String(record.terms||'').includes(k)))return false;
    return forRejection || !/(?:不|不要|不愿|拒绝|不会|无需|不用|不允许)[^，,；;。！？]{0,20}(?:看|验|检查)/u.test(text);
  }
  if(ref?.kind==='self-placement') {
    const match=ref.mode==='hang'?/(?:自行悬挂|自己[^。！？]{0,20}(?:挂|系))/u:/(?:自行存放|自己[^。！？]{0,20}(?:放|存|摆|搁))/u;
    if(!match.test(text))return false;
    if(!forRejection && /(?:不|不要|拒绝|不愿|不会|无需|不用)[^，,；;。！？]{0,12}(?:自行|自己)[^，,；;。！？]{0,12}(?:挂|系|放|存|摆|搁)?/u.test(text))return false;
    if(!forRejection && /(?:你|由你)[^，,；;。！？]{0,12}(?:负责|保管|代管|赔偿|担保|必须[^，,；;。！？]{0,6}(?:挂|系|放|存|摆))/u.test(text))return false;
    if(!forRejection && /(?:你|由你)(?:来|替我|负责|必须|需要)[^，,；;。！？]{0,8}(?:挂|系|放|存|摆|搁)/u.test(text))return false;
    if(!forRejection && /打死结/u.test(record.terms||'') && /(?:不|不要|拒绝|不愿)[^，,；;。！？]{0,6}(?:系|打)(?:死)?结|不要死结/u.test(text))return false;
    if(!forRejection && /钥匙在你手里/u.test(record.terms||'') && /(?:不|不要|拒绝|不愿)[^，,；;。！？]{0,6}(?:拿|收|持有)钥匙/u.test(text))return false;
    if(ref.place && /[\u4e00-\u9fff]{1,3}(?:环|钩|架|柜|格|袋|箱|匣)/u.test(text) && !text.includes(ref.place))return false;
    return true;
  }
  if(ref?.kind==='self-storage') {
    if(!/(?:自行|自己)(?:存取|存放|寄存)|自己[^，,；;。！？]{0,8}放[^。！？]{0,30}自己[^，,；;。！？]{0,8}(?:取|拿)/u.test(text))return false;
    if(!forRejection && /(?:不要|不愿|不想|拒绝|不同意|不接受)[^，,；;。！？]{0,12}(?:自行|自己)/u.test(text))return false;
    if(!forRejection && /(?:不|不要|拒绝|不愿|不会|无需|不用)[^，,；;。！？]{0,8}自己[^，,；;。！？]{0,8}(?:放|存|取|拿|合盖)/u.test(text))return false;
    if(!forRejection && /你[^，,；;。！？]{0,10}(?:必须|需要|亲手)[^，,；;。！？]{0,10}(?:收|接|放|经手)/u.test(text))return false;
    const mentioned=text.match(/(?:子|丑|寅|卯|辰|巳|午|未|申|酉|戌|亥)时|午前|午后|明日|明天/u)?.[0];
    return !mentioned || !ref.time || (ref.time.includes(mentioned) && !new RegExp(`${escape(mentioned)}(?:以|之)?(?:后|外)`,'u').test(text));
  }
  if(ref?.kind==='enumerated') {
    const n=Number(ref.ordinal);if(!Number.isInteger(n)||n<1||n>4)return false;
    const choice=new RegExp(`第(?:${'一二三四'[n-1]}|${n})(?:条|种|个方案)`,'u');
    const hit=choice.exec(text);if(!hit)return false;
    const before=text.slice(Math.max(0,hit.index-10),hit.index);
    if(!forRejection && /(?:不是|不要|排除|拒绝|不同意|不接受)[^，,；;。！？]{0,5}$/u.test(before))return false;
    const sources=`${record.terms||''} ${(ref.details||[]).join(' ')}`;
    if(!forRejection && /(?:入我的账|记一行|记账|入账|登记)/u.test(sources) && /不(?:记账|入账|登记)|无需(?:记账|入账|登记)/u.test(text))return false;
    if(!forRejection && /钥匙/u.test(sources) && /(?:不要|不拿|不接受|拒绝)[^，,；;。！？]{0,5}钥匙/u.test(text))return false;
    return true;
  }
  if(ref?.kind==='disclosure') {
    const aliases={maker:/(?:炼制人|炼制者|制作者|谁炼|谁做)/u,purpose:/(?:用途|给谁用|炼给谁|用来做什么|用来干什么)/u,reason:/(?:原因|缘由|为什么)/u};
    return /说明|告知|披露|说清|告诉/u.test(text) && Array.isArray(ref.facts) && ref.facts.length>0
      && ref.facts.every(f=>aliases[f]?.test(text))
      && (forRejection || !/(?:不|无需|不用|拒绝|不愿|不会)[^，,；;。！？]{0,30}(?:说明|告知|披露|说清|告诉|炼制|用途|原因|缘由|谁炼|给谁用)/u.test(text));
  }
  if(ref?.kind==='dispute')return !!ref.marker && text.includes(ref.marker) && (!ref.time || text.includes(ref.time)) && /争议|纠纷|岔子|认定/u.test(text);
  return !!ref?.time && text.includes(ref.time) && (!ref.marker || text.includes(ref.marker)) && (ref.kind==='cabinet'
    ? /借柜|借用[^，,；;。！？]{0,5}柜|柜格/u.test(text)
    : ref.kind==='storage' && /保管|寄存|短存|代管/u.test(text));
}
function validatePlayerConfirmation(memory, record, proof) {
  const player=playerName(memory);
  const attributedNpc=list(memory.simulation?.actors).filter(x=>x.name!==player).some(x=>new RegExp(`^[*\\s]*${escape(x.name)}.{0,12}(?:说|问|声称|告诉)`,'u').test(proof.sentence));
  if(proof.source!=='user' || attributedNpc || /转述|复述|声称|谎称|假装|照读|念出|听说|你刚才说|你说过|是否|会不会|吗|么[？?]/u.test(proof.sentence))fail('LEDGER_PLAYER_CONFIRMATION_REQUIRED');
  if(/如果|假如|要是|也许|可能|准备|打算|想要|(?:不|没有|没|尚未|并未|未曾|不曾|不要).{0,8}(?:同意|答应|接受|承诺)/u.test(proof.sentence))fail('LEDGER_PLAYER_CONFIRMATION_REQUIRED');
  // A verbatim NPC counteroffer may be long. Its distinct, explicit title and
  // deadline let the player identify that particular offer without reciting
  // the whole dialogue. Never use this shortcut for an ordinary proposal.
  const ref=record.offerReference;
  const time=escape(ref?.time||'');
  const deniesTime=time && new RegExp(`(?:不是|并非|不(?:是)?|非|不要|拒绝|不接受)[^，,；;。！？]{0,6}${time}|${time}(?:以外|之外|以后|之后)`,'u').test(proof.quote);
  const namedOffer=mentionsNamedOffer(record,proof.quote) && !deniesTime;
  if(!proof.quote.includes(record.terms) && !/上述原条件|原条件不变|按你刚才的原条件/u.test(proof.quote) && !namedOffer)fail('LEDGER_TERMS_CONFIRMATION_REQUIRED');
  if(!proof.quote.includes(record.title) && !namedOffer)fail('LEDGER_AMBIGUOUS_CONFIRMATION');
  if(!/(?:我|本人).{0,8}(?:同意|答应|接受|承诺)|明确(?:同意|答应|接受)|点头同意/u.test(proof.quote))fail('LEDGER_PLAYER_CONFIRMATION_REQUIRED');
}
function currentCounterpartyResponse(memory,record,context) {
  const user=clean(context?.userMessage?.content);
  // A fresh counteroffer in this same reply was not a choice available when
  // the player spoke; it must not change how that player's named proposal is
  // bound while the response evidence is being committed.
  const pending=list(memory.worldState?.commitments).filter(x=>x.status==='proposed' && x.counterparty===record.counterparty
    && (x.id===record.id || !context?.assistantMessage?.id || x.history?.[0]?.messageId!==context.assistantMessage.id));
  const proposals=[...user.matchAll(/条件是/gu)].length;
  const pointsToOffer=(user.includes(record.title) && /条件是|我(?:同意|答应|接受)|请[^。！？\n]{0,24}(?:回应|答复|回答)/u.test(user))
    || /(?:请|让)[^。！？\n]{0,24}(?:考虑|回应|答复)[^。！？\n]{0,12}(?:原方案|原条件)/u.test(user);
  const allowShort=pointsToOffer && pending.length<=1 && proposals<=1;
  return counterpartyResponse({content:clean(context?.assistantMessage?.content),counterparty:record.counterparty,player:playerName(memory),actors:list(memory.simulation?.actors).map(x=>x.name),terms:record.terms,allowShort});
}

export function applyGroundedLedgerAction(memory, action, context) {
  // Validate and project on a clone: a rejected item action cannot partly seed,
  // split, decrement or rewrite inventory.
  const state = structuredClone(memory.worldState || {}), player = playerName(memory);
  if (action.type === 'commitment.update') {
    const proof = evidence(action, context);
    const records = list(state.commitments), old = records.find(x => x.id === action.commitmentId);
    let confirmedResponse=null;
    if (old?.status === action.status && action.status!=='proposed') fail('LEDGER_DUPLICATE_TRANSITION');
    if (action.status === 'proposed') {
      if(old) {
        if(old.status!=='proposed' || (action.terms && action.terms!==old.terms) || (action.title && action.title!==old.title))fail('LEDGER_TERMS_IMMUTABLE');
        if(proof.source==='user') { validatePlayerConfirmation(memory,old,proof);old.playerConfirmation=proof; }
        else {
          const response=currentCounterpartyResponse(memory,old,context);
          if(!response || response.quote!==proof.quote)fail('LEDGER_COUNTERPARTY_EVIDENCE_REQUIRED');
          old.counterpartyResponse={...response,messageId:proof.messageId};
        }
      } else {
        if (!action.title || !action.terms) fail('LEDGER_TERMS_REQUIRED');
        const offeredBy=actorName(memory,action.counterparty);
        const options={content:clean(context?.assistantMessage?.content),counterparty:offeredBy,player,actors:list(memory.simulation?.actors).map(x=>x.name)};
        const offer=proof.source==='assistant' && [...counterpartyEnumeratedOffers(options),...counterpartySelfStoreOffers(options),...counterpartySelfPlacementOffers(options),...counterpartyInspectionOffers(options),...counterpartyRetrievalOffers(options),...counterpartyCabinetOffers(options),...counterpartyStorageOffers(options),...counterpartyDisputeOffers(options),...counterpartyDisclosureOffers(options)]
          .find(x=>x.title===action.title && x.quote===proof.quote && x.terms===action.terms);
        if ((!proof.quote.includes(action.title) && !offer) || !proof.quote.includes(action.terms)) fail('LEDGER_TERMS_NOT_GROUNDED');
        if(offer?.kind==='storage' && !offer.extra && records.some(x=>x.status==='proposed' && x.counterparty===offeredBy && offerDeadline(x.terms)===offerDeadline(offer.terms)))fail('LEDGER_DUPLICATE_OFFER');
        const record={ id: action.commitmentId, title: action.title, terms: action.terms, actor: player, counterparty: actorName(memory, action.counterparty), status: 'proposed', history: [{ status: 'proposed', ...proof }] };
        const response=currentCounterpartyResponse(memory,record,context);
        if(offer){const time=offer.time||offerDeadline(offer.terms);const sameTime=records.some(x=>x.counterparty===record.counterparty && x.status==='proposed' && offerDeadline(x.terms)===time);record.offerReference={kind:offer.kind,time,...(offer.marker?{marker:offer.marker}:offer.extra && sameTime?{marker:offer.extra}:{}),...(offer.facts?{facts:offer.facts}:{}),...(offer.ordinal?{ordinal:offer.ordinal,groupMessageId:proof.messageId,details:offer.details||[],sharedContext:offer.sharedContext||[]}: {}),...(offer.kind==='self-storage'?{groupMessageId:proof.messageId,details:offer.details||[],...(offer.pendingQuestions?.length?{pendingQuestions:offer.pendingQuestions}: {})}: {}),...(offer.kind==='self-placement'?{groupMessageId:proof.messageId,mode:offer.title==='自行悬挂'?'hang':'place',place:offer.place||'',placeEvidence:offer.placeEvidence||'',details:offer.details||[]}: {})};record.counterpartyResponse={decision:'accepted',quote:proof.quote,messageId:proof.messageId};}
        else if(response)record.counterpartyResponse={...response,messageId:context?.assistantMessage?.id||''};
        else if(proof.source==='assistant' && record.counterparty && proof.quote.includes(record.counterparty)
          && !/不(?:应|答应|同意|接受|确定)|不能|未必|如果|假如|要是|也许|可能|是否|会不会|[？?]/u.test(proof.quote))record.counterpartyResponse={decision:'accepted',quote:proof.quote,messageId:proof.messageId};
        records.push(record);
      }
    } else {
      if (!old) fail('LEDGER_PROPOSAL_REQUIRED');
      if ((action.terms && action.terms !== old.terms) || (action.title && action.title !== old.title)) fail('LEDGER_TERMS_IMMUTABLE');
      if (action.status === 'committed' || action.status === 'rejected') {
        if (old.status !== 'proposed') fail('LEDGER_PLAYER_CONFIRMATION_REQUIRED');
        const response=currentCounterpartyResponse(memory,old,context);
        if(action.status==='committed') {
          if(proof.source==='user')validatePlayerConfirmation(memory,old,proof);
          else if(proof.source!=='assistant' || !old.playerConfirmation || response?.decision!=='accepted' || response.quote!==proof.quote)fail('LEDGER_PLAYER_CONFIRMATION_REQUIRED');
          if(response ? response.decision!=='accepted' : old.counterpartyResponse?.decision!=='accepted')fail('LEDGER_COUNTERPARTY_CONFIRMATION_REQUIRED');
          if(response?.decision==='accepted')confirmedResponse=response;
        } else if(proof.source!=='user')fail('LEDGER_PLAYER_CONFIRMATION_REQUIRED');
        const attributedNpc = list(memory.simulation?.actors).filter(x => x.name !== player).some(x => new RegExp(`^[*\\s]*${escape(x.name)}.{0,12}(?:说|问|声称|告诉)`, 'u').test(proof.sentence));
        if (action.status==='rejected' && (attributedNpc || /转述|复述|声称|谎称|假装|照读|念出|听说|你刚才说|你说过|是否|会不会|吗|么[？?]/u.test(proof.sentence))) fail('LEDGER_PLAYER_CONFIRMATION_REQUIRED');
        // Naming the proposal avoids promoting every pending promise on a bare yes.
        if (action.status==='rejected' && !proof.quote.includes(old.title) && !mentionsNamedOffer(old,proof.quote,{forRejection:true})) fail('LEDGER_AMBIGUOUS_CONFIRMATION');
        if (action.status === 'rejected' && !/拒绝|不同意|不答应|不接受|不承诺/u.test(proof.quote)) fail('LEDGER_REJECTION_REQUIRED');
      } else {
        if (old.status !== 'committed') fail('LEDGER_COMMITMENT_REQUIRED');
        const physical = evidence(action, context, { physical: true });
        if (/寄存|暂存|短存/u.test(old.title)) {
          const receipts=custodyExecutionReceipts(memory,old,context);
          if (!receipts.some(item=>item.evidence.source===physical.source && item.evidence.quote===physical.quote)) fail('LEDGER_EXECUTION_REQUIRED');
        } else if (!physical.quote.includes(old.title) || !/完成|履行|办妥|交付|封存|收存|归还/u.test(physical.quote)) fail('LEDGER_EXECUTION_REQUIRED');
        if (physical.source === 'assistant' && (!old.counterparty || (!physical.quote.includes(old.counterparty) && observedActor(memory, clean(context?.assistantMessage?.content),physical.quote)!==old.counterparty))) fail('LEDGER_PLAYER_EXECUTION_REQUIRED');
        // An assistant cannot invent a player's act of performance.
        if (physical.source === 'assistant' && physical.quote.includes(player)) {
          const executor = observedActor(memory, clean(context?.assistantMessage?.content), physical.quote);
          if (!executor || executor === player) fail('LEDGER_PLAYER_EXECUTION_REQUIRED');
        }
      }
      if(action.status==='committed' && confirmedResponse)old.counterpartyResponse={...confirmedResponse,messageId:context?.assistantMessage?.id||''};
      old.status = action.status; old.history.push({ status: action.status, ...proof });
    }
    state.commitments = records;
  } else {
    const proof = evidence(action, context, { physical: true, itemName: initialItemLedger(memory).find(x=>x.id===action.itemId)?.name || action.name, items: initialItemLedger(memory), actors: [player,...list(memory.simulation?.actors).map(x=>x.name)] });
    const items = initialItemLedger(memory);
    if (action.type === 'item.register') {
      if (!action.name) fail('LEDGER_ITEM_NAME_REQUIRED');
      if (items.some(x => x.name === action.name || x.id === action.itemId)) fail('LEDGER_ITEM_ALREADY_TRACKED');
      if (proof.source !== 'user' || !proof.quote.includes(action.name) || !/带着|携带|带有|拾起|买下|买了|获得/u.test(proof.quote)) fail('LEDGER_ACQUISITION_REQUIRED');
      const declared = proof.quote.match(new RegExp(`([一二两三四五六七八九十\\d]+)(?:枚|个|张|封|瓶|颗|把|件|块|份)${escape(action.name)}`, 'u'));
      if (action.quantity !== (declared ? number(declared[1]) : 1)) fail('LEDGER_QUANTITY_NOT_GROUNDED');
      items.push({ id: action.itemId, name: action.name, quantity: action.quantity, unit: action.unit || '', owner: player, holder: player, location: '随身', source: 'grounded-item-ledger', evidence: proof });
    } else {
      const item = items.find(x => x.id === action.itemId);
      if (!item) fail('LEDGER_ITEM_UNKNOWN', action.itemId);
      const actor = actorName(memory, action.actor);
      if (!hasPersonMovementSubject(proof.quote,actor)) fail('LEDGER_EVENT_NOT_EXECUTED');
      const references=resolveItemReferences({items,quote:proof.quote,content:clean(context.assistantMessage?.content),actors:list(memory.simulation?.actors).map(x=>x.name),player,actor,source:proof.source,messageId:context.assistantMessage?.id});
      if (items.some(x => x.name === item.name && (x.id===item.id || !references.wholeContainer) && x.evidence?.messageId === proof.messageId && x.evidence?.source === proof.source && x.evidence?.quote === proof.quote)) fail('LEDGER_DUPLICATE_EVIDENCE');
      if (!itemMention(memory, proof.quote, item, proof.source, context)) fail('LEDGER_ITEM_NOT_GROUNDED');
      if (proof.source === 'assistant' && !references.wholeContainer && otherPlacementObject(proof.quote, item, items, action.location)) {
        fail('LEDGER_ITEM_NOT_GROUNDED');
      }
      if (/停在/u.test(proof.quote) && (!references.wholeContainer || proof.source!=='assistant'
        || !/^(?:柜台|柜面|台面|桌面)(?:上|内侧|里侧|外侧|靠里|靠外|靠里那一侧|靠外那一侧|正中|中间)?$/u.test(action.location)
        || /(?:仍|还|一直|始终)(?:然|旧)?(?:用手|双手|手)?(?:托着|拿着|握着|抓着|扶着|提着)|(?:没有|并未|尚未|不曾|未曾|没)(?:松手|松开|放手)|悬空|腾空/u.test(proof.quote))) fail('LEDGER_EVENT_NOT_EXECUTED');

      if (action.quantity > item.quantity) fail('LEDGER_INSUFFICIENT_QUANTITY');
      if (proof.source === 'user' && actor !== player) fail('LEDGER_PLAYER_ACTION_REQUIRED');
      if (proof.source === 'assistant' && (actor === player || observedActor(memory, clean(context?.assistantMessage?.content), proof.quote)!==actor)) fail('LEDGER_NPC_ACTION_REQUIRED');
      if (!/放在|放到|放回|放进|塞进|收进|收下|收起|收回|取回|拿回|取出|拿起|递给|交给|交到|递到|滑到|移到|搬到|搬至|挪到|挪至|挪了|推进|推入|推到|推至|推了|端到|端至|接过|接住|接下|交还|归还|赠给|送给|赠与|转交|落了进去|落到|落入|落在|送到|托进|放入|置于|落进|送回|收入|置入|搁在|搁上|盒盖扣上|放下|留在|停在/u.test(proof.quote)) fail('LEDGER_MOVEMENT_REQUIRED');
      const firstNamedActor = [player,...list(memory.simulation?.actors).map(x=>x.name)].filter(Boolean).map(name=>({name,at:proof.quote.indexOf(name)})).filter(x=>x.at>=0).sort((a,b)=>a.at-b.at)[0];
      if (proof.source === 'user' && firstNamedActor && firstNamedActor.name !== actor && !/^我(?:把|将|取回|拿回|收回)/u.test(proof.quote)
        && !inheritsPlayerItemSubject(proof.quote,clean(context.userMessage?.content),items,[player,...list(memory.simulation?.actors).map(x=>x.name)],player)) fail('LEDGER_ACTION_SUBJECT_MISMATCH');
      const movementAt=proof.quote.search(/放在|放到|放回|放进|塞进|收进|收下|收起|收回|取回|拿回|取出|拿起|递给|交给|交到|递到|滑到|移到|搬到|搬至|挪到|挪至|挪了|推进|推入|推到|推至|推了|端到|端至|接过|接住|接下|交还|归还|赠给|送给|赠与|转交|落了进去|落到|落入|落在|送到|托进|放入|置于|落进|送回|收入|置入|搁在|搁上|盒盖扣上|放下|留在|停在/u);
      if (/看着|看见|听见|目送|转述|复述/u.test(proof.quote.slice(0,movementAt))) fail('LEDGER_ACTION_SUBJECT_MISMATCH');
      const proposedHolder=actorName(memory,action.holder);
      const holder = fixedStoragePlacement(proof.quote,action.location) ? '' : proposedHolder;
      const recipient = movementRecipient({quote:proof.quote,content:clean((proof.source==='user'?context.userMessage:context.assistantMessage)?.content),actors:[player,...list(memory.simulation?.actors).map(x=>x.name)],actor});
      if(recipient.mentioned && (recipient.ambiguous || recipient.matches[0]!==holder))fail('LEDGER_RECIPIENT_AMBIGUOUS');
      if (holder && !proof.quote.includes(holder) && !((holder === player && proof.source === 'user' && /收回|取回|拿回|拿起|收起/u.test(proof.quote)) || (holder === actor && proof.source === 'assistant' || recipient.mentioned && recipient.matches[0]===holder))) fail('LEDGER_HOLDER_NOT_GROUNDED');
      if (action.location !== '随身' && !proof.quote.includes(action.location)) fail('LEDGER_LOCATION_NOT_GROUNDED');
      if (action.location !== '随身') {
        // An extraction source is not proof of the resulting destination. A
        // model cannot cite “从抽屉取出” to leave the item at that drawer.
        const sources=[...proof.quote.matchAll(/从([^，,；;。！？]{1,36}?)(?:取出|拿出|取回|拿回)/gu)]
          .filter(match=>match[1].includes(action.location));
        if(sources.length){
          const last=sources.at(-1),tail=proof.quote.slice(last.index+last[0].length);
          const destination=new RegExp(`(?:放进|放入|放回|放在|收进|置于|放到|落入|落在|搁在|搬到|挪到)(?:了)?[^，,；;。！？]{0,24}?${escape(action.location)}(?=$|[，,；;。！？]|里|内|中|第)`, 'u');
          if(!destination.test(tail))fail('LEDGER_LOCATION_SOURCE_ONLY');
        }
      }
      if(!custodyTransferAuthorized(memory,item.id,holder,clean(context.userMessage?.content)))fail('LEDGER_CUSTODY_DELEGATION_REQUIRED');
      const container = clean(action.container);
      // A unique known box may be referred to as 匣子; the same resolver has
      // already bound all of its contents and rejected ambiguous same-name lots.
      if (container && !proof.quote.includes(container) && references.wholeContainer!==container) fail('LEDGER_CONTAINER_NOT_GROUNDED');
      if (action.location === '随身' && !holder) fail('LEDGER_HOLDER_REQUIRED');
      if (item.holder && actor !== item.holder && actor !== item.owner
        && !(proof.source==='assistant' && holder===actor && item.holder!==player && isItemReceipt(proof.quote,item.name))) fail('LEDGER_CUSTODY_MISMATCH');
      // A custodian may receive an item from a surface, not teleport it out of
      // another actor's inventory based solely on their generated narration.
      if (proof.source === 'assistant' && item.holder === player && actor !== player) fail('LEDGER_HANDOVER_REQUIRED');
      const evidencedQuantity = references.wholeContainer ? item.quantity : referenceQuantity(proof.quote,item.name,item.quantity,{resolved:true});
      if (evidencedQuantity !== action.quantity) fail('LEDGER_QUANTITY_NOT_GROUNDED');
      let owner = item.owner;
      if (action.type === 'item.transfer') {
        owner = actorName(memory, action.owner);
        if (actor !== item.owner || !owner || !/赠给|送给|赠与|所有权转给/u.test(proof.quote) || /寄存|暂存|代管|保管|借/u.test(proof.quote)) fail('LEDGER_OWNERSHIP_TRANSFER_REQUIRED');
        if (!proof.quote.includes(owner) && !(recipient.mentioned && recipient.matches[0]===owner)) fail('LEDGER_OWNER_NOT_GROUNDED');
      }
      // An NPC explicitly putting an item into an unattended container can
      // remain its custodian even when that container rests on a surface.
      const fixedStored=fixedStoragePlacement(proof.quote,action.location);
      const explicitStorage=proof.source==='assistant' && (!references.wholeContainer || fixedStored)
        && /放进|放入|塞进|收进|置入|落进|落了进去|放回|推进|推入/u.test(proof.quote);
      const active=activeCustodyCommitments(memory).find(record=>record.items.some(value=>value.id===item.id));
      const user=clean(context?.userMessage?.content);
      const keepRequested=/(?:继续|仍然|仍旧|仍由|照旧).{0,16}保管|保管(?:责任)?不变/u.test(user)
        && !/(?:不再|不用|无需|取消).{0,12}保管/u.test(user);
      const explicitAlias=(item.name.endsWith('信') && /(?:把|将)(?:这|那)(?:一)?(?:封|张)信/u.test(proof.quote))
        || (item.name.endsWith('丹') && /(?:把|将)(?:这|那)(?:一)?(?:枚|颗)丹/u.test(proof.quote));
      const unambiguousAlias=explicitAlias && !references.ambiguous && references.matches.length===1 && references.matches[0]===item.id;
      const surfaceRelease=active?.counterparty===actor && custodySurfaceReleaseAuthorized({user,actor,actors:[player,...list(memory.simulation?.actors).map(x=>x.name)],itemName:item.name,source:proof.source,location:action.location,holder,container,content:clean(context?.assistantMessage?.content),quote:proof.quote,unambiguousAlias});
      const continuingCustodian=surfaceRelease?'':active?.counterparty || (keepRequested?(item.custodian||item.holder):'');
      // Setting the object down does not discharge an active retrieval promise.
      // Without a commitment or explicit continuing custody, an ordinary bare
      // surface is not assumed to be in the former holder's care.
      const custodian=holder===owner?'':holder||continuingCustodian||((container||fixedStored)?(item.custodian||item.holder||(explicitStorage?actor:'')):'');
      if (item.owner === owner && item.holder === holder && item.location === action.location && clean(item.container) === container && clean(item.custodian) === clean(custodian)) fail('LEDGER_DUPLICATE_TRANSITION');
      if (item.quantity > action.quantity) {
        item.quantity -= action.quantity;
        items.push({ ...item, id: `${item.id.split(':')[0]}:${hash(action.id)}`, quantity: action.quantity, owner, holder, custodian, location: action.location, container, evidence: proof });
      } else Object.assign(item, { owner, holder, custodian, location: action.location, container, evidence: proof });
    }
    state.itemLedger = items;
  }
  syncViews(state, player);
  const changes = ['commitments', 'itemLedger', 'protagonist', 'resourceLedger', 'obligations'].filter(key => JSON.stringify(state[key]) !== JSON.stringify(memory?.worldState?.[key]));
  const effects = changes.map(key => ({ actionId: action.id, type: action.type, path: `worldState.${key}`, before: key === 'itemLedger' ? initialItemLedger(memory) : structuredClone(memory?.worldState?.[key]), after: structuredClone(state[key]), visibility: action.visibility, reason: action.reason }));
  memory.worldState = state;
  return effects;
}
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function isProtectedLedgerWrite(state, path, value) {
  if (/^(?:itemLedger|commitments)(?:\.|$)/.test(path)) return true;
  if (Array.isArray(state.itemLedger) && /^resourceLedger(?:\.|$)/u.test(path)) return true;
  if (Array.isArray(state.commitments) && /^obligations(?:\.|$)/u.test(path)) return true;
  if (Array.isArray(state.itemLedger) && /^(?:inventory|protagonist(?:\.inventory)?$|protagonist\.inventory\.)/.test(path)) return true;
  return false;
}
export function renderGroundedLedger(memory = {}) {
  const items = initialItemLedger(memory), commitments = list(memory?.worldState?.commitments);
  if (!items.length && !commitments.length) return '';
  return ['# 已校验的承诺与物品', '此处为当前有效状态。待协商不是承诺，已承诺不是已执行；一方确认不等于双方已同意，对方拒绝或态度不明时不得说约定已成立。NPC说“你答应过”不是玩家同意的证据。物品离身不等于失去所有权，寄存不等于赠送或消耗。不得在正文中替玩家同意、执行或补写取回。', JSON.stringify({ commitments, items })].join('\n');
}

// Conservative fallback for explicit player-authored statements. It does not
// infer assent from silence, NPC claims, pronouns, or suggested actions.
export function groundTurnLedgerEnvelope(memory, envelope, context = {}) {
  const user = clean(context.userMessage?.content), player = playerName(memory);
  const modelActions = list(envelope?.actions), generated = [], items = initialItemLedger(memory);
  const rows = user.split(/[。！？\n]/u).map(clean).filter(Boolean);
  const actorNames = [...new Set(list(memory.simulation?.actors).map(x => x.name).filter(x => x !== player))];
  const counterparties = actorNames.filter(name => user.includes(name));
  const add = action => generated.push({ ...action, id: `grounded-${hash(`${context.userMessage?.id}|${action.type}|${action.itemId || action.commitmentId}|${action.evidence.quote}`)}`, visibility: 'public', reason: action.evidence.source==='assistant'?'本轮角色明确回应的保守状态同步':'本轮玩家明确原文的保守状态同步' });
  for (const row of rows) {
    const proposed = row.match(/([\u4e00-\u9fff]{1,12})条件是([^「」『』“”]{1,100})/u);
    if (!proposed || /拒绝|不同意|假如|如果|原先|之前|昨天|曾经|转述|复述/u.test(row)) continue;
    const [,title,terms] = proposed;
    if (list(memory.worldState?.commitments).some(x => x.title === title && x.terms === terms)) continue;
    add({type:'commitment.update',commitmentId:`promise-${hash(title+'|'+terms)}`,title,terms,counterparty:counterparties.length===1?counterparties[0]:(modelActions.find(a=>a.type==='commitment.update' && a.status==='proposed' && list(memory.simulation?.actors).some(n=>(n.id===a.counterparty||n.name===a.counterparty) && clean(context.assistantMessage?.content).includes(n.name)))?.counterparty || ''),status:'proposed',evidence:{source:'user',quote:row}});
  }
  const offerActors=new Set([...counterparties,...list(memory.worldState?.commitments).filter(x=>x.status==='proposed').map(x=>x.counterparty),...generated.filter(x=>x.type==='commitment.update' && x.status==='proposed').map(x=>x.counterparty)].filter(Boolean));
  for(const name of actorNames.filter(x=>offerActors.has(x)))for(const offer of [...counterpartyEnumeratedOffers({content:clean(context.assistantMessage?.content),counterparty:name,player,actors:actorNames}),...counterpartySelfStoreOffers({content:clean(context.assistantMessage?.content),counterparty:name,player,actors:actorNames}),...counterpartySelfPlacementOffers({content:clean(context.assistantMessage?.content),counterparty:name,player,actors:actorNames}),...counterpartyInspectionOffers({content:clean(context.assistantMessage?.content),counterparty:name,player,actors:actorNames}),...counterpartyRetrievalOffers({content:clean(context.assistantMessage?.content),counterparty:name,player,actors:actorNames}),...counterpartyCabinetOffers({content:clean(context.assistantMessage?.content),counterparty:name,player,actors:actorNames}),...counterpartyStorageOffers({content:clean(context.assistantMessage?.content),counterparty:name,player,actors:actorNames}),...counterpartyDisputeOffers({content:clean(context.assistantMessage?.content),counterparty:name,player,actors:actorNames}),...counterpartyDisclosureOffers({content:clean(context.assistantMessage?.content),counterparty:name,player,actors:actorNames})]) {
    if(offer.kind==='storage') {
      const time=offerDeadline(offer.terms);
      const baseline=[...list(memory.worldState?.commitments),...generated].filter(x=>x.status==='proposed' && (x.counterparty===name || !x.counterparty)).map(x=>x.terms||'');
      const known=baseline.map(offerDeadline).filter(Boolean);
      if(!known.length || (known.includes(time) && !offer.extra))continue;
    }
    if(list(memory.worldState?.commitments).some(x=>x.title===offer.title && x.terms===offer.terms && x.counterparty===name))continue;
    if(offer.kind!=='enumerated' && generated.some(x=>x.type==='commitment.update' && x.counterparty===name && x.evidence?.source==='assistant' && x.evidence.quote===offer.quote))continue;
    add({type:'commitment.update',commitmentId:`promise-${hash(name+'|'+offer.title+'|'+offer.terms)}`,title:offer.title,terms:offer.terms,counterparty:name,status:'proposed',evidence:{source:'assistant',quote:offer.quote}});
  }
  const pending=list(memory.worldState?.commitments).filter(x => x.status === 'proposed');
  const namedCabinets=pending.filter(x=>mentionsNamedOffer(x,user,{forRejection:/我(?:拒绝|不同意|不答应)/u.test(user)}));
  for (const record of pending) {
    const selected=namedCabinets.length ? namedCabinets.length===1 && namedCabinets[0].id===record.id : user.includes(record.title);
    const row = rows.find(x => selected && /我(?:同意|答应|接受|承诺|拒绝|不同意|不答应)/u.test(x));
    const unambiguous=pending.length===1 || (selected && (namedCabinets.length===1 || pending.filter(x=>x.title===record.title).length===1));
    const response=unambiguous?currentCounterpartyResponse(memory,record,context):null;
    if(row && /我(?:拒绝|不同意|不答应)/u.test(row)) {
      add({type:'commitment.update',commitmentId:record.id,status:'rejected',evidence:{source:'user',quote:row}});
    } else if(row) {
      const accepted=response?.decision==='accepted' || (!response && record.counterpartyResponse?.decision==='accepted');
      add({type:'commitment.update',commitmentId:record.id,status:accepted?'committed':'proposed',evidence:{source:'user',quote:row}});
      if(response && response.decision!=='accepted')add({type:'commitment.update',commitmentId:record.id,status:'proposed',evidence:{source:'assistant',quote:response.quote}});
    } else if(response?.decision==='accepted' && record.playerConfirmation) {
      add({type:'commitment.update',commitmentId:record.id,status:'committed',evidence:{source:'assistant',quote:response.quote}});
    } else if(response) {
      add({type:'commitment.update',commitmentId:record.id,status:'proposed',evidence:{source:'assistant',quote:response.quote}});
    }
  }
  const projected = structuredClone(memory);
  for (const action of generated) { try { applyGroundedLedgerAction(projected,action,context); } catch {} }
  const physical = playerItemClauses(continuityProse(user),items,[player,...actorNames]).filter(x=>!speculative.test(x));
  for (const row of physical) {
    if (!row.startsWith(player) && !/^我(?:把|将|取回|拿回|收回|拿起)/u.test(row)
      && !inheritsPlayerItemSubject(row,continuityProse(user),items,[player,...actorNames],player)) continue;
    if (/看着|看见|目送|听见|设想|转述|复述/u.test(row)) continue;
    const returning = /取回|拿回|收回/u.test(row);
    const destination = row.match(/(?:放在|放到|放回|放进|塞进|收进)([^，,；：]{1,60})/u)?.[1]?.trim();
    const target = movementRecipient({quote:row,content:user,actors:actorNames,actor:player});
    if(target.ambiguous)continue;
    const recipient = target.matches[0];
    if (!returning && !destination && !recipient) continue;
    const currentItems=initialItemLedger(projected);
    const references=resolveItemReferences({items:currentItems,quote:row,content:user,actors:actorNames,player,actor:player,source:'user'});
    const matchedItems=currentItems.filter(x=>references.matches.includes(x.id));
    for (const item of references.interchangeable?matchedItems.slice(0,1):matchedItems) {
      const quantity=referenceQuantity(row,item.name,item.quantity,{resolved:references.matches.length===1||references.interchangeable});
      if(!quantity || item.quantity<quantity)continue;
      const holder=recipient||(returning||/随身/u.test(destination||'')?player:'');
      const location=holder?'随身':destination;
      if (!location) continue;
      const gift=recipient && /送给|赠给|赠与/u.test(row);
      const container=holder===player?destination?.match(/随身袋|袖内暗袋|袖袋|衣袋|口袋|皮囊|锦囊|布袋/u)?.[0]:'';
      const count=generated.length;
      add({type:gift?'item.transfer':'item.move',itemId:item.id,quantity,actor:player,holder,location,...(container?{container}:{}),...(gift?{owner:recipient}:{}),evidence:{source:'user',quote:row}});
      try { applyGroundedLedgerAction(projected,generated.at(-1),context); }
      catch { generated.length=count; }
    }
  }
  // Observe explicit NPC movements only after projecting the player's moves.
  // A unique item-kind alias (丹/信...) and a nearby unambiguous subject may
  // resolve prose, but never an item still carried by the player.
  const assistant = clean(context.assistantMessage?.content);
  // Removing a quoted container label must not concatenate two noncontiguous
  // spans and then discard the whole physical sentence as nonliteral evidence.
  // Each remaining segment is still an exact substring; quoted claims stay out.
  const prose = continuityProse(assistant.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"/gu,'\n'));
  // An explicit NPC subject can start a new action inside a sentence whose
  // earlier relative clause names the player ("她把甲留下的药包好，乙把药放进匣子").
  // Keep exact substring evidence while separating the two action subjects.
  const clauses=itemMovementClauses(prose,assistant,actorNames,initialItemLedger(projected));
  for (const raw of clauses) {
    let quote=raw.replace(/^[*\s]+|[*\s]+$/g,'').trim();
    if (!quote || !assistant.includes(quote)) continue;
    const actor=observedActor(projected,assistant,quote);
    if (!actor || actor===player || !hasPersonMovementSubject(quote,actor)) continue;
    // Do not bind the first object's destination to a later named container.
    const anchors=initialItemLedger(projected).filter(x=>x.holder===actor||x.custodian===actor).flatMap(item=>[item.name,...['木匣','铁匣','青瓷匣','瓷匣','竹匣','铜匣','玉匣'].filter(c=>clean(item.location).includes(c)||clean(item.container).includes(c))]).map(name=>quote.indexOf(name)).filter(at=>at>=0);
    const anchor=anchors.length?Math.min(...anchors):-1;
    const placements=[...quote.matchAll(/放在|放到|放回|放进|塞进|收进|收回|落在|送到|托进|放入|置于|落进|送回|收入|置入|搁在|搁上|留在|停在|搬到|搬至|挪到|挪至|推到|推至|端到|端至/gu)];
    if(anchor>=0 && placements[0]?.index<anchor && placements.some(m=>m.index>anchor))quote=quote.slice(anchor);
    let location='';
    // In 甲将乙放在柜台上的丹放进匣子, 柜台 is an attributive source,
    // not the destination. Keep the original quote intact as evidence.
    const objectNames = [...new Set(initialItemLedger(projected).filter(x => quote.includes(x.name)).map(x => x.name))];
    const objectAt = objectNames.length === 1 ? quote.indexOf(objectNames[0]) : -1;
    const relativeObject = objectAt >= 0 && new RegExp(`^${escape(actor)}(?:把|将)`, 'u').test(quote)
      && /的(?:那|这)?(?:一)?(?:枚|封|把|个)?$/u.test(quote.slice(0, objectAt));
    const directText = relativeObject ? quote.slice(objectAt + objectNames[0].length) : quote;
    const directMatches=[...directText.matchAll(/(?:放在|放到|放回|放进|塞进|收进|收回|落在|送到|托进|放入|置于|落进|送回|收入|置入|搁在|搁上|留在|停在|搬到|搬至|挪到|挪至|推进|推入|推到|推至|端到|端至)(?:了)?([^，,；：]{1,24})/gu)].filter(match=>{
      if (unexecutedMotion(directText,match.index)) return false;
      // After releasing a box, “她松开手，仍留在柜台后” locates the
      // person. It must not overwrite the box's preceding landed position.
      if (match[0].startsWith('留在')) {
        const prefix=directText.slice(0,match.index);
        if (new RegExp(`(?:她|他|自己|${escape(actor)})(?:才|随后|然后)?(?:松开手|松手|收回手|抽回手)[，,；;\\s]*(?:仍|还|继续|依旧)$`, 'u').test(prefix)) return false;
      }
      return true;
    });
    // If the first explicit place is a hand and the same source span goes on
    // to complete another placement, retain the final destination.
    const relativeSurface=value=>/(?:柜台|柜面|台面|桌面)(?:的)?(?:上方|上空|旁边|旁|边|附近)/u.test(value);
    const direct=(directMatches.length>1 && (/^(?:自己(?:的)?)?(?:掌心|掌中|手心|手中|手里|手上)/u.test(directMatches[0][1]) || relativeSurface(directMatches[0][1])))?directMatches.at(-1):directMatches[0];
    // “柜上” may mean a cupboard rather than the counter. Do not replace an
    // already grounded surface with the ambiguous bare label “柜”.
    if(direct && /^柜上(?:$|[，,；;])/u.test(direct[1]))continue;
    // A completed relative slide identifies the counter surface, but a box
    // explicitly held aloft is not a landed placement.
    const counterShift=quote.match(/(?:把|将)(?:那只|这只|整只|那|这)?(?:木匣|铁匣|匣子)(?:往|向)((?:柜台|柜面|台面)(?:里侧|内侧|外侧|中间|正中))(?:挪|推)(?:了|动了)[一二两三四五六七八九十\d]+(?:寸|指|厘米)/u);
    const quoteAt=assistant.indexOf(quote);
    const sentencePrefix=quoteAt<0?'':assistant.slice(Math.max(assistant.lastIndexOf('。',quoteAt),assistant.lastIndexOf('！',quoteAt),assistant.lastIndexOf('？',quoteAt),assistant.lastIndexOf('\n',quoteAt))+1,quoteAt);
    const airborne=/(?:托着|举着|悬空|腾空)[^。！？\n]{0,60}$/u.test(sentencePrefix)
      && !/(?:放下|松开|落稳|收回手)/u.test(sentencePrefix);
    const landedShift=counterShift && !unexecutedMotion(quote,counterShift.index)
      && !airborne && !/托着|举着|悬空|腾空/u.test(quote);
    if(counterShift && (airborne || /托着|举着|悬空|腾空/u.test(quote))
      && !/(?:放下|松开|落稳|收回手)/u.test(quote))continue;
    // Reaching the space above or beside a counter does not establish a landed
    // container. Preserve the last confirmed state until placement is explicit.
    if(direct && relativeSurface(direct[1]) && !/地上|地面|地板/u.test(direct[1]))continue;
    if (!direct && /(?:走回|移到)(柜台正中|柜台|台面)[^。]{0,16}放下/u.test(quote)) location=quote.match(/(?:走回|移到)(柜台正中|柜台|台面)/u)[1];
    if (!direct && /(?:木匣|铁匣)的盒盖扣上/u.test(quote) && /丹|信|剑|玉牌/u.test(quote)) location=quote.match(/木匣|铁匣/u)[0];
    if (direct) location=direct[1].match(/地上|地面|地板/u)?.[0] || direct[1].replace(/\*+/gu,'').split(/[—]/u)[0].trim().replace(/(?:里面|之中|之内|上面|里|内|(?<!正|当)中|上)$/u,'');
    else if (/落了进去/u.test(quote)) location=[...quote.matchAll(/暗屉|抽屉|木匣|铁匣|石柜/gu)].at(-1)?.[0]||'';
    if(landedShift)location=counterShift[1];
    // A completed surface placement has its own object/count. A later spatial
    // comparison ("放在台上，两封之间...") must not turn it into a two-item move.
    // Keep an exact source span, retaining the clause's negations/conditions.
    if (direct && /柜台|台面|桌面/u.test(location)) {
      const boundary = quote.search(/[，,；;]/u);
      // A following explicit handhold changes whether a placement releases
      // the object; do not truncate that evidence as a spatial aside.
      const after=boundary>=0?quote.slice(boundary+1):'';
      const continuingHold=/^(?:手|她|他|自己(?:的)?手)?(?:仍|还|一直|始终)(?:然|旧)?(?:托着|拿着|握着|抓着|扶着|提着)|^(?:没有|并未|尚未|没)(?:松手|松开|放手)/u.test(after.trim());
      if (boundary > direct.index + direct[0].length - 1 && !continuingHold) quote = quote.slice(0, boundary).replace(/\*+$/u, '').trim();
    }
    const destinationContainer=direct && /^(?:放进|放入|塞进|收进)/u.test(direct[0])
      ? direct[1].match(/青瓷匣|瓷匣|竹匣|铜匣|玉匣|木匣|铁匣/u)?.[0] || woodenContainerIn(direct[1]) || '' : '';
    const containerOnSurface=destinationContainer && /(?:柜台|柜面|台面|桌面)(?:的)?上(?!方|空)/u.test(direct[1].slice(0,direct[1].indexOf(destinationContainer)));
    const containerInDrawer=destinationContainer && /抽屉(?:里|内|中|的)/u.test(direct[1].slice(0,direct[1].indexOf(destinationContainer)));
    // “放进窄柜中格那只木匣” locates the box inside a fixed fixture. The
    // contained item remains in the box, but the actor is not holding it.
    // Require an explicit inside/compartment relation, not “柜子旁的木匣”.
    const boxPrefix=destinationContainer ? direct[1].slice(0,direct[1].indexOf(destinationContainer)) : '';
    const fixedBoxPlace=!/手里|手中|怀里|怀中|托着|提着|柜台(?:上|面)/u.test(boxPrefix)
      ? boxPrefix.match(/^([^，,；;。！？]{0,8}?(?:柜子|柜|架子|药架|书架)(?:中格|上格|下格|内格|底格|里|中|内|的格子|格子|的格|格))(?:(?:里|内|中|的)?(?:那|这)(?:一)?(?:只|个)(?:空|旧|小)?)?$/u)?.[1] || '' : '';
    if(containerInDrawer)location='抽屉';
    else if(fixedBoxPlace)location=fixedBoxPlace;
    else if(containerOnSurface)location=direct[1].match(/柜台|柜面|台面|桌面/u)[0];
    else if(destinationContainer)location=destinationContainer;
    // One uninterrupted action may put the item in a specifically named box
    // and then push that same box into a drawer. Never infer this link across
    // another mentioned box, a denial, a plan or an unlanded drawer vicinity.
    const afterPlacement=direct && destinationContainer ? directText.slice(direct.index+direct[0].length) : '';
    const drawerPush=afterPlacement.match(/把(?:这只|那只|这|那)?匣(?:子)?推进([^，,；;。！？]{0,32}?(?:抽屉|木屉|暗屉|药屉))(?:里|中|内)/u);
    if(drawerPush && !unexecutedMotion(afterPlacement,drawerPush.index) && !/(?:另一|另一个|另只|另一只|第二只|瓷匣|铁匣|木匣|木盒|杉木小匣)/u.test(afterPlacement.slice(0,drawerPush.index))) location=drawerPush[1];
    location=resolvedSurface(quote,location);
    const recipient=movementRecipient({quote,content:assistant,actors:[player,...actorNames],actor});
    if(recipient.ambiguous)continue;
    const receipt=/接过|接住|接下/u.test(quote);
    const takenIntoHand=takenIntoActorHand(quote,actor,[player,...actorNames]);
    if(recipient.mentioned || receipt || takenIntoHand)location='随身';
    if (!location || location.length>16) continue;
    // A container can itself be below/on a counter. Moving the item into that
    // container is custody; placing the whole container on a bare surface is
    // represented separately by `container` and a surface-only destination.
    const heldBoxOnSurface=/(?:匣子|木匣|木小匣)/u.test(directText)
      && /(?:仍|还|一直|始终)(?:用(?:一只|双)?手|以手|手)?(?:托|拿|握|抓|扶|提)着(?:匣子|木匣|木小匣|它)/u.test(directText)
      && !/(?:随后|然后|接着|才)(?:松手|松开|放手|收回手)/u.test(directText);
    const holder=recipient.matches[0] || (receipt||takenIntoHand||heldBoxOnSurface?actor:null) || (containerInDrawer || fixedBoxPlace || fixedStoragePlacement(quote,location)?'':/屉|匣|盒|柜(?!台|面)|袋|囊|格(?:子)?$/u.test(location)?actor:/柜台|柜面|台面|青石|桌面|桌|药案|案面|案角|案上|地上|地面|地板/u.test(location)?'':null);
    if (holder===null) continue;
    const wholeContainer = resolveItemReferences({items:initialItemLedger(projected),quote,content:assistant,actors:actorNames,player,actor,source:'assistant',messageId:context.assistantMessage?.id}).wholeContainer;
    // “把匣子停在柜台…” locates a uniquely grounded box; a held or
    // suspended object is not a completed surface placement.
    if (direct?.[0].startsWith('停在') && (!wholeContainer
      || !/^(?:柜台|柜面|台面|桌面)(?:上|内侧|里侧|外侧|靠里|靠外|靠里那一侧|靠外那一侧|正中|中间)?$/u.test(location)
      || /(?:仍|还|一直|始终)(?:然|旧)?(?:用手|双手|手)?(?:托着|拿着|握着|抓着|扶着|提着)|(?:没有|并未|尚未|不曾|未曾|没)(?:松手|松开|放手)|悬空|腾空/u.test(quote))) continue;
    const movedNames=new Set();
    for (const item of initialItemLedger(projected)) {
      if((movedNames.has(item.name) && !wholeContainer) || (receipt && !recipient.mentioned && !isItemReceipt(quote,item.name)))continue;
      if (item.holder===player || !itemMention(projected,quote,item,'assistant',context)) continue;
      if (item.quantity!==1 && !wholeContainer) continue; // loose plural stacks still need explicit protocol
      const carried=holder===actor && /随身|袖(?:内|里|中|袋)|衣袋|口袋/u.test(location);
      const container=takenIntoHand?'':(carried?location.match(/袖内暗袋|袖袋|衣袋|口袋|皮囊|锦囊|布袋/u)?.[0]:'') || wholeContainer || destinationContainer || quote.match(/青瓷匣|瓷匣|竹匣|铜匣|玉匣|木匣|铁匣/u)?.[0] || '';
      const containedMove=wholeContainer || /(?:装了|装着|盛着)[^，]{0,20}(?:木匣|铁匣)/u.test(quote);
      const action={type:'item.move',itemId:item.id,quantity:wholeContainer?item.quantity:1,actor,holder,location:carried?'随身':location,...(container && (carried || containedMove || containerOnSurface || containerInDrawer || drawerPush || destinationContainer || (/瓷|竹|铜|玉/u.test(container) && location.includes(container)) || (!quote.includes(item.name) && !quote.includes('丹')))?{container}:{}),evidence:{source:'assistant',quote}};
      const count=generated.length;add(action);
      try { applyGroundedLedgerAction(projected,generated.at(-1),context);movedNames.add(item.name); }
      catch { generated.length=count; }
    }
  }
  // Keep the final observed location. Crossing a door establishes departure,
  // not arrival at the destination requested by the player.
  const travelByActor = new Map();
  const sceneLocation=clean(typeof memory.worldState?.location==='string'?memory.worldState.location:memory.worldState?.location?.current).replace(/[·\s]/gu,'');
  for(const raw of prose.split(/[。！？\n]/u)) {
    const quote=raw.replace(/^[*\s]+|[*\s]+$/gu,'').trim();
    if(!quote || speculative.test(quote.replace(/(?:没有|并未|没)(?:回头|停步)/gu, '')) || !assistant.includes(quote))continue;
    const name=observedActor(projected,assistant,quote), actor=list(projected.simulation?.actors).find(x=>x.name===name);
    if(!actor || name===player || !hasPersonMovementSubject(quote,name))continue;
    // A same-sentence trip to a local fixture followed by the same actor's
    // return ends at the already grounded scene. Preserve that scene rather
    // than committing the intermediate doorway as the final location.
    const startPlace=clean(actor.location).replace(/[·\s]/gu,'');
    const back=quote.match(/回来(?:时|后|了)(?=[，,；;\s]|手|身|脸|$)/u);
    const toFixture=quote.match(/(?:走到|走向|移到)(?:[^，,；;。！？]{0,18})(?:门口|柜台|药柜|药架|货架|桌边|桌旁)/u);
    const beforeBack=back?quote.slice(Math.max(0,back.index-8),back.index):'';
    const otherPerson=[player,...actorNames].filter(x=>x && x!==name).some(x=>quote.includes(x));
    if(back && toFixture && toFixture.index<back.index && startPlace && sceneLocation.endsWith(startPlace)
      && /^(?:在场|present|background-active)$/iu.test(clean(actor.status)) && !travelByActor.has(actor.id) && !otherPerson
      && !/(?:药童|伙计|客人|少年|少女|陌生人|另一个人|其他人|他)(?:随后|然后)?$/u.test(beforeBack)
      && !/(?:没有|并未|尚未|还没|不曾|没|不会)[^，,；;。！？]{0,8}$/u.test(beforeBack)
      && !/(?:离开|走出|进入|走进|迈进|去了)(?:药铺|店门|后堂|里间|内间|后院|街|巷)/u.test(quote)) {
      travelByActor.set(actor.id,{actor,quote,location:actor.location,outside:false,index:assistant.indexOf(quote)});continue;
    }
    const direction=quote.match(/(?:往|沿着?)([^，,；：*]{1,16}?)(?:去了|走去|走远)/u);
    const located=quote.match(new RegExp(`^(?:${escape(name)}|她|他)(?:此刻|现在|目前|此时)?(?:正在|已经在|位于|在)([^，,；：*]{2,24})`,'u'));
    const stopped=quote.match(new RegExp(`^(?:${escape(name)}|她|他)(?:走|行|跑|退)出[^，,；：*]{1,12}步[，,](?:忽然|随后|然后)?在([^，,；：*]{2,16}?)(?:停住|停下|站定)`,'u'));
    const travel=direction || located || stopped || quote.match(/(?:前往|走向|走到|回到|返回|去了)([^，,；：*]{1,24})/u);
    let location=travel?.[1]?.replace(/(?:送药|办事|继续|去送|去办|抓药|取药|整理|停了一下|停了脚|停住|站着|坐下|坐着).*$/u,'').trim() || '';
    const departure=actorDepartureEvents({content:prose,quote,actors:[player,...actorNames]}).some(event=>event.actor===name);
    const localPosition = location.split(/[—（(]/u, 1)[0];
    if (!direction && indoorFixturePosition(localPosition,sceneLocation)) {
      // 柜台、门边是同场走位，不能覆盖明确离场，也不能把场外角色拉回来。
      if (departure) location = '';
      else if (actorScenePresence(projected, name) === 'present' && !travelByActor.get(actor.id)?.outside) {
        travelByActor.set(actor.id, { actor, quote, location: actor.location, outside: false, index: assistant.indexOf(quote) });
        continue;
      } else continue;
    }
    // A local fixture followed by posture or activity is not a geographical
    // destination. In particular, a later reference to a door in “案前背对着
    // 门” must not turn the whole phrase into a departure. Keep an actual exit
    // in the same sentence, and never manufacture a return from this alone.
    if(located && /^(?:的)?(?:长案|书案|药案|案台|案几|柜台|药柜|桌子|桌|案|椅子|椅|药架|货架|窗|门)(?:前头|后头|旁边|边上|前面|后面|内侧|里侧|前|后|旁|边|上|下|里|中)(?!外)/u.test(location)) {
      if(!departure)continue;
      location='';
    }
    // Bare posture/relative-room descriptions do not establish a new scene.
    // In particular a hand paused in mid-air is not an actor flying away.
    if (/^(?:半空|空中|里侧|内侧|外侧|这边|那边)$/u.test(location)) continue;
    // A place relative to another person is a pose within the current scene,
    // not evidence of departure or arrival at a new geographical location.
    if (location && /(?:左肩|右肩|身旁|身边|面前|身后|肩旁)/u.test(location) && !/街|巷|城|镇|门外/u.test(location)) continue;
    // "走向对齐" can describe an object's orientation. Only plausible place
    // labels (or already known exact locations) can become actor coordinates;
    // an unparsed real exit below still records an unknown off-scene location.
    const knownLocations = [sceneLocation, ...list(memory.simulation?.actors).map(x=>clean(x.location).replace(/[·\s]/gu,''))];
    // “铺” is also the verb in “在匣底铺了丝绵”. Only treat it as a
    // place noun when it ends a place label or is followed by a venue suffix.
    if (location && !/街|巷|城|镇|村|山|谷|林|河|湖|桥|岸|岛|港|殿|堂|阁|楼|院|室|房|店|铺(?=$|子|面|内|里|门|外|中|前|后|侧|间)|馆|场|营|洞|窟|门|柜台|药柜|柜边|桌边|桌旁|走廊/u.test(location)
      && !knownLocations.includes(location.replace(/[·\s]/gu,''))) location='';
    if(location && location.length<=16) {
      // A venue name inside “药铺门外” does not put the person inside the
      // venue. If both labels refer to the outside, retain the normal match.
      const outsideVenue=/(?:门外|店外|铺外|院外|楼外|外面)/u.test(location)
        && !/(?:门外|店外|铺外|院外|楼外|外面)/u.test(sceneLocation);
      const sceneMatch=!outsideVenue && sceneLocation && location.length>=2 && (sceneLocation.includes(location.replace(/[·\s]/gu,'')) || location.replace(/[·\s]/gu,'').includes(sceneLocation));
      const local=!direction && (sceneMatch || (/柜台|药柜|柜边|门边|门前/u.test(location) && !/街|巷|城|市口/u.test(location)));
      if(/^柜台(?:前|后|旁|边)?$/u.test(location) && actor.location && !actor.location.includes('柜台'))location=actor.location+location;
      if(!local && (direction || /前往|走向/u.test(quote)))location+='（途中）';
      travelByActor.set(actor.id,{actor,quote,location,outside:!local,index:assistant.indexOf(quote)});
    } else if(departure && (!travelByActor.get(actor.id)?.outside || !/走后/u.test(quote))) {
      travelByActor.set(actor.id,{actor,quote,location:'场外（具体位置待确认）',outside:true,index:assistant.indexOf(quote)});
    }
  }
  // If the immediately following physical sentence resumes the same actor
  // and says she returned, a doorway/fixture was only an intermediate stop.
  // No return is inferred for a new named person or a hypothetical statement.
  for(const [id,event] of travelByActor) {
    const start=clean(event.actor.location).replace(/[·\s]/gu,'');
    if(event.outside || !start || !sceneLocation.endsWith(start) || !/^(?:在场|present|background-active)$/iu.test(clean(event.actor.status))
      || !/(?:门口|柜台|药柜|药架|货架|桌边|桌旁)/u.test(event.location))continue;
    const tail=assistant.slice(event.index+event.quote.length).replace(/^[*\s。！？]+/u,'');
    const next=continuityProse(tail).split(/[。！？\n]/u)[0]||'';
    if(!/她(?:把|将|拿|取|放|收|挪)[^。！？]{0,80}[，,](?:随后|然后|接着)?回来(?:时|后|了)/u.test(next)
      || /如果|假如|要是|准备|打算|尚未|没有|并未|还没/u.test(next)
      || [player,...actorNames].filter(x=>x && x!==event.actor.name).some(x=>next.includes(x))
      || /(?:药童|伙计|客人|少年|少女|陌生人|另一个人|他)(?:随后|然后)?回来/u.test(next))continue;
    travelByActor.set(id,{...event,location:event.actor.location,outside:false});
  }
  const roomEvents=actorRoomEvents({content:assistant,actors:[player,...actorNames]});
  const sceneOriginal=clean(typeof memory.worldState?.location==='string'?memory.worldState.location:memory.worldState?.location?.current).replace(/\s/gu,'');
  const sceneBase=sceneOriginal.replace(/(?:前堂|后堂|内堂|外堂|前厅|后厅|里间|外间|内室)$/u,'');
  const venue=/药铺|客栈|茶馆|酒馆|医馆|书房|院子|大厅/u.test(sceneBase);
  // Do not refine the player's room when the player has a competing movement
  // in the turn, including a follow or an exit whose destination is unnamed.
  const playerMoved=new RegExp(`(?:${escape(player)}|我)(?:[^。！？\n]{0,12})(?:跟着|跟随|走进|进入|走入|进了|随她|随他|离开|走出|跨出|前往|走向|走到|返回|回到)`, 'u').test(`${user}\n${prose}`);
  const back=roomEvents.findLast(x=>/后堂|内堂|后厅|里间|内室/u.test(x.room));
  const roomRefinement=venue && back && !playerMoved && sceneOriginal===sceneBase
    && /前堂[^。！？\n]{0,30}(?:静下来|安静下来|只剩|仅剩)/u.test(continuityProse(assistant.slice(back.index)));
  if(roomRefinement){
    const path=typeof memory.worldState?.location==='string'?'location':'location.current';
    generated.push({id:`grounded-scene-room-${hash(context.userMessage?.id+'|'+back.quote)}`,type:'state.set',path,value:`${sceneBase}前堂`,visibility:'public',reason:'正文明确人物入内、前堂仍是当前场景'});
  }
  const effectiveScene=roomRefinement?`${sceneBase}前堂`:sceneOriginal;
  for(const event of roomEvents){
    const actor=list(projected.simulation?.actors).find(x=>x.name===event.actor);if(!venue||!actor||event.actor===player)continue;
    if((travelByActor.get(actor.id)?.index??-1)>event.index)continue;
    const location=`${sceneBase}${event.room}`;
    const inScene=effectiveScene===location;
    travelByActor.set(actor.id,{actor,quote:event.quote,location,outside:false,roomStatus:inScene?'在场':`在${event.room}`,index:event.index});
  }
  // A background actor at this exact scene becomes present only when the
  // current prose directly depicts their physical action. Names in dialogue,
  // memories or another actor's action do not establish presence; an actual
  // movement or departure in this turn keeps precedence.
  for(const actor of list(projected.simulation?.actors)) {
    if(playerMoved || actor.name===player || clean(actor.status)!=='background-active' || travelByActor.has(actor.id)
      || !sameSceneLocation(actor.location,sceneOriginal))continue;
    const actionPattern=new RegExp(`^${escape(actor.name)}(?:把|将|伸手|抬手|放下|拿起|收起|转身|擦|拨|推|掀|端|握|拣|理|翻|合上|打开|点头|颔首)`,'u');
    const observation=prose.split(/[。！？\n]/u).map(x=>x.replace(/^[*\s]+|[*\s]+$/gu,'').trim())
      .find(q=>q && assistant.includes(q) && actionPattern.test(q) && !/如果|假如|要是|也许|可能|回忆|记得|曾经|昨日|昨天|准备|打算|想要|尚未|并未|没有/u.test(q)
        && !/(?:从|在|于)(?:后堂|里间|内间|门外|店外|铺外|街上|巷口)/u.test(q));
    if(!observation || actorDepartureEvents({content:prose,actors:[player,...actorNames]}).some(x=>x.actor===actor.name)
      || roomEvents.some(x=>x.actor===actor.name))continue;
    generated.push({id:`grounded-observed-presence-${hash(context.userMessage?.id+'|'+observation)}`,type:'actor.status',actorId:actor.id,status:'在场',visibility:'public',reason:'正文明确描写同场人物正在行动',evidence:{source:'assistant',quote:observation}});
  }
  for(const {actor,quote,location,outside} of travelByActor.values()) {
    if(location!==actor.location)generated.push({id:`grounded-travel-${hash(context.userMessage?.id+'|'+quote)}`,type:'actor.move',actorId:actor.id,location,visibility:'public',reason:'正文明确的实际转场；未写明目的地时保留未知',evidence:{source:'assistant',quote}});
    const room=travelByActor.get(actor.id)?.roomStatus;
    generated.push({id:`grounded-presence-${hash(context.userMessage?.id+'|'+quote)}`,type:'actor.status',actorId:actor.id,status:room || (outside?'已离场':'在场'),visibility:'public',reason:'正文实际转场的在场状态',evidence:{source:'assistant',quote}});
  }
  for (const record of list(memory.worldState?.commitments).filter(x=>x.status==='committed' && /寄存|暂存|短存/u.test(x.title))) {
    if (!user.includes(record.title)||!/现在可以|实际收存|请.{0,24}收好/u.test(user)) continue;
    const receipt=custodyExecutionReceipts(projected,record,context).at(-1);
    if (receipt) add({type:'commitment.update',commitmentId:record.id,status:'executed',evidence:{source:receipt.evidence.source,quote:receipt.evidence.quote}});
  }
  const handledItems = new Set(generated.filter(x=>x.type.startsWith('item.')).map(x=>x.itemId));
  const handledPromises = new Set(generated.filter(x=>x.type==='commitment.update').map(x=>x.commitmentId));
  const actions = modelActions.filter(action => {
    if(['actor.move','actor.status'].includes(action.type) && generated.some(x=>x.type===action.type&&x.actorId===action.actorId))return false;
    if (action.type.startsWith('item.') && handledItems.has(action.itemId) && generated.some(x=>x.itemId===action.itemId && x.evidence.source===action.evidence?.source)) return false;
    if (action.type==='commitment.update' && (handledPromises.has(action.commitmentId) || (action.status==='proposed' && generated.some(x=>x.type==='commitment.update' && x.status==='proposed' && action.evidence?.source==='user')))) return false;
    return true;
  });
  if (!generated.length) return envelope;
  return {spec:'lra.action/v1',actorId:'narrator',baseRevision:null,summary:envelope?.summary||'同步玩家明确声明',...envelope,actions:[...generated,...actions].slice(0,20)};
}
