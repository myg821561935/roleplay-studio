import { actorDepartureEvents } from '../simulation/actorMovementEvidence.js';
import { extractActionEnvelope } from '../simulation/actionProtocol.js';
import { parseRoleplayResponse } from './roleplayResponse.js';
import { applyGroundedLedgerAction, groundTurnLedgerEnvelope, initialItemLedger } from '../simulation/groundedLedger.js';
import { resolveItemReferences, mentionedItemNames, woodenContainerIn, containersEquivalent } from '../simulation/itemReferences.js';
import { activeCustodyCommitments, custodyTransferAuthorized } from '../simulation/commitmentAvailability.js';
import { resolveActingPerson, movementRecipient } from '../simulation/actorReferences.js';
import { playerItemClauses, inheritsPlayerItemSubject } from '../simulation/itemMovementEvidence.js';
import { continuityProse } from './sceneContinuity.js';
import { classifyGroundingRequest, declaredPlayerReceipt } from './turnIntent.js';
import { inspectTurnGrounding, renderTurnGrounding } from './turnGrounding.js';
import { resolveDomainLexicon } from '../simulation/domainLexicon.js';

const rows = value => Array.isArray(value) ? value : [];
const text = value => String(value?.content ?? value ?? '');
const extraBoundary = /不(?:再)?(?:增加|附加|加设|加|另加)[^。！？]{0,18}(?:条件|手续|要求|费用)|不需要[^。！？]{0,12}额外/u;
const conditions = /押金|费用|手续费|保管费|凭条|凭据|收据|签字|签契|画押|对牌|担保|赔偿|见证人|不代领|不得代领|不能代领|封条|封口|结(?:一解|动了)|自取|灵契/gu;
const gate = /必须|得先|才(?:能|给|让|肯(?:给|还|收|开|取|放|交|让)|算|认|开|还|收|取)|不(?:先)?(?:交|付|签|画|给|提供|拿出|出示|带|留|保证|答应|接受)[^。！？]{0,22}就|否则|不然|我只认|只凭|只认|你先给|不代领|不得代领|不能代领|归谁/u;
const imposed = /你(?:已经)?(?:答应|同意|承诺)|说好|约定|规矩|写的是|另加|得加|还要|还得/u;

// A condition marker must be attached to the actual gate, not merely appear
// later in the same long sentence about a different person or object.
function linkedConditionMarkers(sentence, markers) {
  const clauses=String(sentence).split(/[，,；;]|但是|不过|可是|但/u).map(x=>x.trim()).filter(Boolean);
  return markers.filter(marker=>clauses.some((clause,index)=>{
    if(!clause.includes(marker))return false;
    if(gate.test(clause) || imposed.test(clause))return true;
    const next=clauses[index+1]||'',previous=clauses[index-1]||'';
    if(/^(?:我|你|她|他|就)?(?:才能|才可以|才开|才给|才还|才收|才取|才认|才算|方可|方能|否则|不然)/u.test(next))return true;
    return /(?:你(?:已经)?(?:答应|同意|承诺)|说好|约定)(?:过|了|是|要)?$/u.test(previous)
      && /^(?:你)?(?:要|得|须|需|必须|先)/u.test(clause);
  }));
}

function containerMention(value, memory = null) {
  const text=String(value||''),wood=woodenContainerIn(text);
  const lexicon = resolveDomainLexicon(memory);
  const extraMatch = lexicon.extraContainersPattern ? (text.match(lexicon.extraContainersPattern)?.[0] || '') : '';
  const baseMatch = text.match(/青瓷匣|瓷匣|竹匣|铜匣|玉匣|铁匣/u)?.[0] || '';
  const other = extraMatch && (!baseMatch || text.indexOf(extraMatch) <= text.indexOf(baseMatch)) ? extraMatch : baseMatch;
  if(!wood)return other;if(!other)return wood;
  return text.indexOf(wood)<text.indexOf(other)?wood:other;
}
function trackedContainer(item, memory = null) {
  return item?.container || containerMention(item?.location, memory);
}

