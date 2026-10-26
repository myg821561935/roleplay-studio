import { actorDepartureEvents } from './actorMovementEvidence.js';
const rows=value=>Array.isArray(value)?value:[];
// Executed receipt is not discharge of the continuing right to retrieve an item.
// Once the item is returned, this constraint naturally ceases to apply.
export function activeCustodyCommitments(memory={}) {
  const items=rows(memory.worldState?.itemLedger);
  return rows(memory.worldState?.commitments).filter(record=>record.counterparty && ['committed','executed'].includes(record.status)
    && /保管|寄存|短存|暂存/u.test(`${record.title} ${record.terms}`)
    && /随时.{0,4}(?:取|领|归还)|(?:亲自|本人).{0,8}保管/u.test(record.terms||''))
    .flatMap(record=>{
      const mentioned=items.filter(item=>String(record.terms).includes(item.name));
      const held=items.filter(item=>(item.custodian||item.holder)===record.counterparty && item.owner!==(record.counterparty) && (!record.actor || item.owner===record.actor) && (!mentioned.length || mentioned.some(x=>x.name===item.name)));
      return held.length?[{...record,items:held}]:[];
    });
}
export function custodyPreventsDeparture(memory,actorName) {
  return activeCustodyCommitments(memory).some(x=>x.counterparty===actorName);
}

export function custodyMoveConflict(memory, actorName, from, to) {
  if(!custodyPreventsDeparture(memory,actorName) || !from || !to || from===to)return false;
  // A more specific spot in the same known place is not a departure.
  // A different room in the same explicitly named venue also does not prove
  // that the custodian left the building or transferred their obligation.
  const venue=value=>String(value).replace(/\s/gu,'').match(/^(.*?(?:药铺|客栈|茶馆|酒馆|医馆|书房|院子|大厅))(?:前堂|后堂|内堂|外堂|前厅|后厅|里间|外间|内室)$/u)?.[1]||'';
  if(venue(from) && venue(from)===venue(to))return false;
  return !(from.length>=2 && String(to).startsWith(from));
}

export function custodyTransferAuthorized(memory,itemId,recipient,user='') {
  const record=activeCustodyCommitments(memory).find(x=>x.items.some(item=>item.id===itemId));
  if(!record || !recipient || recipient===record.counterparty || recipient===record.actor)return true;
  const name=String(recipient).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const clauses=String(user).split(/[。！？\n]/u);
  return clauses.some(clause=>!/(?:没有|尚未|并未|不|未曾).{0,5}(?:同意|允许|授权)|转述|声称|假如|如果/u.test(clause)
    && /^(?:我(?:同意|允许|授权)|请|麻烦)/u.test(clause.trim())
    && new RegExp(`(?:交给|转交给?|委托|由|给)${name}.{0,12}(?:保管|代管|收|拿)|(?:交给|转交给?)${name}(?:[，,；;]|$)`,'u').test(clause));
}

// A player may explicitly permit the custodian to leave after putting this
// particular item within reach. Authorization only applies once that actual
// item action has been accepted at the requested surface, with no container or
// holder. It does not waive custody for another item or another person's exit.
export function custodySurfaceReleaseAuthorized({user='',actor='',actors=[],itemName='',source='',location='',holder='',container='',content='',quote='',unambiguousAlias=false}={}) {
  if(source!=='assistant' || !actor || !itemName || holder || container || (!String(quote).includes(itemName) && !unambiguousAlias))return false;
  const at=String(content).indexOf(quote);
  if(!quote || at<0)return false;
  const placement=String(quote).match(/(?:放回|放到|放在|搁在)(?:了)?[^，,；;。！？]{0,24}?(?:柜台|柜面|台面|桌面)/u);
  if(!placement)return false;
  // The item must actually be on the requested surface. A destination such as
  // 柜台内 or 柜台下 is not proved by the substring 柜台; checking the quote
  // also matters because location normalization may have stripped 内/里.
  const surfaceTail=String(quote).slice(placement.index+placement[0].length);
  if(/^(?:的)?(?:下|底|里|内|旁|侧边|附近|上方|上空)/u.test(surfaceTail))return false;
  // Strip dialogue without shifting offsets: statements about leaving are not
  // physical departures. The same custodian must actually leave only after the
  // completed placement; someone else's exit does not release responsibility.
  const physical=String(content).replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"/gu,value=>' '.repeat(value.length));
  const placementAt=at+placement.index,placedEnd=placementAt+placement[0].length;
  const prior=physical.slice(0,placementAt),after=physical.slice(placedEnd);
  // The same discourse participants must be available to both the departure
  // parser and the eventual state projection. Restricting the roster to the
  // custodian misattributes another known person's "她走出" to the custodian.
  const participants=[...new Set([actor,...rows(actors)].filter(Boolean))];
  if(actorDepartureEvents({content:prior,actors:participants}).some(event=>event.actor===actor)
    || !actorDepartureEvents({content:physical,quote:after,actors:participants}).some(event=>event.actor===actor))return false;
  const value=String(user),escaped=value=>String(value).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  if(/如果|假如|要是|转述|复述|声称|谎称/u.test(value)
    || /(?:继续|仍然|仍旧|仍由|照旧).{0,16}保管|保管(?:责任)?不变/u.test(value)
    || /(?:不要|不能|别|不许|不准|暂时不|尚未|并未|没有|不)(?:[^。！？\n]{0,18})(?:出门|离开|外出|走出|放回|放到|放在|搁在)/u.test(value))return false;
  const pattern=new RegExp(`(?:^|[，,；;。！？\\n])\\s*(?:请|麻烦)\\s*${escaped(actor)}[^，,；;。！？\\n]{0,20}?(?:把|将)[^，,；;。！？\\n]{0,16}?${escaped(itemName)}[^，,；;。！？\\n]{0,12}?(?:放回|放到|放在|搁在)(柜台|柜面|台面|桌面)`, 'u');
  const match=pattern.exec(value);if(!match)return false;
  const surface=match[1].replace(/柜面|台面/u,'柜台');
  const actual=String(location).replace(/柜面|台面/u,'柜台');
  if(!actual.startsWith(surface) || /上方|上空|旁|侧边|(?:柜台|桌面)(?:的)?(?:下|底|里|内)|抽屉/u.test(actual))return false;
  const tail=value.slice(match.index+match[0].length).split(/[。！？\n]/u)[0]
    .replace(/^(?:上|面|正中|靠里|靠外|的一侧|边缘|位置|[，,；;\s])*/u,'');
  const departure=new RegExp(`^(?:然后|随后|接着|再|之后|并且)(?:请|让)?(?:${escaped(actor)})?(?:现在|立即|先|再)?(?:出门|离开|外出|走出|前往|去(?:东|西|南|北)[^，,；;。！？]{0,16})`, 'u');
  return departure.test(tail);
}

// Status descriptions may affirm staying ("没有离开") rather than departing.
export function describesDeparture(value='') {
  if(/^(?:away|departed|off-?scene|traveling|travelling|in[- ]transit|en[- ]route)$/iu.test(String(value).trim()))return true;
  return String(value).split(/[，,。；;]|但是|不过|但/u).some(clause=>/离场|离开|外出|不在场/u.test(clause)
    && !/(?:没有|并未|尚未|未曾|不会|不要|不再|不|未)(?:已经|立即|再)?(?:离场|离开|外出)/u.test(clause));
}
