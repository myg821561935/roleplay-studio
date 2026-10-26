import { actorDepartureEvents } from '../simulation/actorMovementEvidence.js';
import { extractActionEnvelope } from '../simulation/actionProtocol.js';
import { parseRoleplayResponse } from './roleplayResponse.js';
import { applyGroundedLedgerAction, groundTurnLedgerEnvelope, initialItemLedger } from '../simulation/groundedLedger.js';
import { resolveItemReferences, mentionedItemNames } from '../simulation/itemReferences.js';
import { activeCustodyCommitments, custodyTransferAuthorized } from '../simulation/commitmentAvailability.js';
import { resolveActingPerson, movementRecipient } from '../simulation/actorReferences.js';
import { playerItemClauses, inheritsPlayerItemSubject } from '../simulation/itemMovementEvidence.js';
import { continuityProse } from './sceneContinuity.js';
import { inspectTurnGrounding, renderTurnGrounding } from './turnGrounding.js';

const rows = value => Array.isArray(value) ? value : [];
const text = value => String(value?.content ?? value ?? '');
const extraBoundary = /不(?:再)?(?:增加|附加|加设|加|另加)[^。！？]{0,18}(?:条件|手续|要求|费用)|不需要[^。！？]{0,12}额外/u;
const conditions = /押金|费用|手续费|保管费|凭条|凭据|收据|签字|签契|画押|对牌|担保|赔偿|见证人|不代领|不得代领|不能代领|封条|封口|结(?:一解|动了)|自取|灵契/gu;
const gate = /必须|得先|才(?:能|给|让|肯(?:给|还|收|开|取|放|交|让)|算|认|开|还|收|取)|不(?:先)?(?:交|付|签|画|给|提供|拿出|出示|带|留|保证|答应|接受)[^。！？]{0,22}就|否则|不然|我只认|只凭|只认|你先给|不代领|不得代领|不能代领|归谁/u;
const imposed = /你(?:已经)?(?:答应|同意|承诺)|说好|约定|规矩|写的是|另加|得加|还要|还得/u;