export function agreementScope(memory, userMessage, options = {}) {
  const narrativeMode = String(options?.narrativeMode || memory?.narrativeMode || '').trim();
  if (narrativeMode === 'free') {
    return { active: false, records: [], user: '' };
  }
  const records = rows(memory?.worldState?.commitments).filter(x => ['committed', 'executed'].includes(x.status));
  const user = text(userMessage);
  const items=initialItemLedger(memory);
  const userBox=containerMention(user, memory);
  const knownBox=!!userBox && items.some(item=>containersEquivalent(trackedContainer(item, memory),userBox));
  const mentioned=mentionedItemNames({items,content:user,memory}).length>0 || /那封|这封|那枚|这枚|手里的|手中的/u.test(user) || knownBox;
  const movement=/交给|递给|转交|放回|放到|拿在手|取出|拿出|取到|托在|托着|掌心|手心|放在(?:她的|他的|自己(?:的)?)?(?:手里|手中)|不要移动|不动|别动|留在原处/u.test(user)
    || positiveSurfaceRequests(user).some(row=>/搬到|搬至|挪到|挪至|推到|移到/u.test(row));
  const itemRequest=items.length>0 && mentioned && movement;
  return { active: records.length > 0 || extraBoundary.test(user) || itemRequest, records, user };
}
export function renderAgreementGuard(memory, userMessage, options = {}) {
  const scope = agreementScope(memory, userMessage, options);
  if (!scope.active) return '';
  return ['# 已确认约定的执行边界',
    '下列为已同意的原条件；执行阶段不能擅自新增费用、抵押、凭证、担保、赔偿、代领限制、截止时间或其他门槛，也不能把NPC新说法写成玩家已答应。收存、归还、取回本身不触发重新议价。',
    '完成玩家本轮明确请求；已经明确委托NPC的动作，不能要求玩家再做一步或再确认一次，更不能补写玩家已经代做。不要先完成一半，再用额外手续或条款让玩家继续确认。普通包装、查看物品和保管细节不是新合同，也不能使取回资格失效。若玩家提出不加条件的方案，角色可以拒绝或提出待协商的替代方案，但不能声称接受原方案又把验视、取回步骤、包装限制、逾期处置或其他未约定要求作为前提。即使保管期限届满，物品所有权和处置权也不能自动转移；可以提出新方案等待玩家决定。可选建议必须不影响原约定执行。玩家明确要求重新协商时，可以提出新方案，但未获同意的方案不能生效。',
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

// Evaluate each disposal verb in its own clause. A negative commitment such as
// “不会替你处置” does not authorize disposal, and must not hide a later
// affirmative “但我会卖掉”.
function positiveExpiryDisposal(sentence) {
  const trigger=/(?:逾期|过期|到期|(?:酉|戌|亥|子|丑|寅|卯|辰|巳|午|未|申)时(?:之后|以后|过后)|(?:你|人)(?:到(?:今日|今天)?(?:酉|戌|亥|子|丑|寅|卯|辰|巳|午|未|申)时)?(?:若|要是|如果)?(?:不来|没来|不取|没取|未取))/u.exec(sentence);
  if(!trigger)return null;
  const operations=/归(?:我|店里)(?:处置)?|处置|丢弃|扔掉|销毁|变卖|卖掉|充公|没收|当作无主|视为无主/gu;
  for(const operation of sentence.matchAll(operations)) {
    if(operation.index<trigger.index || operation.index-trigger.index>80)continue;
    const prefix=sentence.slice(trigger.index,operation.index).split(/[，,、]|但是|不过|然而|反而|而且|而是|但|却/u).at(-1)||'';
    const doubleNegative=/(?:不|不会)(?:再)?不(?:因此而|因此|因而|自动|擅自|自行|直接|替你|代你|帮你|代为){0,5}$/u.test(prefix);
    const negative=/(?:不|不会|不予|不再|不能|不得|禁止)(?:因此而|因此|因而|自动|再|擅自|自行|直接|替你|替主人|帮你|代你|代为|把它|将其|让别人|让他人|让第三人){0,6}$/u.test(prefix);
    if(negative && !doubleNegative)continue;
    return {0:sentence.slice(trigger.index,operation.index+operation[0].length),index:trigger.index};
  }
  return null;
}

// A proposed deal can be declined or counteroffered. Check only an explicit
// acceptance followed by a mandatory storage vessel, or an already committed
// custody agreement. Optional packaging advice remains ordinary dialogue.
function inspectCustodyBoundaries(narrative, user, records, player, people) {
  const committed=records.some(r=>/保管|寄存|短存|暂存/u.test(`${r.title||''} ${r.terms||''}`));
  const proposal=extraBoundary.test(user) && /保管|寄存|短存|暂存/u.test(user);
  if(!committed && !proposal)return [];
  const terms=records.map(r=>r.terms||'').join(' ');
  const explicitUser=/我(?:同意|接受|要求|指定)|请(?:用|放进|放入|收进)/u.test(user);
  const namedVessel=/(?:青瓷|瓷|木|竹|铜|玉|铁)(?:制|质|小|方|长)?(?:匣|盒|罐|瓶|袋)|(?:这|那)(?:一)?(?:只|个|口)(?:匣子|盒子|罐子|瓶子|袋子)?/u;
  const required=/(?:放|存|寄|收)(?:的话|就)?(?:只|仅)(?:能|准|许)?(?:放|存|寄|收)?(?:在|进|入|用)?[^，,；;。！？]{0,14}(?:匣|盒|罐|瓶|袋|这只|那只)|(?:必须|只能|只准|只许|非得|务必)(?:用|放进|放入|收进|存进|寄在|放在)[^，,；;。！？]{0,14}(?:匣|盒|罐|瓶|袋|这只|那只)|(?:放|存|寄)就(?:放|存|寄)(?:在|进|入)?(?:这|那)(?:一)?(?:只|个|口)(?:匣子|盒子|罐子|瓶子|袋子)?/u;
  // Detect an actual promise to store, not merely a mention of storage or a
  // conditional offer. It may be phrased as “药铺代管到酉时” instead of “我同意”.
  const promise=/(?:我|我们|本铺|本店|药铺|店里)(?:免费|替你|代你|替|代|为你|会|将|可以|就|便){0,4}(?:代管|保管|寄存|收存|收下)(?:到|至|直至|至于|至今日|至今天|一枚|这枚|那枚|丹|物品|东西|你|，|,|。|$)/u;
  let accepted=committed;
  for(const q of narrative.matchAll(/「([^」]+)」|“([^”]+)”|『([^』]+)』/gu)) {
    const value=q[1]||q[2]||q[3];
    const speaker=custodianDialogueSpeaker(narrative,q.index,people);
    if(speaker && speaker===player)continue;
    for(const sentence of value.split(/[。！？\n；;]/u)) {
      const affirmative=/(?:我(?:应|答应|同意|接受)(?:了|下来)?|(?:条件|方案|约定)(?:我)?(?:应|答应|同意|接受)(?:了|下来)?)/u.test(sentence) || promise.test(sentence);
      if(proposal && affirmative
        && !/(?:不|没|未|不能|尚未|并非|没有|不会|如果|假如|若)[^，,；;。！？]{0,12}(?:应|答应|同意|接受|代管|保管|寄存|收存|收下)/u.test(sentence))accepted=true;
      if(accepted) {
        const disputeRule=/(?:出了岔子|发生(?:争议|纠纷)|有(?:争议|纠纷))[^。！？；;]{0,24}(?:只认|仅认)[^。！？；;]{0,18}(?:匣|盒|瓶|袋)/u.exec(sentence);
        const deniedDispute=disputeRule && /(?:不|并非|不会|无需|不必|可能|也许|假如|如果)[^。！？；;]{0,12}(?:只认|仅认)/u.test(disputeRule[0]);
        const agreedDispute=/(?:我同意|我接受|我要求)[^。！？；;]{0,35}(?:争议|纠纷|岔子)[^。！？；;]{0,25}(?:只认|仅认)[^。！？；;]{0,12}(?:匣|盒|瓶|袋)/u.test(`${terms} ${user}`);
        if(disputeRule && !deniedDispute && !agreedDispute && !/(?:你(?:是否|可否|愿意)(?:同意|接受)?|是否接受|可否接受)[^。！？]{0,8}[？?]/u.test(value))return [{kind:'unconfirmed-condition',evidence:`原方案没有指定争议时只认某个容器，不能在接受原方案后单方面加入该限制：${sentence.trim().slice(0,180)}。可以明确提出替代条件，等待玩家决定。`,markers:['争议认定限制']}];
        // An NPC may inspect an item while performing custody. A player-facing
        // prerequisite, explicitly marked as a condition, is different: the
        // accepted no-extra-terms proposal did not require prior inspection.
        const inspection=/(?:只一样|唯一(?:条件|要求)|有(?:一|个)(?:条|项|个)?(?:条件|要求)|前提是|必须|务必|非得)[^。！？；;]{0,24}(?:先(?:让|给)我|先(?:要|得|须|必须)(?:让|给)我|(?:让|给)我先)[^。！？；;]{0,8}(?:看|验|检查|查验|查看)/u.exec(sentence);
        const optional=/(?:可以|不妨|建议|要不要|是否|可否|如果你愿意|你若愿意)[^。！？；;]{0,12}(?:看|验|检查|查验|查看)/u.test(sentence)
          || /(?:看|验|检查|查验|查看)[^。！？；;]{0,12}(?:可以吗|行吗|你同意吗)[？?]/u.test(value);
        const agreedInspection=/(?:我同意|我接受|我允许|我要求|请你|由你)[^。！？；;]{0,18}(?:看|验|检查|查验|查看)/u.test(`${terms} ${user}`);
        if(inspection && !optional && !agreedInspection)return [{kind:'unconfirmed-condition',evidence:`已接受的寄存方案没有要求玩家先配合验视，不能将此写成收存前提：${sentence.trim().slice(0,180)}。可以自行查看、提出可选建议，或明确拒绝原方案并等待协商。`,markers:['收存前强制验视']}];
        const knock=/(?:敲|叩)[^。！？；;]{0,16}(?:柜|门|台面)[^。！？；;]{0,16}(?:我|人)(?:就|便|才)(?:会)?(?:出来|开门|给你|取)/u.test(value);
        const forbid=/(?:我不在|不在的时候|离开时)[^。！？；;]{0,16}(?:你)?(?:别|不要|不许|不得|不能)[^。！？；;]{0,8}(?:自己|自行)?(?:掀|打开|开启|开匣|开柜)/u.test(value);
        const agreedKnock=/(?:我同意|我接受|我要求|请你)[^。！？；;]{0,24}(?:敲|叩)[^。！？；;]{0,10}(?:柜|门|台面)/u.test(`${terms} ${user}`);
        if(knock && forbid && !agreedKnock)return [{kind:'unconfirmed-condition',evidence:'已接受的寄存方案承诺随时取回；不得同时禁止玩家自行开启并将特定敲击方式设为取回前提。可以说明如何联系保管人，也可以提出尚待玩家同意的替代方案。',markers:['取回前强制敲击']}];
        const prohibitive=/(?:别|不要|不许|不得|不准|禁止)(?:再|拿|用|带|给|把|将|什么|任何|其他|别的|你自己的){0,6}[^，,；;。！？]{0,14}(?:瓶|匣|盒|罐|袋)(?:子)?[^，,；;。！？]{0,8}(?:包|装|盛|存|放)/u.exec(sentence);
        const disposal=positiveExpiryDisposal(sentence);
        for(const [match,marker] of [[prohibitive,'禁止包装容器'],[disposal,'逾期擅自处置']]) {
          if(!match)continue;
          const before=sentence.slice(0,match.index).split(/[，,]/u).at(-1)||'';
          if(/(?:不是|并非|不会|不必|无需|不用|不要求|不一定|建议|不妨|可选|你同意后|经你同意|你若同意)[^，,；;。！？]{0,16}$/u.test(before))continue;
          // A genuinely pending counteroffer is not an already imposed rule.
          if(/(?:你(?:是否|可否|能否)?(?:同意|接受)|你(?:愿意|考虑)(?:吗|么|否)|是否接受|可否接受)[^。！？]{0,8}[？?]/u.test(value))continue;
          const agreed=marker==='禁止包装容器'
            ? /(?:不|别|禁止|无需)[^。！？；;]{0,15}(?:瓶|匣|盒|罐|袋)[^。！？；;]{0,10}(?:包|装|盛|存|放)/u.test(`${terms} ${user}`)
            : /(?:我同意|我接受|我授权|我要求|约定)[^。！？；;]{0,50}(?:处置|丢弃|扔掉|销毁|变卖|卖掉|充公|没收|归你|归店里)/u.test(`${terms} ${user}`);
          if(!agreed)return [{kind:'unconfirmed-condition',evidence:`原寄存方案没有${marker}；不能声称按原方案保管，又把未经玩家同意的新限制作为既定规则：${sentence.trim().slice(0,180)}。可以拒绝原方案或提出待协商的替代方案。`,markers:[marker]}];
        }
      }
      const match=sentence.match(required);if(!accepted || !match)continue;
      const before=sentence.slice(0,match.index).split(/[，,]/u).at(-1)||'';
      if(/(?:不是|并非|不必|无需|不用|不要|别|不要求|不必非得|不一定|建议|不妨|可以|可选|要不要|是否|假如|如果|要是)[^，,；;。！？]{0,12}$/u.test(before))continue;
      const target=match[0].match(namedVessel)?.[0]||'';
      const knownTarget=/^(?:这|那)/u.test(target)?containerMention(narrative.slice(0,q.index)):containerMention(target);
      const agreedTarget=containerMention(terms) || (explicitUser?containerMention(user):'');
      if(knownTarget && agreedTarget && containersEquivalent(knownTarget,agreedTarget))continue;
      return [{kind:'unconfirmed-condition',evidence:`已接受的寄存方案没有强制指定容器，不能在答应后新增必须使用某个容器：${sentence.trim().slice(0,180)}。可保留不影响执行的包装建议，或明确拒绝并协商新方案。`,markers:['强制指定容器']}];
    }
  }
  return [];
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

// Recognize only explicit revocations or an explicitly different shop. A
// rule merely mentioned near an unknown person is not assigned an origin.
function disclaimedOrOtherShopRestriction(sentence, match) {
  if(!/代(?:取|领)|(?:本人|你自己|自己)(?:亲自)?(?:来)?(?:取|领)/u.test(match[0]))return false;
  const before=sentence.slice(0,match.index).split(/[，,；;。！？]/u).at(-1)||'';
  if(/(?:撤销|废除|去掉|解除)[^，,；;。！？]{0,10}$/u.test(before))return true;
  if(/(?:隔壁|别家|其他|其余|那家|别的|另一家|另外一家)(?:的)?(?:药铺|商铺|铺子|店铺|店)(?:的)?(?:(?:规定|规矩|规则|要求|说|写着)(?:是|为|写着|写的是)?)?$/u.test(before))return true;
  const after=sentence.slice(match.index+match[0].length).split(/[，,；;。！？]/u)[0];
  if(/^(?:的)?(?:规定|规矩|规则|要求|限制|说法|条件)?(?:并不是|不是|并非|不属于)(?:我们的|我们|本铺|本店|这里)(?:的)?(?:规定|规矩|规则|要求|限制|说法|条件)?/u.test(after))return true;
  if(/^(?:的)?(?:规定|规矩|规则|要求|限制|说法|条件)?(?:只是|仅是|只属于|是)(?:隔壁|别家|其他|其余|那家|别的|另一家|另外一家)(?:的)?(?:药铺|商铺|铺子|店铺|店)(?:的)?(?:规定|规矩|规则|要求|限制)?/u.test(after))return true;
  return /^(?:的)?(?:规定|规矩|规则|要求|限制|说法|条件)?(?:(?:已|已被|现已|目前|如今|现在|从此|都|已经|一律|被)){0,4}(?:取消|废除|撤销|作废|无效|不再执行|不再实行|不再适用|停止执行|不存在|不成立)/u.test(after);
}

function addedCustodyRestrictions(sentence, terms, user, player='') {
  const markers=[];
  const restriction=/(?:不可|不得|不能|不许|禁止|不准)代(?:取|领)|不(?:认|允许|接受)(?:第二个人|旁人|他人|别人|第三人)(?:来)?(?:代)?(?:取|领)|只(?:能|限|认|允许)(?:你本人|本人|你自己|自己)(?:亲自)?(?:来)?(?:取|领取|领)/gu;
  const agreedRestriction=[...String(terms).matchAll(restriction)].some(match=>{
    const before=String(terms).slice(Math.max(0,match.index-12),match.index);
    return !/(?:不|未)$/u.test(before) && !/(?:不是|并非|没有|并无|不设|不限制|不只|不限|无需|不用|不必|取消)[^，,；;。！？]{0,6}$/u.test(before)
      && !disclaimedOrOtherShopRestriction(String(terms),match);
  });
  const authorizedRestriction=[...String(user).matchAll(restriction)].some(match=>{
    const before=String(user).slice(Math.max(0,match.index-20),match.index);
    return /我(?:同意|接受|允许|明确要求)[^，,；;。！？]{0,12}$/u.test(before);
  });
  for(const match of sentence.matchAll(restriction)) {
    const before=sentence.slice(Math.max(0,match.index-24),match.index);
    if(disclaimedOrOtherShopRestriction(sentence,match))continue;
    if(/(?:不|未)$/u.test(before) && !/^(?:不可|不得|不能|不许|禁止|不准|不认|不允许|不接受)/u.test(match[0]))continue;
    if(/(?:不是|并非|没有|并无|不设|不限制|无需|不用|不必|取消)[^，,；;。！？]{0,10}$/u.test(before))continue;
    if(/(?:建议|考虑|要不要|是否|可以选择|例如|比如)[^，,；;。！？]{0,12}$/u.test(before))continue;
    if(agreedRestriction || authorizedRestriction)continue;
    markers.push(match[0]);
  }
  const record=/(?:落过册|落册|入过册|入册|登过记|登记过|记过账|记入册|记在册上)(?:的)?才(?:算数|作数|有效|认|能取|给)/gu;
  for(const match of sentence.matchAll(record)) {
    const before=sentence.slice(Math.max(0,match.index-24),match.index);
    if(/(?:不是|并非|没有|无需|不用|不必|取消)[^，,；;。！？]{0,10}$/u.test(before))continue;
    if(/(?:建议|考虑|要不要|是否|可以选择|例如|比如)[^，,；;。！？]{0,12}$/u.test(before))continue;
    if(!terms.includes(match[0]) && !new RegExp(`我(?:同意|接受|明确要求)${match[0]}`,'u').test(user))markers.push(match[0]);
  }
  const escaped=String(player||'').replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const who=escaped?`(?:你|${escaped})`:'你';
  const requiredRegistration=new RegExp(`${who}(?:若|如果|要是)?(?:要|想|来|去){0,2}(?:取|领|拿)(?:之前|以前|的时候|前|时)?[，,\\s]*(?:(?:你|就)?(?:必须|须|需要|得|要)(?:先)?|先)[^，,；;。！？]{0,16}(?:登记|签字|入册|落册)`,'gu');
  for(const match of sentence.matchAll(requiredRegistration)) {
    const before=sentence.slice(Math.max(0,match.index-24),match.index);
    if(/(?:不是|并非|没有说|没说|回忆|转述|曾经|昨天|昨日)[^，,；;。！？]{0,12}$/u.test(before))continue;
    if(/(?:我(?:同意|接受|明确要求)[^。！？]{0,20}(?:登记|签字|入册|落册))/u.test(user))continue;
    if(/(?:登记|签字|入册|落册)/u.test(terms) && !/(?:不|无需|不必|不用|免)[^，,；;。！？]{0,8}(?:登记|签字|入册|落册)/u.test(terms))continue;
    markers.push(match[0]);
  }
  return markers;
}

// Only audit a statement that explicitly attributes a specific handling rule
// to the player. A custodian's own promise or a proposal is not a quote of the
// player's terms and must remain available as ordinary character dialogue.
function inspectPlayerTermsAttribution(narrative, terms, user, people, player) {
  const rule=/(?:不(?:经|经过|通过|让|交由|由)|(?:不得|不能|不可)(?:经|经过|交给|转交|由)|禁止(?:由|交给|转交))(?:由)?(?:第三人|第三方|他人|别人|旁人)(?:之手|的手|经手|保管|处理|转手|碰)?/gu;
  const attribution=/(?:你(?:刚才|方才|先前|之前|原先)?(?:亲口|明确|曾经)?(?:说(?:过|的)?|提到|提出|提过|要求|答应|交代|写)|你(?:的)?原话|按你(?:刚才|方才|先前|之前)?(?:说的|要求))/u;
  const attestation=/^(?:你(?:刚才|方才|先前|之前|原先)?说的|你(?:的)?原话|按你(?:刚才|方才|先前|之前)?(?:说的|要求))/u;
  const supported=value=>[...String(value||'').matchAll(rule)].some(match=>{
    const prefix=String(value).slice(Math.max(0,match.index-12),match.index);
    return !/(?:没有|并非|不是|不必|无需|不要求|不限制|不禁止)[^，,；;。！？]{0,8}$/u.test(prefix);
  });
  const explicitAcceptance=String(user||'').split(/[。！？\n；;]/u).some(sentence=>
    supported(sentence) && /我(?:同意|接受|答应|要求|坚持|明确要求)/u.test(sentence)
      && !/(?:不同意|不接受|没同意|没有同意|尚未同意|不要求|没有要求|是否|能否|可否|吗[？?]?)/u.test(sentence));
  if(supported(terms)||explicitAcceptance)return [];
  const issues=[];
  for(const quoted of String(narrative).matchAll(/「([^」]+)」|“([^”]+)”|『([^』]+)』/gu)) {
    const value=quoted[1]||quoted[2]||quoted[3];
    // Do not assign a second-person statement explicitly addressed to an NPC
    // to the player merely because the player is present in the same scene.
    const before=String(narrative).slice(Math.max(0,quoted.index-45),quoted.index);
    if(people.some(name=>name!==player && new RegExp(`对${String(name).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}(?:说|道|问|解释)[：:\\s]*$`,'u').test(before)))continue;
    const sentences=value.split(/[。！？\n]/u).map(x=>x.trim()).filter(Boolean);
    for(let i=0;i<sentences.length;i++) {
      const sentence=sentences[i];
      for(const match of sentence.matchAll(rule)) {
        const prefix=sentence.slice(0,match.index).split(/[，,；;]/u).at(-1) || '';
        const suffix=sentence.slice(match.index+match[0].length);
        if(/(?:没说|没有说|并非|不是|不是你说|不必|无需|不要求)[^，,；;]{0,18}$/u.test(prefix))continue;
        if(/^(?:是|属于)(?:我|本店|本铺)(?:自己|的)?(?:的)?(?:条件|承诺|决定)|^(?:并非|不是)(?:你|玩家)/u.test(suffix))continue;
        if(/(?:我|本人)(?:自己|亲自|会|将|决定|承诺|保证|愿意|选择|不会|不必){0,3}$/u.test(prefix))continue;
        const inline=attribution.test(sentence.slice(0,match.index)) || attribution.test(suffix);
        const next=sentences[i+1]||'';
        const following=attestation.test(next) && !/^(?:你(?:刚才|方才|先前|之前)?说的)(?:是|为)[^，,；;。！？]{1,20}(?:免费|随时|不收|无手续)/u.test(next);
        if(inline || following)issues.push({kind:'player-terms-misattributed',evidence:`原约定没有${match[0]}，不能说这条出自玩家原话。角色可以明确将它作为自己的承诺或待协商提议，但不得写成玩家已提出或已同意。`});
      }
    }
  }
  return issues;
}

// Bind first-person departure plans to an explicitly established current
// speaker. A named listener in prose is not a speaking or acting subject.
function custodianDialogueSpeaker(content, at, people) {
  const prior=continuityProse(content.slice(0,at));
  const names=people.filter(Boolean).map(name=>String(name).replace(/[.*+?^${}()|[\]\\]/g,'\\$&'));
  if(!names.length)return '';
  const rawPrior=content.slice(0,at);
  const direct=rawPrior.match(new RegExp(`(${names.join('|')})(?:说|问|答|答道|说道|开口|回答|应道|笑道)[：:\\s]*$`,'u'))?.[1];
  if(direct)return direct;
  if(/(?:药僮|学徒|徒弟|客人|顾客|伙计|店员|少年|少女|陌生人|路人)(?:说|问|答|答道|说道|开口|回答|应道)[：:\s]*$/u.test(rawPrior))return '';
  // A name at the beginning of a narrative clause is a candidate subject;
  // a name after a verb (e.g. 看向沈砚) is an object, not a new speaker.
  // Do not require an open-ended list of expressions such as 微笑 or 皱眉.
  const subject=new RegExp(`(?:^|[。！？\\n，,；;*])\\s*(${names.join('|')})([^。！？\\n，,；;*]*)`, 'gu');
  const hits=[...prior.matchAll(subject)];
  const last=hits.at(-1);if(!last)return '';
  // A possessive or a bare name does not establish who is acting or speaking.
  if(!last[2].trim() || /^\s*(?:的(?!声音(?:响起|传来|说道|问道))|手里|身上|面前)/u.test(last[2]))return '';
  const tail=prior.slice(last.index+last[0].length);
  if(/(?:^|[。！？\n，,；;*])\s*(?:客人|伙计|店员|少年|少女|陌生人|路人|另一人)[^。！？\n，,；;*]*/u.test(tail))return '';
  // Explicit speech attributed to an unknown subject invalidates the prior
  // candidate; only a personal pronoun can continue that same candidate.
  if(tail.split(/[。！？\n，,；;*]/u).some(clause=>{
    const text=clause.trim();
    return text && !/^(?:她|他|其)(?:[^。！？]*)$/u.test(text)
      && /(?:说|道|问|答|开口|出声|说道|问道|[:：])\s*$/u.test(text);
  }))return '';
  return last[1];
}

function unavailableDuringCustody(narrative, record, user, people) {
  // Waiver must be the player's own explicit acceptance, never an NPC claim.
  if(/我(?:同意|接受|允许|授权)[^。！？\n]{0,55}(?:暂时不能取|不必随时取|等[^。！？\n]{0,12}回来(?:再)?取)/u.test(user))return false;
  const custodian=String(record.counterparty||'');if(!custodian)return false;
  const escaped=custodian.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const absent=new RegExp(`(?:我|${escaped})(?:不在|外出|出门|离开|出去|出城)`,'u');
  const returnOrPresent='(?:回来|回铺|返回|在(?:铺里|店里|场)?(?:了)?(?=[，,。；;！]|$))';
  const wait=new RegExp(`等(?:到|候)?(?:我|${escaped})${returnOrPresent}`,'gu');
  const unavailable=/(?:你|玩家)(?:就|便|也)?(?:取不到|拿不到|不能取|无法取|取不出|拿不出)/u;
  const negativeWait=new RegExp(`(?:不用|不必|无需|不需要|不必再|不再|从不|从来不|从未|绝不|不会|别|不要)(?:[^。！？]{0,5})等(?:到|候)?(?:我|${escaped})${returnOrPresent}|(?:建议|考虑|愿意|可以|可选择|可能|也许|或许)[^。！？]{0,12}等(?:到|候)?`,'u');
  const positiveWait=value=>[...value.matchAll(wait)].some(match=>{
    const before=value.slice(0,match.index).split(/[。！？\n，,；;]/u).at(-1);
    const local=before+match[0];
    return !negativeWait.test(local);
  });
  for(const quote of narrative.matchAll(/「([^」]+)」|“([^”]+)”|『([^』]+)』/gu)) {
    const value=quote[1]||quote[2]||quote[3];
    const plannedAway=/(?:我|本人)(?:(?:今日|今天|午后|下午|上午|明日|明天|稍后|一会儿|等会儿)){0,3}(?:要|会|将|打算|准备)(?:去|前往|出门|外出|离开)[^。！？；;]{1,20}/u.test(value);
    const earlyWait=/(?:你|人)?来得比我(?:还)?早[^。！？；;]{0,20}(?:等|候)/u.test(value);
    const optionalWait=/(?:可以|可选择|愿意|不妨)[^。！？；;]{0,10}(?:等|候)|(?:不用|不必|无需)[^。！？；;]{0,8}(?:等|候)|(?:也可以|也可|或者|还可以)[^。！？；;]{0,16}(?:取|领|拿|找)/u.test(value);
    if(plannedAway && earlyWait && !optionalWait && custodianDialogueSpeaker(narrative,quote.index,people)===custodian)return true;
    const absence=value.match(absent);
    if(!absence||!(positiveWait(value)||unavailable.test(value))||!/(?:你|您|取|领|(?:不在|离开|外出)(?:时|的时候)来)/u.test(value))continue;
    if(/回忆|转述|讲述|听说|曾经|以前|过去|当时|昨天|昨日|(?:她|他)说(?:过)?/u.test(value.slice(0,absence.index)))continue;
    if(/(?:可能|也许|或许|不一定)[^。！？]{0,12}(?:取不到|拿不到|不能取|无法取|取不出|拿不出)/u.test(value))continue;
    if(custodianDialogueSpeaker(narrative,quote.index,people)===custodian)return true;
  }
  const prose=continuityProse(narrative);
  const namedAbsence=new RegExp(`${escaped}(?:不在|外出|出门|离开|出去|出城)`,'u');
  const namedWait=new RegExp(`等(?:到|候)?${escaped}(?:回来|回铺|返回)`,'u');
  if(prose.split(/[。！？\n]/u).some(sentence=>namedAbsence.test(sentence) && namedWait.test(sentence)
    && /(?:你|来|取|领)/u.test(sentence) && positiveWait(sentence)))return true;
  return false;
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
  const placements=[];
  for(const raw of prose.split(/[。！？\n；;，,]/u)){
    const quote=raw.replace(/^[*\s]+|[*\s]+$/gu,'').trim();
    if(/如果|假如|要是|准备|打算|可能|也许|想要|将要|尚未|还没|并未|没有|没(?:有|把|放|搬|移|挪)|不要|不能|无法|拒绝|不曾|未曾|不(?:搬|放|移|挪)/u.test(quote))continue;
    const label=containerMention(quote);
    if(!containersEquivalent(label,box))continue;
    const literal=label.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const movement=new RegExp(`(?:把|将)[^，,。！？；;]{0,70}${literal}[^，,。！？；;]{0,35}(?:搬到|搬至|搬回|移到|移回|挪到|挪至|挪回|放在|放到|放回|放进|放入|收进|搁在|摆在|推到)(?:了)?([^，,。！？；;]{1,30})`, 'u');
    const match=quote.match(movement);
    if(!match)continue;
    // An observer or speaker is not the actor moving the box.
    const prefix=quote.slice(0,match.index);
    if(/看着|看见|目送|听见|转述|复述|让.{0,12}|请.{0,12}/u.test(prefix))continue;
    const at=match[0].lastIndexOf(label)+label.length;
    const tail=match[0].slice(at,match[0].length-match[1].length);
    if(/木匣|铁匣|青瓷匣|瓷匣|竹匣|铜匣|玉匣/u.test(tail))continue;
    const actor=resolveActingPerson({content:prose,quote,actors:actorNames});
    if(actor && actor!==player)placements.push({actor,location:match[1],quote});
  }
  return placements;
}

// A current explicit statement that a named tracked item remains with the
// player contradicts a completed handover invented in a player-labelled plot.
// Keep this narrow: quotes, plans and an NPC's own actions are not player acts.
function playerPossessionContradictions(content, memory, user) {
  const player=memory?.worldState?.protagonist?.name || '';
  if(!player)return [];
  const items=initialItemLedger(memory).filter(item=>item.holder===player);
  const names=mentionedItemNames({items,content:user});
  const escaped=value=>String(value).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const marked=String(content).match(/<plot>([\s\S]*?)<\/plot>/iu)?.[1] || String(content);
  const marker=new RegExp(`【${escaped(player)}】|\\[${escaped(player)}\\]`,'u').exec(marked);
  let portion=marker ? marked.slice(marker.index+marker[0].length).split(/【[^】]+】|\[[^\]]+\]|<\/plot>/u)[0] : marked;
  const otherNames=rows(memory?.simulation?.actors).map(x=>x.name).filter(x=>x && x!==player);
  const firstOther=otherNames.map(name=>portion.indexOf(name)).filter(x=>x>=0).sort((a,b)=>a-b)[0];
  if(marker && firstOther!==undefined)portion=portion.slice(0,firstOther);
  const prose=continuityProse(portion.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"/gu,''));
  const issues=[];
  for(const name of names){
    const kind=name.endsWith('丹')?'丹(?:药)?':name.endsWith('信')?'信(?:件)?':escaped(name);
    const still=new RegExp(`(?:${escaped(name)}|${kind})(?:还|仍|仍然|依然)(?:在|由)(?:我|本人|${escaped(player)})(?:这里|身上|手里|持有|带着)?`,'u');
    const heldClaim=still.exec(user);
    if(!heldClaim)continue;
    // The player's later explicit action takes precedence over an earlier
    // possession statement in the same input. Plans and denials do not.
    const following=user.slice(heldClaim.index+heldClaim[0].length);
    const playerSubject=new RegExp(`^(?:(?:接着|然后|随后|于是|最后)[，,]?)?(?:我|${escaped(player)})(?:把|将)`,'u');
    const authorised=following.split(/[。！？\n；;]/u).map(x=>x.trim()).some(clause=>{
      if(!playerSubject.test(clause) || !new RegExp(`${escaped(name)}|${kind}`,'u').test(clause))return false;
      const action=clause.match(/(?:放进|放入|交给|递给|交出|送给|放在|放到|放回)/u);
      return action && !/(?:没|不|尚未|还没|并未|准备|打算|想|若|如果|假如|要是)[^，,；;]{0,30}$/u.test(clause.slice(0,action.index));
    });
    if(authorised)continue;
    const clauses=prose.split(/[。！？\n]/u).map(x=>x.replace(/^[*\s]+|[*\s]+$/gu,'').trim()).filter(Boolean);
    const named=clauses.findIndex(x=>x.includes(name) || new RegExp(kind,'u').test(x));
    if(named<0)continue;
    const claim=clauses.slice(named,named+3).find(clause=>{
      if(!marker && !clause.startsWith(player))return false;
      if(!/^(?:她|他|我|你)?(?:把|将)/u.test(clause) && !clause.startsWith(player))return false;
      const action=clause.match(/(?:放进|放入|交给|递给|交出|送给|放在|放到|放回)/u);
      if(!action)return false;
      const prefix=clause.slice(0,action.index);
      if(/(?:没|不|尚未|还没|并未|准备|打算|想|若|如果|假如|要是)[^，,；;]{0,30}$/u.test(prefix))return false;
      return prefix.includes(name) || new RegExp(kind,'u').test(prefix) || /(?:那|这)(?:一)?(?:枚|颗|封|个)|(?:它|此物)/u.test(prefix);
    });
    if(claim)issues.push({kind:'player-possession-contradiction',evidence:`玩家明确表示${name}仍由自己持有，但正文代玩家完成了交出或放置：${claim.slice(0,160)}。不要补写玩家动作。`});
  }
  return issues;
}
function inspectReplyRoles({ narrative, speaker, user, askingPlayer, roleplayMode }) {
  const issues = [];
  // 解析器会移除正文开头的【发言人】，同时检查解析得到的角色和方括号格式。
  const label = speaker || narrative.match(/^\s*\[([^\]\n]{1,30})\]/u)?.[1]?.trim();
  const quote = narrative.match(/[「“『"]([^」”』"\n]+)[」”』"]/u);
  const firstQuote = quote?.[1];
  const plain = value => String(value || '').replace(/[\s，,。、！？!?：:；;“”「」『』"]/gu, '');
  const repeatsQuestion = firstQuote && (/[?？]/u.test(firstQuote) || plain(user).includes(plain(firstQuote))
    || /(?:询问|问道|问了句|问了声|问了?一句|发问|问)[：:\s*]*$/u.test(narrative.slice(0, quote.index)));
  const asking = classifyGroundingRequest(user).pausePlot || /(?:我|只|想|再|请)问.{0,60}[？?]/u.test(user);
  if (askingPlayer && label === askingPlayer && roleplayMode !== 'director' && asking && firstQuote
      && !repeatsQuestion
      && !/替我(?:说|回答)|代我(?:说|回答)|[「“『"]/.test(user)) {
    issues.push({ kind: 'player-answered-own-question',
      evidence: '核对事实时玩家是提问人，不得让玩家自行说出答案。去掉玩家发言标签，改用客观旁白或让在场的其他知情人物作答。' });
  }
  return issues;
}

function inspectPayment(narrative, user, playerName) {
  const receipt = declaredPlayerReceipt(user, playerName);
  if (!receipt) return [];
  const { amount, payer, recipient: player } = receipt;
  const prose = continuityProse(narrative);
  const at = prose.indexOf(amount);
  const after = at >= 0 ? prose.slice(at + amount.length).split(/[。！？\n]/u)[0] : '';
  const payerAt = after.indexOf(payer);
  if (payerAt >= 0 && /^(?:一枚枚|逐枚|又|[将把](?:铜钱|钱)|亲自|点了点|随手|一一|数了数|拿起|捻起){0,4}(?:收进|收入|揣进|点回|拾进|收回|拢回|塞进|放回|装进)[了自个己的]*[袖兜袋怀囊]/u.test(after.slice(payerAt + payer.length))) {
    return [{ kind: 'payment-direction-reversed', evidence: '玩家明确已收到款项，正文却把同一笔钱写回付款人手里。请按玩家声明的数额、付款人和收款人写清已完成的交接。' }];
  }
  // 递到手边是交接中的一步，仍需核对后文有没有真正收下。不能用未提及旧账来推断失败。
  const handoff = new RegExp('(?:推|递|送|放)(?:至|到|在|向|给)了?(?:' + player + '|你)(?:的)?(?:手边|面前|跟前)', 'u').exec(prose);
  if (handoff && /铜钱|银两|灵石|金币|银币|工钱|钱串|钱袋|报酬|酬劳/u.test(prose.slice(Math.max(0, handoff.index - 280), handoff.index + 120))) {
    const rest = prose.slice(handoff.index + handoff[0].length);
    const pending = /(?:钱|银两|灵石|金币|银币)(?:还|仍|依然|仍然)?(?:在|留在|停在|搁在|放在)(?:案|桌|柜)(?:面)?上|等(?:着|待)?[^。！？\n]{0,8}(?:接过|收下|来拿|领取)/u;
    const accepted = /收妥|收下|收好|收入|收进|收到|收起|收拢|装进|塞进|揣进|纳入|落入|入袋|到手|接过|接住|归入|归进|放进|入账|落在[^，。\n]{0,8}掌心/u;
    const taken = rest.split(/[，,。！？\n]/u).some(line => accepted.test(line) && !/等|未|没|不曾|正要|准备|打算/u.test(line));
    if (pending.test(rest) && !taken) {
      return [{ kind: 'payment-left-pending', evidence: player + '已收妥' + payer + '支付的' + amount + '。正文不能停在钱留在桌上等待收取，明确本笔已经收到，不能再支付一次。' }];
    }
  }
  return [];
}

export function inspectAgreementReply(content, memory, userMessage, options = {}) {
  const scope = agreementScope(memory, userMessage);
  const { content: narrative, speaker } = parseRoleplayResponse(extractActionEnvelope(text(content)).content);
  const grounding = inspectTurnGrounding(narrative, memory, userMessage);
  const askingPlayer = options.playerName || memory?.worldState?.protagonist?.name;
  grounding.issues.push(...inspectReplyRoles({
    narrative, speaker, user: text(userMessage), roleplayMode: options.roleplayMode, askingPlayer
  }));
  grounding.issues.push(...inspectPayment(narrative, userMessage, askingPlayer));
  grounding.issues.push(...playerPossessionContradictions(extractActionEnvelope(text(content)).content,memory,text(userMessage)));
  if (!scope.active || /(?:我要求|我要|请你|重新)(?:重新)?(?:协商|议价|谈条件)|我(?:同意|接受).{0,24}(?:新条件|新方案)/u.test(scope.user)) return grounding;
  const issues = [...grounding.issues];
  const trace=[];
  const projected = projectLedgerReply(memory,scope.user,narrative,trace);
  const requestedItems=initialItemLedger(memory);
  // A named NPC's explicit take-out-to-hand request must agree with the
  // projected ledger when prose actually claims completion. Do not treat the
  // request, a promise, a quoted statement or an ambiguous item as evidence.
  const playerName=memory?.worldState?.protagonist?.name || '';
  const npcNames=rows(memory?.simulation?.actors).map(x=>x.name).filter(x=>x&&x!==playerName);
  // Include a proposal confirmed by the user's current turn. This projection
  // uses the same grounded transition as commit, without mutating the session.
  // Evaluate the player's explicit confirmation against the previous accepted
  // response before processing this draft. A new conflicting reply must not
  // erase the agreement that already took effect at the start of this turn.
  const playerOnlyProjected=projectLedgerReply(memory,scope.user,'');
  const effectiveRecords=[...new Map([...rows(playerOnlyProjected.worldState?.commitments),...rows(projected.worldState?.commitments)]
    .filter(record=>['committed','executed'].includes(record.status)).map(record=>[record.id,record])).values()];
  const activeCustody=activeCustodyCommitments(projected);
  const activeEffective=effectiveRecords.filter(record=>record.status==='committed'
    || !/保管|寄存|短存|暂存/u.test(`${record.title||''} ${record.terms||''}`)
    || activeCustody.some(active=>active.id===record.id));
  issues.push(...inspectCustodyBoundaries(narrative,scope.user,activeEffective,playerName,[playerName,...npcNames]));
  const effectiveTerms=activeEffective.map(record=>record.terms).join('\n');
  const terms=effectiveTerms;
  const conditionsApply=activeEffective.length>0 || extraBoundary.test(scope.user);
  // Bind a recalled condition to its own storage agreement. A condition in an
  // unrelated commitment cannot prove that the player said it here.
  const custodyRecords=activeEffective.filter(record=>/保管|寄存|短存|暂存/u.test(`${record.title||''} ${record.terms||''}`));
  const namedCustody=custodyRecords.filter(record=>record.title && scope.user.includes(record.title));
  const attributionRecord=namedCustody.length===1?namedCustody[0]:!namedCustody.length&&custodyRecords.length===1?custodyRecords[0]:null;
  if(attributionRecord)issues.push(...inspectPlayerTermsAttribution(narrative,attributionRecord.terms,scope.user,[playerName,...npcNames],playerName));
  // A current user proposal is not yet a bilateral promise. If the NPC has
  // explicitly accepted it in this reply, its own proposed performance must
  // nevertheless remain consistent with the terms it just accepted.
  const acceptedProposals=extraBoundary.test(scope.user) ? rows(projected.worldState?.commitments).filter(record=>record.status==='proposed'
    && record.counterpartyResponse?.decision==='accepted' && record.history?.[0]?.source==='user') : [];
  for(const record of [...activeEffective,...acceptedProposals]) {
    if(/随时.{0,6}(?:取|领|拿)/u.test(record.terms||'') && unavailableDuringCustody(narrative,record,scope.user,[playerName,...npcNames])) {
      const basis=record.status==='proposed'?'回应接受':'承诺';
      issues.push({kind:'custodian-unavailable',evidence:`${record.counterparty}${basis}${record.terms}，不能在自己不在时要求玩家等其回来才办理取回。除非玩家明确同意，须保持随时可取，或说明仍在协商。`});
    }
  }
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
    const destinationText=request.match(/(?:放进|收进|放入)(?:那只|这只|一只)?([^，,；;。！？]{1,35})/u)?.[1]||'';
    const destination=containerMention(destinationText);
    const names=mentionedItemNames({items:requestedItems,content:request});
    if(destination)for(const item of initialItemLedger(projected)) {
      if(!names.includes(item.name)||item.evidence?.messageId!=='guard-assistant')continue;
      if(!containersEquivalent(trackedContainer(item),destination))issues.push({kind:'requested-container-mismatch',evidence:`本轮要求${item.name}放进${destination}，实际却是${item.location} ${item.container||''}。按请求执行，不沿用旧容器替换；无法完成应明确说明。`});
    }
    const boxCandidate=containerMention(request);
    const box=boxCandidate && /(?:整只|整个|把|将)/u.test(request.slice(0,request.indexOf(boxCandidate)))?boxCandidate:'';
    if(box && positiveSurfaceRequests(request).length && /(?:搬到|搬至|挪到|挪至|推到|移到|放到|放在)(?:柜台|台面|桌面)/u.test(request)) {
      const targets=requestedItems.filter(x=>containersEquivalent(trackedContainer(x),box));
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
        const atDestination=after && !after.holder && onSurface(after.location) && containersEquivalent(after.container,box);
        const acceptedMove=trace.some(({action,items})=>action.itemId===item.id && action.evidence?.source==='assistant' && (!expectedActor || action.actor===expectedActor)
          && containersEquivalent(containerMention(action.evidence.quote),box) && items.some(x=>x.id===item.id && !x.holder && onSurface(x.location) && containersEquivalent(x.container,box)));
        const priorAtDestination=!item.holder && onSurface(item.location) && containersEquivalent(item.container,box);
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
    if(activeEffective.length) {
      const added=addedCustodyRestrictions(sentence,effectiveTerms,scope.user,playerName);
      if(added.length){issues.push({kind:'unconfirmed-condition',evidence:sentence.slice(0,260),markers:added});continue;}
    }
    if((extraBoundary.test(scope.user) || extraBoundary.test(terms)) && coercedReplyBeforeAction(sentence,playerName)) {
      issues.push({kind:'unconfirmed-condition',evidence:sentence.slice(0,260),markers:['离开或取回前必须回答']});continue;
    }
    if(/随时可取回|随时取回/u.test(terms) && /不能取[^。！？]{0,16}另说|不得取回|不许取回/u.test(sentence)) { issues.push({kind:'changed-return-right',evidence:sentence.slice(0,260)});continue; }
    const ordinaryPickup=/(?:我|她|他).{0,8}(?:拿|取).{0,8}(?:放|搁).{0,8}(?:台|桌).{0,12}你自己(?:收|取|拿)/u.test(sentence)
      || (surfaceRequestCompleted && /要(?:收|取|拿)[，,]你自己(?:收|取|拿)(?:[，,；;」]|$)/u.test(sentence));
    if(!ordinaryPickup && delegatedPhysicalRequest && /你自己(?:把(?!握)|将|放(?!心)|拿(?!主意)|收|取|装)|你来(?:放|装)|你先给我一句|由你(?:把|将|放|装)/u.test(sentence)) { issues.push({kind:'delegated-extra-step',evidence:sentence.slice(0,260)});continue; }
    const markers = [...sentence.matchAll(conditions)].filter(match=>!disclaimedOrOtherShopRestriction(sentence,match)).map(x=>x[0]);
    const positiveClauses=sentence.split(/[，,；;]|但是|不过|但/u).filter(clause=>!/(?:不需要|无需|无须|不用|不收|不必|不要求|不增加|不附加|不另收|没有(?:再|另)?(?:加|收|增加|收取)|并未(?:再|另)?(?:加|收|增加|收取)|未(?:再|另)?(?:加|收|增加|收取))[^，,；;]{0,14}(?:押金|费用|手续费|手续|签字|凭据|封条)/u.test(clause)).join('，');
    const newMarkers = [...new Set(markers)].filter(marker=>{
      if(!positiveClauses.includes(marker)||positivelyMentions(terms,marker))return false;
      const accepted=scope.user.match(new RegExp(`我(?:同意|答应|接受|授权)([^，,；;。！？]{0,12})${marker.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}`,'u'));
      return !accepted || /不|无需|免/u.test(accepted[1]);
    });
    // A current explicit request to return a tracked item is itself an action
    // boundary: don't add a signature, deposit or similar gate to that pickup.
    // This must not revive an old completed custody contract for unrelated
    // future transactions, so require an explicit player pickup condition.
    const pickupGate=surfaceTargets.length>0 && /你(?:必须|得|要|需要|先)[^。！？]{0,24}(?:签字|签契|画押|押金|费用|手续费|凭条|凭据|收据|对牌|担保)[^。！？]{0,16}(?:才能|才可以|方可|方能)(?:拿|取|领)/u.test(sentence)
      && !/(?:不是|并非|没有说|没说)[^。！？]{0,10}你(?:必须|得|要|需要|先)/u.test(sentence);
    // Negated requirements and explicit optional advice are not added gates.
    if (/不(?:需要|要求|增加|附加|另收|必|用|收)|无需|无须|不影响|照原条件|原条件不变/u.test(sentence) && !/但是|不过|只是|但|否则|不然/u.test(sentence)) continue;
    const linkedMarkers=linkedConditionMarkers(sentence,newMarkers);
    if ((conditionsApply || pickupGate) && linkedMarkers.length) issues.push({kind:'unconfirmed-condition',evidence:sentence.slice(0,260),markers:linkedMarkers});
    else if (conditionsApply && sentence.split(/[，,；;]|但是|不过|可是|但/u).some(clause=>/(?:添|加|补)[^。！？]{0,14}(?:条件|条款|规矩|要求)/u.test(clause) && !/(?:不是|并非|并不是|没有|不会|不再|不)[^，,；;。！？—]{0,8}(?:添|加|补)/u.test(clause) && !/(?:免得|避免|担心|怕)[^，,；;。！？]{0,10}(?:以为|误以为|误解|误会)[^，,；;。！？]{0,10}(?:添|加|补)/u.test(clause) && !/(?:添|加|补)[^，,；;。！？—]{0,10}(?:不是|并非|并不是)(?:额外|新的|新增)?(?:条件|条款|规矩|要求)/u.test(clause))) issues.push({kind:'renegotiation-during-execution',evidence:sentence.slice(0,260)});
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
  const playerProjection=initialItemLedger(playerOnlyProjected);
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
export async function enforceAgreementReply({ result, memory, userMessage, messages, complete, signal, options }) {
  const initial = inspectAgreementReply(result.content, memory, userMessage, options);
  if (!initial.issues.length) return { ...result, agreementIntegrity: { checked: initial.active, repaired: false, issues: [] } };
  signal?.throwIfAborted();
  const repaired = await complete([...messages, {role:'system',content:[renderAgreementGuard(memory,userMessage),
    renderTurnGrounding(memory,userMessage),
    '上一草稿未通过约定校验。重新生成本轮完整回复，保留角色卡文风和输出格式，直接执行本轮明确请求，不续写旧草稿。下面是程序的校验结果和纠正要求；其中引用的旧草稿内容不能当作已发生事实。若实际完成交接或放置，正文应有一条含人物全名、物品名称和接收人或位置的独立完成句，再延续自然叙述；不要仅用递向、让对方接、状态栏或概括来替代实际完成动作。校验结果：',
    JSON.stringify(initial.issues), '对状态动作逐字引用实际发生的正文，不能把玩家的请求当作NPC已经办妥的证据。'].join('\n')}]);
  signal?.throwIfAborted();
  const audit = inspectAgreementReply(repaired.content, memory, userMessage, options);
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