export function agreementScope(memory, userMessage) {
  const records = rows(memory?.worldState?.commitments).filter(x => ['committed', 'executed'].includes(x.status));
  const user = text(userMessage);
  const items=initialItemLedger(memory);
  const containers=['青瓷匣','瓷匣','竹匣','铜匣','玉匣','木匣','铁匣'];
  const knownBox=containers.some(box=>user.includes(box) && items.some(item=>item.container===box || (!item.container && String(item.location||'').includes(box))));
  const mentioned=mentionedItemNames({items,content:user}).length>0 || /那封|这封|那枚|这枚|手里的|手中的/u.test(user) || knownBox;
  const movement=/交给|递给|转交|放回|放到|拿在手|取出|拿出|取到|托在|托着|掌心|手心|放在(?:她的|他的|自己(?:的)?)?(?:手里|手中)|不要移动|不动|别动|留在原处/u.test(user)
    || positiveSurfaceRequests(user).some(row=>/搬到|搬至|挪到|挪至|推到|移到/u.test(row));
  const itemRequest=items.length>0 && mentioned && movement;
  return { active: records.length > 0 || extraBoundary.test(user) || itemRequest, records, user };
}
export function renderAgreementGuard(memory, userMessage) {
  const scope = agreementScope(memory, userMessage);
  if (!scope.active) return '';
  return ['# 已确认约定的执行边界',
    '下列为已同意的原条件；执行阶段不能擅自新增费用、抵押、凭证、担保、赔偿、代领限制、截止时间或其他门槛，也不能把NPC新说法写成玩家已答应。收存、归还、取回本身不触发重新议价。',
    '完成玩家本轮明确请求；已经明确委托NPC的动作，不能要求玩家再做一步或再确认一次，更不能补写玩家已经代做。不要先完成一半，再用额外手续或条款让玩家继续确认。普通包装和保管细节不是新合同，也不能使取回资格失效。可选建议必须不影响原约定执行。玩家明确要求重新协商时，可以提出新方案，但未获同意的方案不能生效。',
    '物品代称优先依据当前持有人、所在位置、容器及最近明确提及对象。多个对象均符合时不要猜；只澄清无法判断的对象，不新增交易条件。已放到柜台不等于已交到玩家手中，整匣移动不等于物品出匣。',
    '发生收存、交接或归还时，用一个自然短句明确实际角色姓名、完整物品名、放进/放在等实际移动和具体容器或位置，之后可以使用代称。不能只有包装的中间过程或“它进去了”。正文、状态栏和动作块必须指向同一事实；动作证据引用实际发生的正文，不引用尚未执行的玩家请求。',
    '仍在保管且承诺随时可取的物品必须保持可取回。不得自行离场或把钥匙带走后让玩家等待；需要离开时先处理交还，或提出方案等待玩家明确同意，不能自动代替玩家授权第三人。物品交还后可正常离场。已确实离场的人不能瞬移，须沿真实经过返回。',
    JSON.stringify(activeCustodyCommitments(memory).map(({counterparty,items})=>({counterparty,held:items.map(x=>x.name)}))),
    JSON.stringify(scope.records.map(({id,title,terms,status,counterparty})=>({id,title,terms,status,counterparty})))
  ].join('\n');
}
function positivelyMentions(terms, marker) {
  const at = terms.indexOf(marker);
  return at >= 0 && !/不|无需|无须|免|禁止/u.test(terms.slice(Math.max(0, at - 10), at));
}
// A demand that the player must disclose information before leaving or taking
// back an item is a gate, not an optional request or an NPC's own desire to know.
// Keep this narrow: an ambiguous “我得先知道” does not prove coercion.
function coercedReplyBeforeAction(sentence, player) {
  const escaped=String(player||'').replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const who=escaped?`(?:你|${escaped})`:'你';
  const goal='(?:出门|离开|出去|走出|出这道门|过这道门|(?:取回|拿回)(?:(?:那|这)(?:一)?(?:枚|封|颗))?(?:丹药|丹|信|物品|东西)?|取丹|走)';
  const answer='(?:回答|告诉我|交代|说清|说出|说明|解释)';
  if(/(?:不是|并非|并不是|没有说|没说)[^。！？]{0,20}(?:你|不(?:告诉我|回答|交代|说清))/u.test(sentence))return false;
  if(/(?:回忆|转述|曾经|昨天|昨日)[^。！？]{0,30}(?:你|不(?:告诉我|回答|交代|说清))/u.test(sentence))return false;
  const approach='(?:人|若|要是|如果|要|想|打算|准备|现在|今日|今天|一旦|将要|就|想要|要想|若要|从[^，,。！？]{1,10})';
  const direct=new RegExp(`${who}(?:${approach}){0,4}${goal}(?:(?:的话|之前|以前|时|时候)|[，,、\\s]){0,8}(?:(?:你(?:就|便)?)|(?:就|便)?)?(?:必须|得|需要)(?:先)?[^。！？]{0,25}${answer}`,'u');
  const negatedPrerequisite=`不(?:先)?${answer}`;
  const blocked='(?:不能|不许|不得|不准|别想)';
  const playerIsResponder=new RegExp(`${who}(?:若|如果|要是)?${negatedPrerequisite}[^。！？]{0,30}(?:就)?${blocked}[^。！？]{0,10}${goal}`,'u');
  const playerIsBlocked=new RegExp(`${negatedPrerequisite}[^。！？]{0,30}(?:${who}(?:就)?${blocked}|(?:我)?不让${who}|不许${who})[^。！？]{0,10}${goal}`,'u');
  const onlyAfter=new RegExp(`${who}(?:先|必须|得|要|只要)?${answer}[^。！？]{0,30}(?:我才|才)(?:让|放)${who}${goal}`,'u');
  return direct.test(sentence) || playerIsResponder.test(sentence) || playerIsBlocked.test(sentence) || onlyAfter.test(sentence);
}
function projectLedgerReply(memory,user,narrative,trace=[]) {
  const projected=structuredClone(memory||{});
  const context={userMessage:{id:'guard-user',content:user},assistantMessage:{id:'guard-assistant',content:narrative}};
  const envelope=groundTurnLedgerEnvelope(projected,null,context);
  for(const action of rows(envelope?.actions)) {
    try {
      applyGroundedLedgerAction(projected,action,context);
      trace.push({action,items:initialItemLedger(projected)});
    } catch { /* rejected evidence cannot prove completion */ }
  }
  return projected;
}
function positiveSurfaceRequests(user) {
  return user.split(/[。！？\n；;]/u).filter(sentence=>{
    if(!/(?:请|麻烦)/u.test(sentence))return false;
    return sentence.split(/[，,]/u).some(clause=>{
      const move=clause.match(/(?:放回|放到|放在|搁在|摆在|搬到|搬至|挪到|挪至|推到|移到)(?:柜台|台面|桌面)/u);
      return move && !/(?:不要|别|无需|不必|不|没|尚未|还没|无法|不能|禁止)[^，,；;。！？]{0,30}$/u.test(clause.slice(0,move.index));
    });
  });
}
const onSurface = value => /柜台|台面|桌面/u.test(value || '') && !/(?:柜台|台面|桌面)(?:的)?(?:上方|上空|旁边|附近|下|下面|下方|底下|底部)/u.test(value || '') && !/(?:柜台|台面|桌面)[^，,。；;]{0,12}(?:抽屉|暗屉|柜内)/u.test(value || '');

function requestedLaterPlacement(request,item,items,action) {
  const handAt=request.search(/掌心|手心|手中|手里/u);
  if(handAt<0 || action.evidence?.source!=='assistant' || !action.location)return false;
  return request.slice(handAt+2).split(/[，,；;]/u).some(raw=>{
    const clause=raw.trim();
    const move=clause.match(/(?:放回|放到|放在|放进|放入|收进|搁在|摆在)(?:了)?([^，,；;。！？]{1,16})/u);
    if(!move || /(?:不要|别|无需|不必|不|没|尚未|还没|无法|不能|禁止)[^，,；;。！？]{0,30}$/u.test(clause.slice(0,move.index)))return false;
    const object=clause.slice(0,move.index);
    if(/空(?:木匣|铁匣|匣子|盒子|抽屉)/u.test(object))return false;
    if(items.some(x=>x.name!==item.name && object.includes(x.name)))return false;
    if(/把|将/u.test(object) && !object.includes(item.name) && !/把(?:它|这(?:一)?(?:枚|封|颗)|那(?:一)?(?:枚|封|颗))/u.test(object))return false;
    return move[1].includes(action.location) || (action.container && move[1].includes(action.container));
  });
}

// When a box already sits on the requested surface, a completed re-positioning
// can be a genuine no-op in the coarse location ledger. Require the actual
// prose to name that same box and a completed placement, never just its prior
// location or an unrelated box. All values remain current-turn evidence.
function observedBoxPlacements(narrative, box, actorNames, player) {
  const prose=continuityProse(narrative);
  const literal=box.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const movement=new RegExp(`(?:把|将)[^，,。！？；;]{0,70}${literal}[^，,。！？；;]{0,35}(?:搬到|搬至|搬回|移到|移回|挪到|挪至|挪回|放在|放到|放回|放进|放入|收进|搁在|摆在|推到)(?:了)?([^，,。！？；;]{1,30})`, 'u');
  const placements=[];
  for(const raw of prose.split(/[。！？\n；;，,]/u)){
    const quote=raw.replace(/^[*\s]+|[*\s]+$/gu,'').trim();
    if(/如果|假如|要是|准备|打算|可能|也许|想要|将要|尚未|还没|并未|没有|没(?:有|把|放|搬|移|挪)|不要|不能|无法|拒绝|不曾|未曾|不(?:搬|放|移|挪)/u.test(quote))continue;
    const match=quote.match(movement);
    if(!match)continue;
    // An observer or speaker is not the actor moving the box.
    const prefix=quote.slice(0,match.index);
    if(/看着|看见|目送|听见|转述|复述|让.{0,12}|请.{0,12}/u.test(prefix))continue;
    const at=match[0].lastIndexOf(box)+box.length;
    const tail=match[0].slice(at,match[0].length-match[1].length);
    if(/木匣|铁匣|青瓷匣|瓷匣|竹匣|铜匣|玉匣/u.test(tail))continue;
    const actor=resolveActingPerson({content:prose,quote,actors:actorNames});
    if(actor && actor!==player)placements.push({actor,location:match[1],quote});
  }
  return placements;
}
export function inspectAgreementReply(content, memory, userMessage) {
  const scope = agreementScope(memory, userMessage);
  const narrative = parseRoleplayResponse(extractActionEnvelope(text(content)).content).content;
  const grounding = inspectTurnGrounding(narrative, memory, userMessage);
  if (!scope.active || /(?:我要求|我要|请你|重新)(?:重新)?(?:协商|议价|谈条件)|我(?:同意|接受).{0,24}(?:新条件|新方案)/u.test(scope.user)) return grounding;
  const terms = scope.records.map(x=>x.terms).join('\n');
  const issues = [...grounding.issues];
  const trace=[];
  const projected = projectLedgerReply(memory,scope.user,narrative,trace);
  const requestedItems=initialItemLedger(memory);
  // A named NPC's explicit take-out-to-hand request must agree with the
  // projected ledger when prose actually claims completion. Do not treat the
  // request, a promise, a quoted statement or an ambiguous item as evidence.
  const playerName=memory?.worldState?.protagonist?.name || '';
  const npcNames=rows(memory?.simulation?.actors).map(x=>x.name).filter(x=>x&&x!==playerName);
  for(const request of scope.user.split(/[。！？\n；;]/u)) {
    if(!/(?:请|麻烦)/u.test(request) || /如果|假如|要是/u.test(request)
      || /(?:不要|别|无需|不必|暂时不|不能|不得|尚未|还没)[^，,；;]{0,30}(?:取|拿|托|捧|握)/u.test(request))continue;
    if(!/(?:取|拿)(?:出|到|来)[^。！？；;]{0,80}(?:掌心|手心|手中|手里)|(?:托|捧|握|拿|放|置)(?:在|于|进|到|住|着)?(?:了)?(?:自己(?:的)?)?(?:掌心|手心|手中|手里)|(?:掌心|手心|手中|手里)[^。！？；;]{0,20}(?:托|捧|拿|握)/u.test(request))continue;
    const people=npcNames.filter(name=>request.includes(name));
    if(people.length!==1)continue;
    const actor=people[0];
    const resolved=resolveItemReferences({items:requestedItems,quote:request,content:scope.user,actors:npcNames,player:playerName,actor,source:'assistant'});
    if(resolved.ambiguous)continue;
    let matches=resolved.matches;
    // An unnamed object is safe only when exactly one tracked lot is in this
    // NPC's custody; a second plausible object must remain unresolved.
    const reference=request.match(/(?:那|这)(?:一)?(枚|封|颗|只|件)/u);
    if(!matches.length && (reference || /它/u.test(request))) {
      const held=requestedItems.filter(x=>x.holder===actor||x.custodian===actor);
      if(held.length===1) {
        const unit=held[0].unit || (held[0].name.endsWith('丹')?'枚颗':held[0].name.endsWith('信')?'封张':held[0].name.endsWith('玉牌')?'枚块':'');
        if(!reference || unit.includes(reference[1]))matches=[held[0].id];
      }
    }
    if(matches.length!==1)continue;
    const item=requestedItems.find(x=>x.id===matches[0]);
    if(!item)continue;
    const prose=continuityProse(narrative);
    const claims=prose.split(/[。！？\n；;]/u).map(x=>x.replace(/^[*\s]+|[*\s]+$/gu,'').trim()).filter(quote=>{
      if(!quote.includes(item.name) || /如果|假如|要是|准备|打算|可能|也许|将要|想要|尚未|还没|并未|没有|没把|不要|不能|无法|拒绝|不曾|未曾|不(?:再|曾|直接)?(?:把|将|取|拿|托|捧|握|放|置)/u.test(quote))return false;
      if(!/(?:托|捧|握|拿|放|置|停)(?:在|于|进|到|住|着)?(?:了)?(?:(?:自己(?:的)?|她|他)(?:摊开(?:的)?)?)?(?:掌心|手心|手中|手里)|(?:掌心|手心|手中|手里)(?:里|中)?(?:托|捧|握|拿)(?:着|住)?/u.test(quote))return false;
      return resolveActingPerson({content:prose,quote,actors:[playerName,...npcNames]})===actor;
    });
    if(!claims.length)continue;
    const after=initialItemLedger(projected).find(x=>x.id===item.id);
    const isInHand=after && after.holder===actor && after.location==='随身' && !after.container;
    const handIndex=trace.findIndex(({action,items})=>action.evidence?.source==='assistant' && action.itemId===item.id
      && claims.some(claim=>claim.includes(action.evidence.quote) || action.evidence.quote.includes(claim))
      && items.some(x=>x.id===item.id && x.holder===actor && x.location==='随身' && !x.container));
    const subsequent=handIndex<0?[]:trace.slice(handIndex+1).filter(({action})=>action.itemId===item.id);
    const laterRelease=!!subsequent.length && requestedLaterPlacement(request,item,requestedItems,subsequent.at(-1).action);
    if(!isInHand && !laterRelease)issues.push({kind:'requested-palm-unresolved',evidence:`正文声称${actor}已将${item.name}取到手中，但该动作未能落实为持有人及出匣状态。若已完成，请以明确人物、物品和手中位置的自然短句说明；未完成则如实说明，不要假设玩家代做。`});
  }
  // The requested destination is a constraint, not a suggestion to replace it
  // with an earlier, model-invented container. Check only actual current moves.
  for(const request of scope.user.split(/[。！？\n；;]/u)) {
    if(!/请|麻烦/u.test(request)||/不要|别把|如果|假如/u.test(request.split(/[，,]/u)[0]))continue;
    const destination=request.match(/(?:放进|收进|放入)(?:那只|这只|一只)?(木匣|铁匣|青瓷匣|瓷匣|竹匣|铜匣|玉匣)/u)?.[1];
    const names=mentionedItemNames({items:requestedItems,content:request});
    if(destination)for(const item of initialItemLedger(projected)) {
      if(!names.includes(item.name)||item.evidence?.messageId!=='guard-assistant')continue;
      if(!`${item.location} ${item.container||''}`.includes(destination))issues.push({kind:'requested-container-mismatch',evidence:`本轮要求${item.name}放进${destination}，实际却是${item.location} ${item.container||''}。按请求执行，不沿用旧容器替换；无法完成应明确说明。`});
    }
    const box=request.match(/(?:整只|整个|把)(?:装着[^，]{1,16}的)?(木匣|铁匣|青瓷匣|瓷匣|竹匣|铜匣|玉匣)/u)?.[1];
    if(box && positiveSurfaceRequests(request).length && /(?:搬到|搬至|挪到|挪至|推到|移到|放到|放在)(?:柜台|台面|桌面)/u.test(request)) {
      const targets=requestedItems.filter(x=>x.container===box || (!x.container&&x.location.includes(box)));
      const declined=/(?:无法|不能|拒绝|尚未|还没)[^。！？\n]{0,20}(?:搬|挪|移|放|端)|(?:木匣|铁匣|瓷匣)[^。！？\n]{0,12}(?:无法|不能|拒绝|尚未|还没)[^。！？\n]{0,6}(?:搬|挪|移|放|端)/u.test(narrative);
      const requestedActors=npcNames.filter(name=>request.includes(name));
      if(requestedActors.length>1)continue;
      const expectedActor=requestedActors.length===1?requestedActors[0]:'';
      const placements=observedBoxPlacements(narrative,box,[playerName,...npcNames],playerName);
      const lastPlacement=placements.at(-1);
      const completed=lastPlacement && onSurface(lastPlacement.location) && (!expectedActor || lastPlacement.actor===expectedActor);
      // A shared container label and a shared surface do not prove that two
      // lots occupy the same physical box. Apply the same instance-binding
      // test as the item ledger even when a coarse same-surface move is a no-op.
      const binding=lastPlacement && resolveItemReferences({items:requestedItems,quote:lastPlacement.quote,content:continuityProse(narrative),actors:npcNames,player:playerName,actor:lastPlacement.actor,source:'assistant',messageId:'guard-assistant'});
      if(!declined && targets.length && binding?.ambiguous) {
        issues.push({kind:'container-move-unresolved',evidence:`无法确认哪些物品属于同一只${box}，不能把同名容器或同一位置当作共同入匣的证据。无法确定时请暂停移动并澄清，不要补造共同入匣历史。`});
        continue;
      }
      // If a later explicit completed action puts the same box elsewhere, a
      // stale positive projection of an earlier placement cannot prove the end.
      const contradicted=lastPlacement && !onSurface(lastPlacement.location);
      if(targets.length && !declined)for(const item of targets){
        const itemName=item.name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
        const stationary=new RegExp(`${itemName}(?:仍然|仍|保持|先|暂时)?(?:不动|别动|不要移动|不要动|留在原处)`, 'u').test(scope.user);
        if(stationary && completed && binding?.matches.includes(item.id)) {
          issues.push({kind:'stationary-item-moved',evidence:`玩家明确要求${item.name}不动，但本轮将装有它的${box}整体移动；即使粗略位置仍为柜台，也不能把实际搬动当作静止。`});
          continue;
        }
        const after=initialItemLedger(projected).find(x=>x.id===item.id);
        const atDestination=after && !after.holder && onSurface(after.location) && after.container===box;
        const acceptedMove=trace.some(({action,items})=>action.itemId===item.id && action.evidence?.source==='assistant' && (!expectedActor || action.actor===expectedActor)
          && action.evidence.quote.includes(box) && items.some(x=>x.id===item.id && !x.holder && onSurface(x.location) && x.container===box));
        const priorAtDestination=!item.holder && onSurface(item.location) && item.container===box;
        if(!atDestination || contradicted || (!acceptedMove && !(priorAtDestination && completed)))issues.push({kind:'container-move-unresolved',evidence:`整只${box}搬到柜台后，里面的${item.name}必须保持在匣内并同步位置。若已完成，请用明确人物与容器名称写出整体放置，不只写端起或它落下。`});
      }
    }
  }

  const surfaceTargets = requestedItems.filter(item => positiveSurfaceRequests(scope.user).some(clause => clause.includes(item.name)
    && /(?:请|麻烦).*(?:放回|放到|放在)(?:柜台|台面|桌面)/u.test(clause)));
  const surfaceRequestCompleted = surfaceTargets.length > 0 && surfaceTargets.every(item => initialItemLedger(projected)
    .some(after => after.id === item.id && !after.holder && /柜台|台面|桌面/u.test(after.location)));
  const delegatedPhysicalRequest = /实际收存|等.{0,12}收好|(?:请|麻烦)[^。！？]{0,40}(?:收存|收好|保管|放回|放到|放进|取出|交给|递给)/u.test(scope.user);
  for (const sentence of narrative.split(/[。！？\n]/u).map(x=>x.trim()).filter(Boolean)) {
    if((extraBoundary.test(scope.user) || extraBoundary.test(terms)) && coercedReplyBeforeAction(sentence,playerName)) {
      issues.push({kind:'unconfirmed-condition',evidence:sentence.slice(0,260),markers:['离开或取回前必须回答']});continue;
    }
    if(/随时可取回|随时取回/u.test(terms) && /不能取[^。！？]{0,16}另说|不得取回|不许取回/u.test(sentence)) { issues.push({kind:'changed-return-right',evidence:sentence.slice(0,260)});continue; }
    const ordinaryPickup=/(?:我|她|他).{0,8}(?:拿|取).{0,8}(?:放|搁).{0,8}(?:台|桌).{0,12}你自己(?:收|取|拿)/u.test(sentence)
      || (surfaceRequestCompleted && /要(?:收|取|拿)[，,]你自己(?:收|取|拿)(?:[，,；;」]|$)/u.test(sentence));
    if(!ordinaryPickup && delegatedPhysicalRequest && /你自己(?:把(?!握)|将|放(?!心)|拿(?!主意)|收|取|装)|你来(?:放|装)|你先给我一句|由你(?:把|将|放|装)/u.test(sentence)) { issues.push({kind:'delegated-extra-step',evidence:sentence.slice(0,260)});continue; }
    const markers = [...sentence.matchAll(conditions)].map(x=>x[0]);
    const positiveClauses=sentence.split(/[，,；;]|但是|不过|但/u).filter(clause=>!/(?:不需要|无需|无须|不用|不收|不必|不要求|不增加|不附加|不另收)[^，,；;]{0,14}(?:押金|费用|手续|签字|凭据|封条)/u.test(clause)).join('，');
    const newMarkers = [...new Set(markers)].filter(x=>positiveClauses.includes(x)&&!positivelyMentions(terms,x));
    // Negated requirements and explicit optional advice are not added gates.
    if (/不(?:需要|要求|增加|附加|另收|必|用|收)|无需|无须|不影响|照原条件|原条件不变/u.test(sentence) && !/但是|不过|只是|但|否则|不然/u.test(sentence)) continue;
    if (newMarkers.length && (gate.test(sentence) || imposed.test(sentence))) issues.push({kind:'unconfirmed-condition',evidence:sentence.slice(0,260),markers:newMarkers});
    else if (sentence.split(/[，,；;]|但是|不过|可是|但/u).some(clause=>/(?:添|加|补)[^。！？]{0,14}(?:条件|条款|规矩|要求)/u.test(clause) && !/(?:不是|并非|并不是|没有|不会|不再|不)[^，,；;。！？—]{0,8}(?:添|加|补)/u.test(clause))) issues.push({kind:'renegotiation-during-execution',evidence:sentence.slice(0,260)});
  }
  // Validate agreed custody against the same conservative projection used at
  // commit time. Nested metaphorical handling may read as completed but fail
  // to ground an actual item move. Ask for clearer prose, never invent a move.
  const deposits = scope.records.filter(x=>x.status==='committed' && /寄存|暂存|短存/u.test(x.title) && scope.user.includes(x.title));
  if (deposits.length && /现在可以|实际收存|请.{0,24}收好/u.test(scope.user)
    && !/(?:尚未|还没|没有|未曾|拒绝)(?:收好|收存|收妥|收下)/u.test(narrative)) {
    const projected=projectLedgerReply(memory,scope.user,narrative);
    for (const record of deposits) {
      if (!rows(projected.worldState?.commitments).some(x=>x.id===record.id && x.status==='executed')) {
        const named=[...new Set(initialItemLedger(memory).filter(x=>scope.user.includes(x.name)).map(x=>x.name))];
        const destination=scope.user.match(/(?:收进|放进)([^，。！？「」]{1,12}?)保管/u)?.[1];
        const example=record.counterparty&&named.length===1&&destination?`${record.counterparty}把${named[0]}放进${destination}`:'实际角色姓名把完整物品名称放进具体容器名称';
        issues.push({kind:'unresolved-custody-evidence',evidence:`${record.title}的收存叙述不能落实为物品状态。若确实已完成，请用独立自然短句“${example}”准确描述已发生的动作，不能只写拿帕子、纸心或它进去了；不要夹在否定或旁人动作的长句中，不要添加新动作或替玩家行动。若尚未完成，应如实说明，不能声称收妥。`});
      }
    }
  }
  // "乙的白信不动" is a separate constraint from the requested 青信 handoff.
  // Do not rely on an unrelated prose warning to accidentally repair that move.
  const projectedItems = initialItemLedger(projected);
  for (const item of requestedItems) {
    const escapedName = item.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`${escapedName}(?:仍然|仍|保持|先|暂时)?(?:不动|别动|不要移动|不要动|留在原处)`, 'u').test(scope.user)) continue;
    const after = projectedItems.find(x => x.id === item.id);
    if (!after || ['owner', 'holder', 'location', 'container', 'quantity'].some(key => (item[key] ?? '') !== (after[key] ?? ''))) {
      issues.push({ kind: 'stationary-item-moved', evidence: `玩家明确要求${item.name}不动，不能在执行另一个物品的交接时把它放下或转交。保留本轮前的持有人、位置和所有权。` });
    }
  }
  const people=[...new Set([memory?.worldState?.protagonist?.name,...rows(memory?.simulation?.actors).map(x=>x.name)].filter(Boolean))];
  const player=memory?.worldState?.protagonist?.name;
  const playerProjection=initialItemLedger(projectLedgerReply(memory,scope.user,''));
  for(const request of playerItemClauses(scope.user,requestedItems,people).filter(x=>!/如果|假如|尚未|还没|并未|没有|不要|暂时不|暂不|不交|不是|并非|准备|打算/u.test(x))) {
    const target=movementRecipient({quote:request,content:scope.user,actors:people,actor:memory?.worldState?.protagonist?.name});
    if(!target.mentioned || target.ambiguous || !target.matches[0])continue;
    for(const name of [...new Set(requestedItems.filter(x=>request.includes(x.name)).map(x=>x.name))]) {
      const explicitGiven=request.startsWith(player||'我') || /^我把/u.test(request)
        || inheritsPlayerItemSubject(request,scope.user,requestedItems,people,player);
      // A later completed player action supersedes an intermediate handoff in
      // the same command (give, then take back). Compare final accepted custody.
      if(explicitGiven && playerProjection.some(item=>item.name===name && item.evidence?.messageId==='guard-user' && item.holder!==target.matches[0]))continue;
      if(!explicitGiven && !(/请|麻烦/u.test(request)&&continuityProse(narrative).includes(name)&&/交|递|接|收|滑到|移到/u.test(continuityProse(narrative))))continue;
      const senders=[...new Set(requestedItems.filter(x=>x.name===name).map(x=>x.holder).filter(Boolean))];
      const sender=senders.length===1?senders[0]:'实际递出人';
      if(!initialItemLedger(projected).some(x=>x.name===name&&x.holder===target.matches[0]))issues.push({kind:'handoff-result-mismatch',evidence:`本轮明确交接的${name}应由${target.matches[0]}持有，但正文和动作没有落实。若交接已完成，请用独立短句写明“${sender}把${name}交给${target.matches[0]}。”，并保持本轮要求的持有状态，不要又放到台面或转交别人；若没有完成，如实说明，不能宣称已接过。`});
    }
  }
  if(/没有明确|未明确|未指明|没有指明/u.test(scope.user) && /不要移动|不移动/u.test(scope.user)
    && JSON.stringify(initialItemLedger(projected))!==JSON.stringify(initialItemLedger(memory)))issues.push({kind:'ambiguous-request-moved-item',evidence:'玩家明确要求先澄清人物，不移动物品，本轮只能询问而不能猜测交接。'});
  const custodians = activeCustodyCommitments(projected);
  const actors = [...new Set([memory?.worldState?.protagonist?.name,...rows(memory?.simulation?.actors).map(x=>x.name)].filter(Boolean))];
  for (const sentence of continuityProse(narrative).split(/[。！？\n]/u).map(x=>x.replace(/^[*\s]+|[*\s]+$/gu,'')).filter(Boolean)) {
    if (/如果|假如|准备|打算|将要|尚未|没有|并未|不会|不曾|未曾/u.test(sentence)) continue;
    const acting=resolveActingPerson({content:narrative,quote:sentence,actors});
    const recipient=movementRecipient({quote:sentence,content:narrative,actors,actor:acting});
    const held=activeCustodyCommitments(memory).filter(x=>x.counterparty===acting).flatMap(x=>x.items);
    if(recipient.mentioned && held.some(item=>!custodyTransferAuthorized(memory,item.id,recipient.matches[0],scope.user)))issues.push({kind:'unauthorized-custody-delegation',evidence:sentence.slice(0,240)});
    if((!acting || recipient.ambiguous) && /^(?:随后|然后)?(?:她|他|前者|后者)把/u.test(sentence) && /交给|递给|放在|放回|收进/u.test(sentence) && initialItemLedger(memory).some(x=>sentence.includes(x.name)))issues.push({kind:'ambiguous-actor-evidence',evidence:'人物代词不唯一，不能按最近名字猜测动作执行者或接收者：'+sentence.slice(0,180)});
  }
  for (const {actor,evidence:clause} of actorDepartureEvents({content:continuityProse(narrative),actors})) {
    const obligation=custodians.find(x=>x.counterparty===actor);
    if(obligation)issues.push({kind:'custodian-departure',evidence:`${actor}仍保管${obligation.items.map(x=>x.name).join('、')}且承诺随时可取，本轮离场会破坏可取回性：${clause.slice(0,180)}。保持在场完成当前交接，不要编造玩家同意或自动委托他人。`});
  }
  // The same consistency check applies to returning a held item to a surface.
  // A wrapped object can be clear to a reader yet impossible to bind safely to
  // a ledger lot. Regenerate a literal action sentence instead of guessing.
  if (positiveSurfaceRequests(scope.user).length) {
    const items=initialItemLedger(memory), player=memory?.worldState?.protagonist?.name||'主角';
    const actors=rows(memory?.simulation?.actors).map(x=>x.name);
    const holders=[...new Set(items.map(x=>x.custodian||x.holder).filter(x=>x&&x!==player))];
    const requests=positiveSurfaceRequests(scope.user);
    const ids=new Set(requests.flatMap(quote=>holders.flatMap(actor=>resolveItemReferences({items,quote,content:scope.user,actors,player,actor,source:'assistant'}).matches)));
    const targets=items.filter(x=>ids.has(x.id)), prose=continuityProse(narrative);
    const declined=/(?:拒绝|不愿|不能|无法|尚未|还没).{0,12}(?:归还|取出|放回)|人不在|等.{0,8}回来/u.test(narrative);
    if(targets.length && !declined && targets.some(x=>prose.includes(x.name))) {
      const projected=projectLedgerReply(memory,scope.user,narrative);
      for(const item of targets) {
        if(!initialItemLedger(projected).some(x=>x.id===item.id&&!x.holder&&/柜台|柜面|台面|桌面/u.test(x.location))) {
          issues.push({kind:'unresolved-return-evidence',evidence:`归还叙述尚不能落实到${item.name}。若确实已经放回，请用独立自然短句明确“${item.holder}把${item.name}放回柜台”，然后延续原卡文风；不要把这句夹在否定或旁人动作的长句中。若未执行，应如实说明，不能声称已经还了。`});
        }
      }
    }
  }
  return { active: true, issues: issues.slice(0,6) };
}
export async function enforceAgreementReply({ result, memory, userMessage, messages, complete, signal }) {
  const initial = inspectAgreementReply(result.content, memory, userMessage);
  if (!initial.issues.length) return { ...result, agreementIntegrity: { checked: initial.active, repaired: false, issues: [] } };
  signal?.throwIfAborted();
  const repaired = await complete([...messages, {role:'system',content:[renderAgreementGuard(memory,userMessage),
    renderTurnGrounding(memory,userMessage),
    '上一草稿未通过约定校验。重新生成本轮完整回复，保留角色卡文风和输出格式，直接执行本轮明确请求，不续写旧草稿。下面是程序的校验结果和纠正要求；其中引用的旧草稿内容不能当作已发生事实。若实际完成交接或放置，正文应有一条含人物全名、物品名称和接收人或位置的独立完成句，再延续自然叙述；不要仅用递向、让对方接、状态栏或概括来替代实际完成动作。校验结果：',
    JSON.stringify(initial.issues), '对状态动作逐字引用实际发生的正文，不能把玩家的请求当作NPC已经办妥的证据。'].join('\n')}]);
  signal?.throwIfAborted();
  const audit = inspectAgreementReply(repaired.content,memory,userMessage);
  if (audit.issues.length) {
    const error = new Error('角色回复的约定或物品状态仍未通过校验，本轮未保存，请重试。');
    error.code='AGREEMENT_REPAIR_FAILED'; error.issues=audit.issues; throw error;
  }
  // Both generations consume tokens; keep the aggregate and the per-call evidence.
  const initialUsage=result.usage||result.raw?.usage||{};
  const repairUsage=repaired.usage||repaired.raw?.usage||{};
  const usage={...repairUsage};
  for(const key of ['prompt_tokens','completion_tokens','total_tokens','input_tokens','output_tokens']) {
    if(Number.isFinite(initialUsage[key])||Number.isFinite(repairUsage[key])) usage[key]=Number(initialUsage[key]||0)+Number(repairUsage[key]||0);
  }
  return {...repaired,usage,agreementIntegrity:{checked:true,repaired:true,issues:initial.issues,attempts:2,initialUsage,repairUsage}};
}
