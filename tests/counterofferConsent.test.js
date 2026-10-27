import test from 'node:test';
import assert from 'node:assert/strict';
import {ensureSimulationMemory} from '../server/simulation/npcSimulation.js';
import {groundTurnLedgerEnvelope} from '../server/simulation/groundedLedger.js';
import {adjudicateActionEnvelope} from '../server/simulation/worldStateArbiter.js';
import {attributedQuotes,counterpartyCabinetOffers,counterpartyDisputeOffers,counterpartyDisclosureOffers,counterpartyEnumeratedOffers,counterpartySelfStoreOffers,counterpartySelfPlacementOffers,counterpartyInspectionOffers,counterpartyRetrievalOffers,counterpartyResponse} from '../server/simulation/commitmentDialogue.js';

const base=()=>ensureSimulationMemory({worldState:{location:'药铺',protagonist:{name:'闻雪照',inventory:['养魂丹']}},simulation:{actors:[{id:'su',name:'苏月白',location:'药铺',status:'在场'},{id:'lin',name:'林青',location:'药铺',status:'在场'}]}});
function turn(memory,n,user,assistant){const context={userMessage:{id:`u${n}`,content:user},assistantMessage:{id:`a${n}`,content:assistant}};const envelope=groundTurnLedgerEnvelope(memory,null,context);return envelope?adjudicateActionEnvelope({memory,envelope,evidenceContext:context}).memory:memory;}
const first='苏月白说：「原短存我不接。」她指向柜子。「这格柜空着，地方我让给你，从现在起到午前。丹你自己放进去，钥匙你自己收着，不收费。」';
test('a reported yes-or-no question is not an NPC refusal of the present proposal',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 for(const content of ['苏月白说：「有人问我收不收养魂丹。」','苏月白说：「客人问我接不接这枚丹。」','苏月白说：「我不问别人收不收丹。」'])assert.notEqual(counterpartyResponse({...opts,content})?.decision,'declined',content);
 for(const content of ['苏月白说：「有人问我收不收丹，但我不收这枚丹。」','苏月白说：「我不收这枚丹，问我收不收都一样。」'])assert.equal(counterpartyResponse({...opts,content})?.decision,'declined',content);
 for(const content of ['苏月白说：「你要存，我照你说的存。」','苏月白说：「你要寄，我按原条件保管。」'])assert.equal(counterpartyResponse({...opts,content})?.decision,'accepted',content);
 for(const content of ['苏月白问：「你要存，我照你说的存？」','苏月白说：「你要存，我不能照你说的存。」','苏月白说：「你要存，我照你说的存，但你必须先交押金。」','林青说：「你要存，我照你说的存。」'])assert.notEqual(counterpartyResponse({...opts,content})?.decision,'accepted',content);
 assert.notEqual(counterpartyResponse({...opts,allowShort:false,content:'苏月白说：「你要存，我照你说的存。」'})?.decision,'accepted');
});
test('a same-speaker restatement followed by an unqualified conclusion is preserved',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 const prefix='苏月白说：「免费，保管到今日酉时，你随时来取，不收手续，不留押。」她把条件复述回来。';
 for(const suffix of ['「就这样，没有别的。」','「那就这样。」']){const response=counterpartyResponse({...opts,content:prefix+suffix});assert.equal(response?.decision,'accepted',suffix);assert.equal(response.quote,suffix);}
 for(const suffix of ['「就这样，没有别的？」','「不能就这样。」','「就这样，但你必须先交押金。」','林青说：「就这样，没有别的。」'])assert.notEqual(counterpartyResponse({...opts,content:prefix+suffix})?.decision,'accepted',suffix);
 assert.notEqual(counterpartyResponse({...opts,allowShort:false,content:prefix+'「就这样，没有别的。」'})?.decision,'accepted');
 assert.notEqual(counterpartyResponse({...opts,content:prefix+'林青说：「我不清楚。」苏月白说：「就这样，没有别的。」'})?.decision,'accepted');
 const user='我想商量短存：短存条件是免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。请苏月白回应。';
 let m=turn(base(),1,user,prefix+'「就这样，没有别的。」');assert.equal(m.worldState.commitments[0].status,'proposed');assert.equal(m.worldState.commitments[0].counterpartyResponse.quote,'「就这样，没有别的。」');
 m=turn(m,2,'我同意短存，免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。','苏月白点头。');assert.equal(m.worldState.commitments[0].status,'committed');
});
test('a short numbered assent and later inspection both retain exact evidence',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 for(const content of ['苏月白说：「你这三条我应。」','苏月白说：「你说的三项，我应。」'])assert.equal(counterpartyResponse({...opts,content})?.decision,'accepted',content);
 for(const content of ['苏月白说：「你这三条我不应。」','苏月白说：「你这三条我应先考虑。」','苏月白问：「你这三条我应？」','苏月白说：「假如你这三条我应。」','林青说：「你这三条我应。」'])assert.notEqual(counterpartyResponse({...opts,content})?.decision,'accepted',content);
 assert.notEqual(counterpartyResponse({...opts,allowShort:false,content:'苏月白说：「你这三条我应。」'})?.decision,'accepted');
 const user='我想商量短存：短存条件是免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。请苏月白回应。';
 const reply='苏月白说：「你这三条我应。」她说：「放进去前我得先看一眼丹。」';let m=turn(base(),1,user,reply),c=m.worldState.commitments[0];assert.equal(c.status,'proposed');assert.equal(c.counterpartyResponse.decision,'uncertain');assert.ok(c.counterpartyResponse.quote.includes('你这三条我应'));assert.ok(c.counterpartyResponse.observations.some(o=>o.kind==='inspection'&&o.quote.includes('看一眼丹')));
 m=turn(m,2,'我同意短存，免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。','苏月白沉默。');assert.equal(m.worldState.commitments[0].status,'proposed');
 m=turn(m,3,'请确认原条件。','苏月白说：「我同意原条件，不必验看。」');assert.equal(m.worldState.commitments[0].status,'committed');
});
test('a mandatory glance at the item is retained as an uncertain inspection, not agreement',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 const reply='苏月白说：「不过我得瞧一眼成色。」她摆了摆手：「养魂丹过了我的手，瞧完了，该怎么存还怎么存。」';
 const r=counterpartyResponse({...opts,content:reply});assert.equal(r.decision,'uncertain');assert.equal(r.observations[0].kind,'inspection');assert.equal(r.observations[0].quote,'「不过我得瞧一眼成色。」');assert.ok(r.observations[0].contextQuote.includes('养魂丹'));
 const user='我想商量短存：短存条件是免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。请苏月白回应。';
 let m=turn(base(),1,user,reply);assert.equal(m.worldState.commitments[0].status,'proposed');assert.deepEqual(m.worldState.commitments[0].counterpartyResponse.observations,r.observations);
 m=turn(m,2,'我同意短存，免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。','苏月白沉默。');assert.equal(m.worldState.commitments[0].status,'proposed');
 m=turn(m,3,'请确认原条件。','苏月白说：「我同意原条件，不必验看。」');assert.equal(m.worldState.commitments[0].status,'committed');
 for(const content of ['苏月白说：「我不必瞧一眼丹。」','苏月白说：「若你愿意，我想瞧一眼丹。」','苏月白说：「我得瞧一眼天气。」','林青说：「我得瞧一眼丹。」','苏月白说：「我得瞧一眼丹？」','苏月白说：「我得瞧一眼丹。」她又说：「不用瞧了。」'])assert.notEqual(counterpartyResponse({...opts,content})?.observations?.some(x=>x.kind==='inspection'),true,content);
});
test('a conditional acceptance preserves a prior restriction on delegated retrieval',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 const reply='苏月白说：「第二，我不代谁领，也不替你转交。你要取，自己站在这里取。」她接着说：「除此之外，你说的那三条，我应了。」';
 const response=counterpartyResponse({...opts,content:reply});assert.equal(response.decision,'uncertain');assert.ok(response.observations.some(o=>o.kind==='retrieval-delegation-restriction' && o.quote.includes('我不代谁领')));
 const user='我想商量短存：短存条件是免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。请苏月白回应。';
 let m=turn(base(),1,user,reply);assert.equal(m.worldState.commitments[0].status,'proposed');assert.equal(m.worldState.commitments[0].counterpartyResponse.decision,'uncertain');
 m=turn(m,2,'我同意短存，免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。','苏月白沉默。');assert.equal(m.worldState.commitments[0].status,'proposed');
 m=turn(m,3,'请确认原条件。','苏月白说：「我同意原条件，不限制代领。」');assert.equal(m.worldState.commitments[0].status,'committed');
 for(const text of ['苏月白说：「我不代谁领，也不替你转交。」','苏月白说：「你可以让别人代领。」','苏月白说：「不限制代领。」','苏月白说：「如果你只自己取，我便不代领。」','林青说：「不允许别人代领。」','苏月白问：「不允许别人代领吗？」','苏月白说：「不允许别人代领。」她又说：「我取消限制，可以让别人代领。」'])assert.notEqual(counterpartyResponse({...opts,content:text})?.observations?.some(o=>o.kind==='retrieval-delegation-restriction'),true,text);
 assert.notEqual(counterpartyResponse({...opts,terms:'保管养魂丹到酉时，仅限本人亲自取回',content:'苏月白说：「只能本人取。」'})?.observations?.some(o=>o.kind==='retrieval-delegation-restriction'),true);
});
test('declining a third-party debt is not declining custody, while a retrieval call stays uncertain',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 const reply='苏月白说：「你什么时候来，我什么时候还。哪怕我在里间煎着药，你唤一声，我出来。」她补充：「若有人拿了旧账上门来认它——那桩事我不接。我不担保这丹的来路。」';
 const r=counterpartyResponse({...opts,content:reply});assert.notEqual(r?.decision,'declined');assert.equal(r?.decision,'uncertain');assert.ok(r.observations.some(o=>o.kind==='retrieval-notification'&&o.quote.includes('你唤一声')));
 const user='我想商量短存：短存条件是免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。请苏月白回应。';
 let m=turn(base(),1,user,reply);assert.equal(m.worldState.commitments[0].status,'proposed');assert.equal(m.worldState.commitments[0].counterpartyResponse.decision,'uncertain');
 m=turn(m,2,'我同意短存，免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。','苏月白沉默。');assert.equal(m.worldState.commitments[0].status,'proposed');
 m=turn(m,3,'请确认原条件。','苏月白说：「我同意原条件，不必唤我。」');assert.equal(m.worldState.commitments[0].status,'committed');
 for(const text of ['苏月白说：「旧账那桩事我不接，但这桩短存我不接。」','苏月白说：「旧账那桩事我不接。我不接这桩短存。」','苏月白说：「那桩短存我不接。」'])assert.equal(counterpartyResponse({...opts,content:text})?.decision,'declined',text);
 for(const text of ['苏月白说：「你什么时候来，我什么时候还。你不必唤我一声，我自己出来。」','林青说：「你什么时候来，我什么时候还。你唤一声，我出来。」','苏月白说：「你什么时候来，我什么时候还。你唤一声，我出来吗？」'])assert.notEqual(counterpartyResponse({...opts,content:text})?.observations?.some(o=>o.kind==='retrieval-notification'),true,text);
});
test('a conditional closure is retained as a plan for clarification, not an event or consent',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 const closure='「养魂丹的丹气会招东西。这屋里若真来了不该来的，我熄灯、闭门，用镇坛法把那股气封回去。」';
 const reply=`苏月白说：「我应下原条件。」她接着说：${closure}`;const result=counterpartyResponse({...opts,content:reply});assert.equal(result?.decision,'uncertain');assert.ok(result.observations.some(o=>o.kind==='conditional-pickup-access'&&o.quote===closure));
 const user='我想商量短存：短存条件是免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。请苏月白回应。';
 let m=turn(base(),1,user,reply);assert.equal(m.worldState.commitments[0].status,'proposed');assert.equal(m.worldState.commitments[0].counterpartyResponse.decision,'uncertain');assert.equal(m.simulation.actors.find(a=>a.name==='苏月白').location,'药铺');
 m=turn(m,2,'我同意短存，免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。','苏月白沉默。');assert.equal(m.worldState.commitments[0].status,'proposed');assert.ok(m.worldState.commitments[0].counterpartyResponse.observations.some(o=>o.quote===closure));
 m=turn(m,3,'请确认原条件，特殊情况时也能取回。','苏月白说：「我同意原条件，随时可以取回。」');assert.equal(m.worldState.commitments[0].status,'committed');
 for(const text of ['苏月白说：「这屋里若来了人，我不会闭门。」','苏月白说：「这屋里若来了人，我闭门，但闭门期间你可以取回。」','苏月白问：「这屋里若来了人，我闭门吗？」','林青说：「这屋里若来了人，我闭门。」','苏月白说：「隔壁屋若来了人，我闭门。」','苏月白说：「昨天这屋里若来了人，我闭门。」'])assert.notEqual(counterpartyResponse({...opts,content:text})?.observations?.some(o=>o.kind==='conditional-pickup-access'),true,text);
});
test('a question that must be clarified before storage remains pending with its literal wording',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 const quote='「只一件，我得问清了再放。你把丹留在这儿，是怕自己带着它出事，还是怕别人知道你带着它？」';
 const reply=`苏月白说：「我同意原条件。」她又说：${quote}`;const r=counterpartyResponse({...opts,content:reply});assert.equal(r?.decision,'uncertain');assert.ok(r.observations.some(o=>o.kind==='disclosure-question-gate'&&o.quote===quote));
 const user='我想商量短存：短存条件是免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。请苏月白回应。';
 let m=turn(base(),1,user,reply);assert.equal(m.worldState.commitments[0].status,'proposed');assert.ok(m.worldState.commitments[0].counterpartyResponse.observations.some(o=>o.quote===quote));
 m=turn(m,2,'我同意短存，免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。','苏月白沉默。');assert.equal(m.worldState.commitments[0].status,'proposed');
 m=turn(m,3,'请确认原条件，不要求回答原因。','苏月白说：「我同意原条件，不需要你解释。」');assert.equal(m.worldState.commitments[0].status,'committed');
 for(const text of ['苏月白说：「为什么要把丹留在这儿？」','苏月白说：「不用先问清再放。你为什么来？」','苏月白说：「如果你先说清，我才收；你为什么来？」','林青说：「我得问清了再放。你为什么来？」','苏月白说：「我得问清了再放。你为什么来？不用回答也可以收。」','苏月白说：「我得问清了再放。你为什么来？」她又说：「不用回答也可以收。」'])assert.notEqual(counterpartyResponse({...opts,content:text})?.observations?.some(o=>o.kind==='disclosure-question-gate'),true,text);
 assert.notEqual(counterpartyResponse({...opts,allowShort:false,content:reply})?.observations?.some(o=>o.kind==='disclosure-question-gate'),true);
});
test('a separately voiced question after “ask before I can feel safe to accept” stays uncertain',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 const quote='「不过我得问一句，问清楚了我才安心收。」',question='「你现在把丹往我这儿一放，是要去哪里？还是要见谁？」';const reply=`苏月白说：「行。」她说：${quote}她看着闻雪照：${question}`;
 const r=counterpartyResponse({...opts,content:reply});assert.equal(r?.decision,'uncertain');assert.ok(r.observations.some(o=>o.kind==='disclosure-question-gate'&&o.quote===quote&&o.contextQuote===question));
 for(const text of ['苏月白说：「问清楚了我才安心收。」','苏月白说：「不用问清楚了我才安心收。」她问：「你去哪里？」','林青说：「我得问一句，问清楚了我才安心收。」她问：「你去哪里？」'])assert.notEqual(counterpartyResponse({...opts,content:text})?.observations?.some(o=>o.kind==='disclosure-question-gate'),true,text);
});
test('a future nearby trip and return on request remain uncertain without recording a departure',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 const quote='「酉时前我都在这一带——前堂、后间，或者过街去收药材。你喊一声，我就回来。」';const r=counterpartyResponse({...opts,content:`苏月白说：「我同意原条件。」她又说：${quote}`});assert.equal(r?.decision,'uncertain');assert.ok(r.observations.some(o=>o.kind==='pickup-access-uncertain'&&o.quote===quote));
 for(const text of ['苏月白说：「我不会过街去收药材。你喊一声，我就回来。」','苏月白说：「我过街去收药材。你喊一声，我就回来；我不在时你可以取回。」','林青说：「我过街去收药材。你喊一声，我就回来。」','苏月白问：「我过街去收药材，你喊一声，我就回来吗？」'])assert.notEqual(counterpartyResponse({...opts,content:text})?.observations?.some(o=>o.kind==='pickup-access-uncertain'),true,text);
});
test('a uniquely attributable short assent followed by present custody terms is retained',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 const quote='「应了。丹放在我这里，不进我的账。你随时来，我抬头就还你。」';const reply=`苏月白抹净手，才开口应下。${quote}她又说：「我问一句，答不答都行。」`;
 const r=counterpartyResponse({...opts,content:reply});assert.equal(r?.decision,'accepted');assert.equal(r.quote,quote);
 const user='我想商量短存：短存条件是免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。请苏月白回应。';
 let m=turn(base(),1,user,reply);assert.equal(m.worldState.commitments[0].status,'proposed');assert.equal(m.worldState.commitments[0].counterpartyResponse.quote,quote);
 m=turn(m,2,'我同意短存，免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。','苏月白点头。');assert.equal(m.worldState.commitments[0].status,'committed');
 for(const text of ['苏月白说：「应了吗？」','苏月白说：「我没有应了。」','苏月白说：「应了。昨天我说过随时来。」','苏月白说：「应了。如果丹放在我这里，还得先交押金。」','苏月白说：「应了。丹放在我这里，但你得交押金。」','林青说：「应了。丹放在我这里，随时来取。」'])assert.notEqual(counterpartyResponse({...opts,content:text})?.decision,'accepted',text);
 assert.notEqual(counterpartyResponse({...opts,allowShort:false,content:reply})?.decision,'accepted');
});
test('a short quoted answer can be attributed by the immediately following named speech beat',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 for(const content of ['*「成。」*\n\n*苏月白把手从玉槽沿上拿开，答得干脆。*','「好。」苏月白应道。','「可以。」\n\n苏月白点头，回答得很清楚。']){
  const r=counterpartyResponse({...opts,content});assert.equal(r?.decision,'accepted',content);
 }
 for(const content of ['*「成？」*\n\n*苏月白答得干脆。*','*「成。」*\n\n*林青把手收回，答得干脆。*','*「成。」*\n\n*苏月白把手收回，没有回答。*','*「成。」*\n\n*苏月白听着林青答得干脆。*','*「成。」*\n\n*苏月白听见客人答得干脆。*','*「成。」*\n\n*苏月白收回了手。*'])assert.notEqual(counterpartyResponse({...opts,content})?.decision,'accepted',content);
 assert.notEqual(counterpartyResponse({...opts,allowShort:false,content:'*「成。」*\n\n*苏月白答得干脆。*'})?.decision,'accepted');
});
test('an unnamed apprentice speaking after a named custodian is not the custodian',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','闻雪照'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 const content='*「成。」*\n\n*苏月白答得干脆。*「我答应替你保管。」*学徒手里的药帖散了，他哎了一声。*「苏师姐——市口挂榜了。」*他直起腰，声音压得低。*「名帖只发到今日午时。」*苏月白重新抬头。*「酉时取回，照旧。」';
 const quotes=attributedQuotes({...opts,content});assert.ok(quotes.some(x=>x.quote==='「成。」'));assert.ok(!quotes.some(x=>x.quote.includes('名帖只发到今日午时')));assert.equal(counterpartyResponse({...opts,content})?.decision,'accepted');
});
test('a later self-service alternative cannot inherit earlier acceptance of custody',()=>{
 const user='我想商量短存：短存条件是免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。请苏月白回应。';
 const second='苏月白说：「好。」她指着木匣说：「就这一格，酉时之前你随时来取，我不收灵石。丹我不碰。你自己放，自己取。」';
 for(const firstReply of ['苏月白说：「我还要考虑。」','苏月白说：「我同意原条件。」']){
  let m=turn(base(),1,user,firstReply);m=turn(m,2,'我同意短存，免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。',second);
  const original=m.worldState.commitments.find(x=>x.title==='短存'),offer=m.worldState.commitments.find(x=>x.title==='自行存取');assert.equal(original.status,'proposed');assert.equal(original.counterpartyResponse.decision,'uncertain');assert.ok(original.counterpartyResponse.observations.some(o=>o.kind==='self-storage-alternative' && second.includes(o.quote)));assert.equal(offer.status,'proposed');assert.ok(second.includes(offer.terms));assert.equal(offer.offerReference.time,'酉时之前');
  const chosen=turn(m,3,'我同意酉时之前的自行存取方案。','苏月白点头。');assert.equal(chosen.worldState.commitments.find(x=>x.title==='自行存取').status,'committed');assert.equal(chosen.worldState.commitments.find(x=>x.title==='短存').status,'proposed');
 }
 const earlier=turn(base(),1,user,'苏月白说：「我同意原条件。」'),record=earlier.worldState.commitments[0],confirmation='我同意短存，免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求';
 const context={userMessage:{id:'u2',content:confirmation},assistantMessage:{id:'a2',content:second}};
 const attempted=adjudicateActionEnvelope({memory:earlier,envelope:{spec:'lra.action/v1',actorId:'narrator',actions:[{type:'commitment.update',commitmentId:record.id,status:'committed',evidence:{source:'user',quote:confirmation}}]},evidenceContext:context});
 assert.equal(attempted.result.rejected[0].code,'LEDGER_COUNTERPARTY_CONFIRMATION_REQUIRED');assert.equal(attempted.memory.worldState.commitments[0].status,'proposed');
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时',allowShort:true};
 for(const content of ['苏月白说：「丹我不碰。你自己放，自己取。」','苏月白说：「你自己放，自己取，丹我不碰。」'])assert.equal(counterpartySelfStoreOffers({...opts,content}).length,1,content);
 for(const content of ['苏月白说：「丹我不碰茶盏，你自己放茶盏。」','苏月白说：「丹我不碰，你不用自己放。」','苏月白问：「丹我不碰，你自己放吗？」','林青说：「丹我不碰，你自己放。」','苏月白说：「丹我不碰，自己放，我负责保管。」'])assert.equal(counterpartySelfStoreOffers({...opts,content}).length,0,content);
 assert.equal(counterpartyResponse({...opts,content:'苏月白说：「我同意原条件。」她指着铜环，铜环空出来。「你要挂就自己挂，我不碰药囊。」'})?.decision,'accepted');
});
test('simultaneous player confirmation and NPC assent retain both evidence records',()=>{
 const user='我想商量短存：短存条件是免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。请苏月白回应。';
 let m=turn(base(),1,user,'苏月白说：「保管不收钱，格子给你空着，具体还要商量。」');assert.equal(m.worldState.commitments[0].status,'proposed');assert.notEqual(m.worldState.commitments[0].counterpartyResponse?.decision,'accepted');
 m=turn(m,2,'我同意短存，免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。','苏月白说：「成。」她点头：「一枚丹，酉时前随时取，不加手续。」');const c=m.worldState.commitments[0];assert.equal(c.status,'committed');assert.equal(c.counterpartyResponse.decision,'accepted');assert.equal(c.counterpartyResponse.messageId,'a2');assert.equal(c.counterpartyResponse.quote,'「成。」');assert.equal(c.history.at(-1).source,'user');
});
test('waiving fees is not refusal and identity questions remain unresolved evidence',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 for(const fee of ['你的费用','您的手续费','任何费用','一文钱','你的一枚灵石'])assert.notEqual(counterpartyResponse({...opts,content:`苏月白说：「我不收${fee}。」`})?.decision,'declined',fee);
 for(const refusal of ['我不收你的丹。','我不收这枚丹。','我不收你的费用，但这枚丹我不收。'])assert.equal(counterpartyResponse({...opts,content:`苏月白说：「${refusal}」`})?.decision,'declined',refusal);
 const user='我想商量短存：短存条件是免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。请苏月白回应。';
 const reply='苏月白说：「你这三条，我应下。至今日酉时，不收费用，不办手续，你随时来，我随时还。到时候你来，我原样递还给你，只问一句是不是你自己来取，旁的不问。」她又说：「我不收你的费用，也不办手续，这是你定的，我照办。」';
 let m=turn(base(),1,user,reply),c=m.worldState.commitments[0];assert.equal(c.status,'proposed');assert.equal(c.counterpartyResponse.decision,'uncertain');assert.ok(c.counterpartyResponse.quote.includes('我应下'));assert.ok(c.counterpartyResponse.observations.some(x=>x.kind==='retrieval-identity-question'&&x.quote.includes('是不是你自己来取')));
 m=turn(m,2,'我同意短存，免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。','苏月白沉默。');assert.equal(m.worldState.commitments[0].status,'proposed');
 m=turn(m,3,'请确认原条件。','苏月白说：「我同意原条件，不必询问取回者身份。」');assert.equal(m.worldState.commitments[0].status,'committed');
 for(const content of ['林青说：「我只问是不是你自己来取。」','苏月白说：「我不问是不是你自己来取。」','苏月白问：「我只问是不是你自己来取吗？」'])assert.notEqual(counterpartyResponse({...opts,content})?.decision,'uncertain',content);
});
test('speaker attribution tracks named action and pronoun continuation, without merging other speakers',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青','陈舟'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 const rest='「可以。」她答得清楚：「一枚养魂丹，存到今日酉时，不收费，随时来取。」';
 const positive=['苏月白的手停在药材上。她数完最后一片，才抬起眼。','苏月白的目光落在柜台。她抬眼，望向闻雪照。','闻雪照把条件说清了。苏月白的指尖停在纸上。她放下笔，抬头。'];
 for(const context of positive)assert.equal(counterpartyResponse({...opts,content:context+rest})?.decision,'accepted',context);
 const negative=['苏月白在柜后。林青的手停在药材上。他数完最后一片，才抬起眼。','苏月白在柜后。闻雪照的手停在药材上。她放下笔，抬头。','苏月白在柜后。苏月白的手被林青握住。林青抬头说：','苏月白站在柜后。她的手停住。客人开口说：'];
 for(const context of negative)assert.notEqual(counterpartyResponse({...opts,content:context+rest})?.decision,'accepted',context);
});
test('explicit receipt and unrestricted return within the stated deadline records the response',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 const reply='苏月白说：「可以。丹交给我，酉时前你几时来，几时取。我不写条子，不收押钱。」';
 assert.equal(counterpartyResponse({...opts,content:reply})?.decision,'accepted');
 for(const content of ['苏月白说：「可以。丹交给我，午前你几时来，几时取。」','苏月白说：「可以。丹交给我，酉时前你几时来，几时取，但你需要先交押金。」','苏月白问：「可以。丹交给我，酉时前你几时来，几时取吗？」','苏月白说：「可以。丹别交给我，酉时前你几时来，几时取。」','苏月白说：「可以。丹交给我，酉时前你几时来，几时取，但我不会保管。」','林青说：「可以。丹交给我，酉时前你几时来，几时取。」'])assert.notEqual(counterpartyResponse({...opts,content})?.decision,'accepted',content);
 assert.notEqual(counterpartyResponse({...opts,allowShort:false,content:reply})?.decision,'accepted');
 const m=turn(base(),1,'我想商量短存：短存条件是免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。请苏月白回应。',reply);assert.equal(m.worldState.commitments[0].status,'proposed');assert.equal(m.worldState.commitments[0].counterpartyResponse.decision,'accepted');
 const next=turn(m,2,'我同意短存，免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。','苏月白点头。');assert.equal(next.worldState.commitments[0].status,'committed');
});
test('self storage and refusal of custody are preserved across adjacent quotes',()=>{
 const user='我想商量短存：短存条件是免费保管一枚养魂丹至今日酉时，我可随时取回。请苏月白回应。';
 const reply='苏月白说：「丹你自己放进去，我不碰。不是我嫌它。」她顿了顿：「所以我不碰。你放进去，酉时之前你来，自己取走。我认的是这间铺子白日里不锁门，不是认这丸丹归我管。」';
 const m=turn(base(),1,user,reply),original=m.worldState.commitments.find(x=>x.title==='短存'),offer=m.worldState.commitments.find(x=>x.title==='自行存取');
 assert.equal(original.status,'proposed');assert.notEqual(original.counterpartyResponse?.decision,'accepted');assert.equal(offer.status,'proposed');assert.ok(reply.includes(offer.terms));assert.equal(offer.offerReference.time,'酉时之前');assert.ok(offer.offerReference.details.some(x=>x.includes('不是认这丸丹归我管')));
 const next=turn(m,2,'我同意酉时之前的自行存取方案。','苏月白点头。');assert.equal(next.worldState.commitments.find(x=>x.title==='自行存取').status,'committed');assert.equal(next.worldState.commitments.find(x=>x.title==='短存').status,'proposed');
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青']};
 for(const content of ['苏月白说：「假如丹你自己放，我不碰。」','苏月白说：「丹你不用自己放，我不碰茶盏。」','苏月白问：「丹你自己放，我不碰吗？」','林青说：「丹你自己放，我不碰。」','苏月白说：「丹你自己放，我不碰茶盏。」'])assert.equal(counterpartySelfStoreOffers({...opts,content}).length,0,content);
 const resumed='苏月白站在柜后。她面前摊着药纸，正拿小秤分药。闻雪照把来意说完，她手上没停，扫平药纸，才抬眼。「丹你自己放进去，我不碰。」她顿了顿：「酉时之前你来，自己取走。」';
 assert.equal(counterpartySelfStoreOffers({...opts,content:resumed}).length,1);
 for(const content of ['苏月白站在柜后。林青正拿小秤分药。闻雪照把来意说完，她手上没停，抬眼。「丹你自己放进去，我不碰。」','苏月白站在柜后，正拿小秤分药。闻雪照把来意说完，林青说：「丹你自己放进去，我不碰。」'])assert.equal(counterpartySelfStoreOffers({...opts,content}).length,0,content);
});
test('exclusions do not reject the current offer, and self-service terms remain a separate proposal',()=>{
 const user='我想商量短存：短存条件是免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。请苏月白回应。';
 const reply='苏月白说：「那我照你说的办。整条街都晓得我苏月白坐堂有三条不收：来路不明的活人不收、催命的急单不收。你这条不在这三条里。」她接着说：「丹你自己放，匣盖你自己合。我不经手，不点数，不在药簿上写一个字。」她又说：「酉时之前我守着，你要取，自己走过去拿了就走，不必先问我。」';
 const m=turn(base(),1,user,reply),original=m.worldState.commitments.find(x=>x.title==='短存'),offer=m.worldState.commitments.find(x=>x.title==='自行存取');
 assert.equal(original.status,'proposed');assert.notEqual(original.counterpartyResponse?.decision,'declined');assert.notEqual(original.counterpartyResponse?.decision,'accepted');
 assert.equal(offer.status,'proposed');assert.ok(reply.includes(offer.terms));assert.equal(offer.offerReference.time,'酉时之前');assert.ok(reply.includes(offer.offerReference.details[0]));
 let n=turn(m,2,'我同意酉时之前的自行存取方案。','苏月白点头。');assert.equal(n.worldState.commitments.find(x=>x.title==='自行存取').status,'committed');assert.equal(n.worldState.commitments.find(x=>x.title==='短存').status,'proposed');
 for(const user of ['我同意自行存取，但你必须亲手收丹。','我同意自行存取，但我不自己放丹。','我同意酉时以后自行存取。','我同意午前自行存取。']){n=turn(m,2,user,'苏月白等她答复。');assert.equal(n.worldState.commitments.find(x=>x.title==='自行存取').status,'proposed',user);}
 const ambiguous=structuredClone(m);ambiguous.worldState.commitments.push({...structuredClone(offer),id:'second-self-offer',offerReference:{...offer.offerReference,time:'午前'}});
 n=turn(ambiguous,2,'我同意自行存取方案。','苏月白等她答复。');assert.ok(n.worldState.commitments.filter(x=>x.title==='自行存取').every(x=>x.status==='proposed'));
 n=turn(ambiguous,2,'我同意酉时之前的自行存取方案。','苏月白点头。');assert.equal(n.worldState.commitments.find(x=>x.id===offer.id).status,'committed');assert.equal(n.worldState.commitments.find(x=>x.id==='second-self-offer').status,'proposed');
});
test('a genuine refusal remains a refusal and unrelated or hypothetical self-service is not an offer',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时'};
 for(const content of ['苏月白说：「这枚丹我不收。」','苏月白说：「我不收这枚丹。」','苏月白说：「我有三条不收，但我不收这枚丹。」'])assert.equal(counterpartyResponse({...opts,content})?.decision,'declined',content);
 for(const content of ['苏月白说：「假如你自己放，我不经手。」','林青说：「丹你自己放，我不经手。」','苏月白说：「你自己放茶盏，我不经手。」','苏月白说：「丹你不用自己放，我会收下。」'])assert.deepEqual(counterpartySelfStoreOffers({...opts,content}),[],content);
});
test('a direct promise to follow the uniquely identified original terms is affirmative without new self-service terms',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白'],terms:'免费保管养魂丹至酉时',allowShort:true};
 assert.equal(counterpartyResponse({...opts,content:'苏月白说：「那我照你说的办。」'})?.decision,'accepted');
 assert.equal(counterpartyResponse({...opts,allowShort:false,content:'苏月白说：「那我照你说的办。」'}),null);
});
test('a speaker can explicitly accept using their own name, without binding ambiguous or altered terms',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管养魂丹至今日酉时',allowShort:true};
 for(const reply of ['苏月白说：「苏月白应下了。」','苏月白说：「苏月白答应了。」','苏月白说：「苏月白同意了。」'])assert.equal(counterpartyResponse({...opts,content:reply})?.decision,'accepted',reply);
 for(const reply of ['林青说：「苏月白应下了。」','苏月白说：「苏月白应下了吗？」','苏月白说：「苏月白没有应下。」','苏月白说：「假如苏月白应下了。」','苏月白说：「苏月白昨天应下了。」','苏月白说：「苏月白应下了，不过你需要交押金。」','苏月白说：「苏月白应下了。」她又说：「你需要先交押金。」','苏月白说：「你需要先交押金。」她又说：「苏月白应下了。」','苏月白看向旅人。旅人说：「苏月白应下了。」'])assert.notEqual(counterpartyResponse({...opts,content:reply})?.decision,'accepted',reply);
 assert.equal(counterpartyResponse({...opts,allowShort:false,content:'苏月白说：「苏月白应下了。」'}),null);
});
test('an assent followed by an ambiguous inspection preserves both quotes without committing',()=>{
 const user='我想商量短存：短存条件是免费保管一枚养魂丹至今日酉时，不加手续或其他要求。请苏月白回应。';
 const reply='苏月白说：「成。」她顿了顿：「我还得看一眼。」她解释：「这不是要你应什么，也不是验什么。丹要我替你守，我总得知道它是什么成色。」';
 let m=turn(base(),1,user,reply),original=m.worldState.commitments.find(x=>x.title==='短存');
 assert.equal(original.status,'proposed');assert.equal(original.counterpartyResponse.decision,'uncertain');assert.equal(original.counterpartyResponse.quote,'「成。」');assert.ok(original.counterpartyResponse.observations.some(x=>x.quote==='「我还得看一眼。」'));assert.ok(original.counterpartyResponse.observations.some(x=>x.contextQuote?.includes('丹要我替你守')));
 m=turn(m,2,'我同意短存，免费保管一枚养魂丹至今日酉时，不加手续或其他要求。','苏月白沉默。');assert.equal(m.worldState.commitments.find(x=>x.title==='短存').status,'proposed');
 m=turn(m,3,'请苏月白确认原条件。','苏月白说：「我同意原条件，不必验看。」');assert.equal(m.worldState.commitments.find(x=>x.title==='短存').status,'committed');
});
test('a model-proposed commit cannot bypass a new uncertain inspection even after an earlier acceptance',()=>{
 const user='我想商量短存：短存条件是免费保管养魂丹至今日酉时。请苏月白回应。';
 const m=turn(base(),1,user,'苏月白说：「我同意原条件。」'),record=m.worldState.commitments.find(x=>x.title==='短存');assert.equal(record.counterpartyResponse.decision,'accepted');
 const statement='我同意短存，免费保管养魂丹至今日酉时';const context={userMessage:{id:'uncertain-u',content:statement},assistantMessage:{id:'uncertain-a',content:'苏月白说：「我还得看一眼这枚丹。」'}};
 const action={type:'commitment.update',commitmentId:record.id,status:'committed',evidence:{source:'user',quote:statement}};
 const result=adjudicateActionEnvelope({memory:m,envelope:{spec:'lra.action/v1',actorId:'narrator',actions:[action]},evidenceContext:context});
 assert.equal(result.result.rejected[0].code,'LEDGER_COUNTERPARTY_CONFIRMATION_REQUIRED');assert.equal(result.memory.worldState.commitments[0].status,'proposed');
 const next=turn(m,2,statement,context.assistantMessage.content);assert.equal(next.worldState.commitments[0].status,'proposed');assert.equal(next.worldState.commitments[0].counterpartyResponse.decision,'uncertain');
});
test('an acknowledgement and later retrieval instruction remain separately evidenced and unresolved',()=>{
 const user='我想商量短存：短存条件是免费保管一枚养魂丹至今日酉时，不加手续或其他要求。请苏月白回应。';
 const reply='苏月白说：「免费，存到今日酉时，随时可来取，我不加手续。这话我认，说出口就算数。」她补充：「另有一句，不是条件。你来取的时候报丹名，别只说那个东西。」';
 let m=turn(base(),1,user,reply),original=m.worldState.commitments.find(x=>x.title==='短存');
 assert.equal(original.status,'proposed');assert.equal(original.counterpartyResponse.decision,'uncertain');assert.ok(original.counterpartyResponse.quote.includes('这话我认'));assert.ok(original.counterpartyResponse.observations.some(x=>x.kind==='retrieval-instruction'&&x.quote.includes('报丹名')));
 m=turn(m,2,'我同意短存，免费保管一枚养魂丹至今日酉时，不加手续或其他要求。','苏月白沉默。');assert.equal(m.worldState.commitments.find(x=>x.title==='短存').status,'proposed');
 m=turn(m,3,'请苏月白确认原条件。','苏月白说：「我同意原条件，你不必报丹名。」');assert.equal(m.worldState.commitments.find(x=>x.title==='短存').status,'committed');
});
test('a specific mandatory retrieval condition is distinct from optional or unrelated speech',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管养魂丹至今日酉时',allowShort:true};
 const mandatory='苏月白说：「我同意原条件。」她补充：「你必须先报丹名才能取回。」';const found=counterpartyRetrievalOffers({...opts,content:mandatory});assert.equal(found.length,1);assert.ok(mandatory.includes(found[0].terms));assert.notEqual(counterpartyResponse({...opts,content:mandatory})?.decision,'accepted');
 const user='我想商量短存：短存条件是免费保管养魂丹至今日酉时。请苏月白回应。';let m=turn(base(),1,user,mandatory);assert.equal(m.worldState.commitments.find(x=>x.title==='取回条件').status,'proposed');
 const deny=turn(m,2,'我同意取回时报丹名，但我不会报名字。','苏月白等她答复。');assert.equal(deny.worldState.commitments.find(x=>x.title==='取回条件').status,'proposed');
 m=turn(m,2,'我同意取回时报丹名。','苏月白点头。');assert.equal(m.worldState.commitments.find(x=>x.title==='取回条件').status,'committed');assert.equal(m.worldState.commitments.find(x=>x.title==='短存').status,'proposed');
 for(const content of ['苏月白说：「你取时不必报丹名。」','苏月白问：「你必须先报丹名才能取回吗？」','林青说：「你必须先报丹名才能取回。」','苏月白说：「你可以报丹名，也可以不报，我照样还你。」','苏月白说：「你来取的时候，我给你倒杯茶。」'])assert.equal(counterpartyRetrievalOffers({...opts,content}).length,0,content);
 assert.equal(counterpartyResponse({...opts,content:'苏月白说：「这话我认，说出口算数。」'})?.decision,'accepted');
 assert.equal(counterpartyResponse({...opts,content:'苏月白说：「这话我认。」她说：「你来取的时候可以报丹名。」'})?.decision,'accepted');
 assert.notEqual(counterpartyResponse({...opts,content:'苏月白说：「这话我不认。」'})?.decision,'accepted');
});
test('explicit mandatory inspection is a separate offer while voluntary or unrelated observations are not',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管养魂丹至今日酉时',allowShort:true};
 const mandatory='苏月白说：「成。」她补充：「你必须先让我验看养魂丹，我才保管。」';
 const offers=counterpartyInspectionOffers({...opts,content:mandatory});assert.equal(offers.length,1);assert.ok(mandatory.includes(offers[0].terms));assert.notEqual(counterpartyResponse({...opts,content:mandatory})?.decision,'accepted');
 const user='我想商量短存：短存条件是免费保管养魂丹至今日酉时。请苏月白回应。';let m=turn(base(),1,user,mandatory);assert.equal(m.worldState.commitments.find(x=>x.title==='验看条件').status,'proposed');
 for(const response of ['我同意验看，但不允许你看养魂丹。','我同意验看玉牌后再保管。']){const contradictory=turn(m,2,response,'苏月白等她答复。');assert.equal(contradictory.worldState.commitments.find(x=>x.title==='验看条件').status,'proposed',response);}
 m=turn(m,2,'我同意验看养魂丹后再保管。','苏月白点头。');assert.equal(m.worldState.commitments.find(x=>x.title==='验看条件').status,'committed');assert.equal(m.worldState.commitments.find(x=>x.title==='短存').status,'proposed');
 for(const content of ['苏月白说：「成。」她说：「我收到以后会看看丹，不需要你配合。」','苏月白说：「成。」她说：「我还得看一眼窗外的雨。」','林青说：「你必须先让我验看养魂丹，我才保管。」','苏月白说：「你不必让我验看养魂丹，我照样保管。」','苏月白问：「你必须先让我验看养魂丹，我才保管？」'])assert.equal(counterpartyInspectionOffers({...opts,content}).length,0,content);
 assert.equal(counterpartyResponse({...opts,content:'苏月白说：「成。」她说：「我收到以后会看看丹，不需要你配合。」'})?.decision,'accepted');
});
test('an offered self-service place preserves the exact proposal, local context and liability disclaimer',()=>{
 const user='我想商量短存：短存条件是免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续。请苏月白回应。';
 const reply='苏月白说：「药铺不做寄存。」她将木牌摘下，铜环空出来，环口朝上。「你要挂就自己系，药囊的绳结自己打死结，钥匙在你手里，我不碰。你几时来解，几时拿走。我不替你保管，不要钱。」她补充：「这是两回事。我不收你的丹。丹出了什么事，别来找我。」';
 const m=turn(base(),1,user,reply),orig=m.worldState.commitments.find(c=>c.title==='短存'),offer=m.worldState.commitments.find(c=>c.title==='自行悬挂');
 assert.equal(orig.status,'proposed');assert.equal(orig.counterpartyResponse.decision,'declined');assert.equal(offer.status,'proposed');assert.ok(reply.includes(offer.terms));assert.equal(offer.offerReference.place,'铜环');assert.ok(reply.includes(offer.offerReference.placeEvidence));assert.ok(reply.includes(offer.offerReference.details[0]));
 const accepted=turn(m,2,'我同意把药囊自己挂在铜环的方案。','苏月白点头。');assert.equal(accepted.worldState.commitments.find(c=>c.title==='自行悬挂').status,'committed');assert.equal(accepted.worldState.commitments.find(c=>c.title==='短存').status,'proposed');
 for(const user of ['我同意自己挂铜环，但你要负责保管。','我同意自行悬挂，但我不自己系绳结。','我同意自行悬挂，但不打死结。','我同意自行悬挂，但你来系绳。','我同意自行悬挂，但我不拿钥匙。','我同意自行悬挂，不过你必须赔偿损失。']){const next=turn(m,2,user,'苏月白沉默。');assert.equal(next.worldState.commitments.find(c=>c.title==='自行悬挂').status,'proposed',user);}
 const ambiguous=structuredClone(m);ambiguous.worldState.commitments.push({...structuredClone(offer),id:'other-hang',offerReference:{...offer.offerReference,place:'铁钩'}});
 let next=turn(ambiguous,2,'我同意自行悬挂。','苏月白沉默。');assert.ok(next.worldState.commitments.filter(c=>c.title==='自行悬挂').every(c=>c.status==='proposed'));
 next=turn(ambiguous,2,'我同意把药囊自己挂在铜环的方案。','苏月白点头。');assert.equal(next.worldState.commitments.find(c=>c.id===offer.id).status,'committed');assert.equal(next.worldState.commitments.find(c=>c.id==='other-hang').status,'proposed');
});
test('self-service alternatives cover other objects without guessing plans, speakers or unrelated actions',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青']};
 for(const [content,place] of [['苏月白指着木架说：「你要放就自己摆，信封自己拿走，我不替你保管，不收费。」','木架'],['苏月白指着布袋说：「你要存就自己放，玉牌自己拿走，我不负责保管，不收费。」','布袋']]){const offers=counterpartySelfPlacementOffers({...opts,content});assert.equal(offers.length,1,content);assert.equal(offers[0].place,place);assert.ok(content.includes(offers[0].placeEvidence));}
 for(const content of ['苏月白说：「假如你要挂就自己系，我不替你保管。」','林青说：「你要挂就自己系药囊，我不替你保管。」','苏月白说：「你要挂就自己系药囊，我替你保管。」','苏月白说：「你不必自己挂药囊，我不经手。」','苏月白问：「你要挂就自己系药囊，我不替你保管？」'])assert.deepEqual(counterpartySelfPlacementOffers({...opts,content}),[],content);
});
test('an explicit NPC counteroffer is saved verbatim as a separate proposal and can be accepted by title and deadline',()=>{
 let m=turn(base(),1,'我想商量短存：短存条件是免费保管至今日酉时，不加手续。请苏月白回应。',first);
 const original=m.worldState.commitments.find(x=>x.title==='短存'),offer=m.worldState.commitments.find(x=>x.title==='借柜');
 assert.equal(original.status,'proposed');assert.equal(original.counterpartyResponse.decision,'declined');assert.equal(offer.status,'proposed');assert.equal(offer.offerReference.time,'午前');assert.ok(first.includes(offer.terms));assert.equal(offer.counterpartyResponse.decision,'accepted');
 m=turn(m,2,'我同意午前的借柜方案。','苏月白点头。');assert.equal(m.worldState.commitments.find(x=>x.title==='借柜').status,'committed');assert.equal(m.worldState.commitments.find(x=>x.title==='短存').status,'proposed');
});
test('ambiguous or wrong deadlines cannot accept a counteroffer',()=>{
 const m=turn(base(),1,'我想商量短存：短存条件是免费保管至今日酉时，不加手续。请苏月白回应。',first);
 for(const user of ['我同意借柜方案。','我同意酉时的借柜方案。','我同意午前的方案。','我同意酉时而不是午前的借柜方案。','我同意午前之后的柜格方案。']){
  const next=turn(m,2,user,'苏月白等她回答。');assert.equal(next.worldState.commitments.find(x=>x.title==='借柜').status,'proposed',user);
 }
});
test('a deadline-qualified cabinet alias may explicitly reject the counteroffer',()=>{
 const m=turn(base(),1,'我想商量短存：短存条件是免费保管至今日酉时，不加手续。请苏月白回应。',first);
 const next=turn(m,2,'我不同意午前的柜格方案。','苏月白收回钥匙。');assert.equal(next.worldState.commitments.find(x=>x.title==='借柜').status,'rejected');assert.equal(next.worldState.commitments.find(x=>x.title==='短存').status,'proposed');
});
test('an explicitly offered different storage deadline is separate from the original proposal',()=>{
 let m=turn(base(),1,'我想商量短存：短存条件是免费保管至今日酉时，不加手续。请苏月白回应。','苏月白说：「这个短存我不接。我只能保管到午前，不收费用。」');
 assert.equal(m.worldState.commitments.find(x=>x.title==='短存').status,'proposed');const offer=m.worldState.commitments.find(x=>x.title==='保管');assert.equal(offer.status,'proposed');assert.equal(offer.offerReference.time,'午前');
 m=turn(m,2,'我同意午前的保管方案。','苏月白点头。');assert.equal(m.worldState.commitments.find(x=>x.title==='保管').status,'committed');assert.equal(m.worldState.commitments.find(x=>x.title==='短存').status,'proposed');
});
test('a stated shichen deadline is retained as the distinguishing reference',()=>{
 let m=turn(base(),1,'我想商量短存：短存条件是免费保管至今日酉时，不加手续。请苏月白回应。','苏月白说：「这个短存我不接。我只能保管到巳时末，不收费用。」');
 assert.equal(m.worldState.commitments.find(x=>x.title==='保管').offerReference.time,'巳时末');
 m=turn(m,2,'我同意巳时末的保管方案。','苏月白点头。');assert.equal(m.worldState.commitments.find(x=>x.title==='保管').status,'committed');
});
test('accepting the original deadline does not invent an alternative offer',()=>{
 const m=turn(base(),1,'我想商量短存：短存条件是免费保管至今日酉时，不加手续。请苏月白回应。','苏月白说：「我可以保管到酉时，不收费用。」');
 assert.deepEqual(m.worldState.commitments.map(x=>x.title),['短存']);
});
test('a same-deadline paid counteroffer remains distinct and requires the player to name the new condition',()=>{
 const m=turn(base(),1,'我想商量短存：短存条件是免费保管至今日酉时，不加手续。请苏月白回应。','苏月白说：「我可以保管到酉时，但你要交押金。」');
 const original=m.worldState.commitments.find(x=>x.title==='短存'),offer=m.worldState.commitments.find(x=>x.title==='保管');
 assert.equal(original.status,'proposed');assert.notEqual(original.counterpartyResponse?.decision,'accepted');assert.equal(offer.offerReference.marker,'押金');
 const ambiguous=turn(m,2,'我同意酉时的保管方案。','苏月白等她回答。');assert.equal(ambiguous.worldState.commitments.find(x=>x.title==='保管').status,'proposed');
 const accepted=turn(m,2,'我同意酉时有押金的保管方案。','苏月白点头。');assert.equal(accepted.worldState.commitments.find(x=>x.title==='保管').status,'committed');assert.equal(accepted.worldState.commitments.find(x=>x.title==='短存').status,'proposed');
});
test('negative, hypothetical and another speaker cabinet statements are not offers',()=>{
 const options={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青']};
 for(const content of ['苏月白说：「我不借给你柜子，到午前也不行。」','苏月白说：「假如我借给你柜子，到午前要还。」','苏月白说：「我可能借给你柜子，到午前还未定。」','林青说：「地方我让给你，到午前。丹你自己放进去。」','苏月白说：「柜子到午前关闭，你不要自己放进去。」','苏月白说：「午前那格柜，我给你留到巳时末。你考虑一下。」'])assert.equal(counterpartyCabinetOffers({...options,content}).length,0,content);
});
test('a new dispute rule is preserved verbatim as a separate offer until specifically accepted',()=>{
 const proposal='我想商量短存：短存条件是免费保管至今日酉时，不加手续。请苏月白回应。';
 const reply='苏月白说：「你这桩，我不记账，也不押凭。出了岔子，只认这只匣子和酉时这个时辰。」';
 let m=turn(base(),1,proposal,reply);const original=m.worldState.commitments.find(x=>x.title==='短存'),offer=m.worldState.commitments.find(x=>x.title==='争议认定');
 assert.equal(original.status,'proposed');assert.notEqual(original.counterpartyResponse?.decision,'accepted');assert.equal(offer.status,'proposed');assert.equal(offer.terms,reply.match(/「([^」]+)」/u)[1]);assert.equal(offer.offerReference.time,'酉时');
 let next=turn(m,2,'我同意短存，免费保管至今日酉时，不加手续。','苏月白沉默。');assert.equal(next.worldState.commitments.find(x=>x.title==='短存').status,'proposed');assert.equal(next.worldState.commitments.find(x=>x.title==='争议认定').status,'proposed');
 next=turn(m,2,'我同意酉时只认匣子的争议认定。','苏月白点头。');assert.equal(next.worldState.commitments.find(x=>x.title==='争议认定').status,'committed');assert.equal(next.worldState.commitments.find(x=>x.title==='短存').status,'proposed');
});
test('negated, hypothetical and other speakers dispute rules do not become counteroffers',()=>{
 const options={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青']};
 for(const content of ['苏月白说：「出了岔子，不只认这只匣子。」','苏月白说：「发生纠纷，也许只认这只匣子。」','林青说：「出了岔子，只认这只匣子。」'])assert.equal(counterpartyDisputeOffers({...options,content}).length,0,content);
});
test('an explicit refusal and information prerequisite are stored separately without inventing disclosed facts',()=>{
 const proposal='我想商量短存：短存条件是免费保管至今日酉时，不加手续。请苏月白回应。';
 const reply='苏月白说：「原话我接不住。」她抬眼：「换一条路：你告诉我这丹是谁炼的，炼给谁用，为什么要寄存。名字说清了，我腾一格抽屉给你。」';
 const m=turn(base(),1,proposal,reply);const original=m.worldState.commitments.find(x=>x.title==='短存'),offer=m.worldState.commitments.find(x=>x.title==='信息披露');
 assert.equal(original.status,'proposed');assert.equal(original.counterpartyResponse.decision,'declined');assert.equal(offer.status,'proposed');assert.deepEqual(offer.offerReference.facts,['maker','purpose','reason']);assert.ok(reply.includes(offer.terms));
 for(const user of ['我同意短存，免费保管至今日酉时，不加手续。','我同意说明炼制人和用途。','我同意但不说明炼制人、用途和原因。']){
  const next=turn(m,2,user,'苏月白沉默。');assert.equal(next.worldState.commitments.find(x=>x.title==='信息披露').status,'proposed',user);assert.equal(next.worldState.commitments.find(x=>x.title==='短存').status,'proposed',user);
 }
 let next=turn(m,2,'我同意说明炼制人、用途和原因的方案。','苏月白点头。');assert.equal(next.worldState.commitments.find(x=>x.title==='信息披露').status,'committed');assert.equal(next.worldState.commitments.find(x=>x.title==='短存').status,'proposed');
 next=turn(m,2,'我不同意说明炼制人、用途和原因的方案。','苏月白沉默。');assert.equal(next.worldState.commitments.find(x=>x.title==='信息披露').status,'rejected');
});
test('ordinary questions, non-mandatory disclosure and another speaker do not create an information offer',()=>{
 const options={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青']};
 for(const content of ['苏月白问：「这丹是谁炼的？」','苏月白说：「你不用告诉我是谁炼的。说清了我腾一格柜。」','林青说：「你告诉我谁炼的。说清了，我腾一格柜。」'])assert.equal(counterpartyDisclosureOffers({...options,content}).length,0,content);
});
test('numbered alternatives retain exact evidence and only the named option can be accepted',()=>{
 const user='我想商量短存：短存条件是免费保管至今日酉时，不加手续。请苏月白回应。';
 const reply='苏月白说：「原短存我不接。」她接着说：「第一条，走托寄。我收你的丹，入我的账，不收费。」她指了指账簿：「这条路会记一笔账。」她又说：「第二条，我不收丹，只借你一处地方。」她拿出钥匙：「后堂第三格，钥匙给你，自己放、自己取。」她补充：「第二条的东西我不碰；第一条的丹我不会挪走。」';
 const m=turn(base(),1,user,reply);const original=m.worldState.commitments.find(x=>x.title==='短存'),first=m.worldState.commitments.find(x=>x.title==='第一条'),second=m.worldState.commitments.find(x=>x.title==='第二条');
 assert.equal(original.status,'proposed');assert.equal(original.counterpartyResponse.decision,'declined');
 for(const offer of [first,second]){assert.equal(offer.status,'proposed');assert.ok(reply.includes(offer.terms));assert.equal(offer.offerReference.groupMessageId,'a1');assert.ok(offer.offerReference.details.length);assert.ok(offer.offerReference.sharedContext.length);}
 let next=turn(m,2,'我同意第一条。','苏月白点头。');assert.equal(next.worldState.commitments.find(x=>x.title==='第一条').status,'committed');assert.equal(next.worldState.commitments.find(x=>x.title==='第二条').status,'proposed');assert.equal(next.worldState.commitments.find(x=>x.title==='短存').status,'proposed');
 next=turn(m,2,'我同意第二条。','苏月白点头。');assert.equal(next.worldState.commitments.find(x=>x.title==='第二条').status,'committed');assert.equal(next.worldState.commitments.find(x=>x.title==='第一条').status,'proposed');
 next=turn(m,2,'我同意第一条但不记账。','苏月白等她答复。');assert.equal(next.worldState.commitments.find(x=>x.title==='第一条').status,'proposed');
 next=turn(m,2,'我同意第二条但不要钥匙。','苏月白等她答复。');assert.equal(next.worldState.commitments.find(x=>x.title==='第二条').status,'proposed');
 const duplicate=structuredClone(m);duplicate.worldState.commitments.push({...structuredClone(first),id:'another-group',offerReference:{...first.offerReference,groupMessageId:'old'}});next=turn(duplicate,2,'我同意第一条。','苏月白等她答复。');assert.ok(next.worldState.commitments.filter(x=>x.title==='第一条').every(x=>x.status==='proposed'));
});
test('numbered options inside a single quote stay separate and cannot bridge another speaker',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青']};
 const one='苏月白说：「第一条，寄存在柜台。第二条，自己带走。」';const offers=counterpartyEnumeratedOffers({...opts,content:one});assert.equal(offers.length,2);for(const offer of offers){assert.ok(one.includes(offer.terms));assert.ok(one.includes(offer.quote));}
 const interrupted='苏月白说：「第一条，寄存在柜台。」林青说：「我有别的主意。」苏月白说：「第二条，自己带走。」';assert.deepEqual(counterpartyEnumeratedOffers({...opts,content:interrupted}),[]);
 assert.deepEqual(counterpartyEnumeratedOffers({...opts,content:'苏月白说：「第一条，我不打算提出方案。」林青说：「第二条，自己带走。」'}),[]);
 for(const content of ['苏月白说：「第一条，天道不容邪祟。第二条，药铺不许喧哗。」','苏月白说：「第一条，假设我替你保管。第二条，假如我借你柜子。」','苏月白说：「第一条，我以前替你保管。第二条，我曾经借你柜子。」'])assert.deepEqual(counterpartyEnumeratedOffers({...opts,content}),[],content);
});

test('numbered assent and retrieval notification retain distinct evidence',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 for(const line of ['四条我都应得下','这四条我应得下','你说的四项都应得下'])assert.equal(counterpartyResponse({...opts,content:`苏月白说：「${line}。」`})?.decision,'accepted',line);
 for(const line of ['四条我都应不下','四条我都应得考虑','四条我都应得下？','假如四条我都应得下','四条我都不能应得下'])assert.notEqual(counterpartyResponse({...opts,content:`苏月白说：「${line}」`})?.decision,'accepted',line);
 assert.notEqual(counterpartyResponse({...opts,allowShort:false,content:'苏月白说：「四条我都应得下。」'})?.decision,'accepted');
 assert.notEqual(counterpartyResponse({...opts,content:'林青说：「四条我都应得下。」'})?.decision,'accepted');
 const reply='苏月白说：「四条我都应得下。」她接着说：「你来取时唤我一声便是。」';const response=counterpartyResponse({...opts,content:reply});
 assert.equal(response.decision,'uncertain');assert.equal(response.quote,'「四条我都应得下。」');assert.ok(response.observations.some(o=>o.kind==='retrieval-notification' && o.quote==='「你来取时唤我一声便是。」'));
 for(const text of ['你来取时不用唤我一声。','你来取时唤我一声，不必。','你来取时唤我一声？'])assert.equal(counterpartyResponse({...opts,content:`苏月白说：「四条我都应得下。」她说：「${text}」`})?.decision,'accepted',text);
 const user='我想商量短存：短存条件是免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。请苏月白回应。';
 let m=turn(base(),1,user,reply);assert.equal(m.worldState.commitments[0].status,'proposed');assert.equal(m.worldState.commitments[0].counterpartyResponse.decision,'uncertain');
 m=turn(m,2,'我同意短存，免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。','苏月白沉默。');assert.equal(m.worldState.commitments[0].status,'proposed');
 m=turn(m,3,'请确认原条件。','苏月白说：「我同意原条件，不必唤我。」');assert.equal(m.worldState.commitments[0].status,'committed');
});

test('negated narrated speech is not an attributable assent',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 for(const lead of ['苏月白听完，没有立刻答“好”。','苏月白并未说「可以」。','苏月白不回应「行」。','苏月白想要说「好」。'])assert.notEqual(counterpartyResponse({...opts,content:lead})?.decision,'accepted',lead);
 const reply='苏月白听完，没有立刻答“好”。她抬眼说：「我同意原条件。」';const response=counterpartyResponse({...opts,content:reply});assert.equal(response?.decision,'accepted');assert.equal(response.quote,'「我同意原条件。」');
});
test('a proposed locked absence remains an unresolved alternative, not a completed departure or assent',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 const first='苏月白说：「我同意原条件。」';const second='苏月白听完，没有立刻答“好”。她说：「要么你现在把丹放进来，我落锁走人，半个时辰后回来开给你；要么你带着丹跟我一道去。」';
 const r=counterpartyResponse({...opts,content:second});assert.equal(r?.decision,'uncertain');assert.ok(r.observations.some(o=>o.kind==='availability-alternative' && second.includes(o.quote)));assert.notEqual(r.quote,'“好”');
 const user='我想商量短存：短存条件是免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。请苏月白回应。';let m=turn(base(),1,user,first);
 m=turn(m,2,'我同意短存，免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。',second);assert.equal(m.worldState.commitments[0].status,'proposed');assert.equal(m.worldState.commitments[0].counterpartyResponse.decision,'uncertain');assert.ok(m.worldState.commitments[0].counterpartyResponse.observations.some(o=>o.kind==='availability-alternative'));
 for(const reply of ['苏月白说：「要么你存丹，我不落锁，回来开给你；要么你带丹走。」','林青说：「要么你存丹，我落锁走人，半个时辰后回来开给你；要么你带丹走。」','苏月白说：「要么存丹，我落锁回来开给你；要么你带丹走，随时都可以取。」'])assert.notEqual(counterpartyResponse({...opts,content:reply})?.observations?.some(o=>o.kind==='availability-alternative'),true,reply);
});

test('declining a paid-storage business is not a refusal of a free proposal',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 for(const sentence of ['苏月白说：「寄存不收费，是因为一收钱就成买卖，我这儿不做寄存的买卖。」','苏月白说：「我不做收费寄存生意。」','苏月白说：「我不做有偿保管的交易。」','苏月白说：「我拒绝收押金。」','苏月白说：「我不拒绝这个提议。」'])assert.notEqual(counterpartyResponse({...opts,content:sentence})?.decision,'declined',sentence);
 for(const sentence of ['苏月白说：「我不做寄存的买卖，但我不收这枚丹。」','苏月白说：「我不做寄存的买卖，我拒绝这个提议。」','苏月白说：「我不做寄存。」','苏月白说：「我不做这桩短存。」'])assert.equal(counterpartyResponse({...opts,content:sentence})?.decision,'declined',sentence);
 assert.notEqual(counterpartyResponse({...opts,content:'林青说：「我不做寄存的买卖，但我不收这枚丹。」'})?.decision,'declined');
});

test('a short final confirmation and a possible closure retain independent evidence',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 for(const line of ['定了。','那就定了。'])assert.equal(counterpartyResponse({...opts,content:`苏月白说：「${line}」`})?.decision,'accepted',line);
 for(const line of ['定了？','还没定了。','没定。','假如定了。'])assert.notEqual(counterpartyResponse({...opts,content:`苏月白说：「${line}」`})?.decision,'accepted',line);
 assert.notEqual(counterpartyResponse({...opts,allowShort:false,content:'苏月白说：「定了。」'})?.decision,'accepted');assert.notEqual(counterpartyResponse({...opts,content:'林青说：「定了。」'})?.decision,'accepted');
 const reply='苏月白说：「定了。」她接着说：「午后替人换药，铺子前后都会上门板。」';const result=counterpartyResponse({...opts,content:reply});assert.equal(result.decision,'uncertain');assert.equal(result.quote,'「定了。」');assert.ok(result.observations.some(x=>x.kind==='pickup-access-uncertain'&&x.quote.includes('铺子前后都会上门板')));
 for(const suffix of ['铺子午后不上门板。','铺子会关门，但随时可以取丹。','隔壁铺子会关门。'])assert.notEqual(counterpartyResponse({...opts,content:`苏月白说：「定了。」她说：「${suffix}」`})?.decision,'uncertain',suffix);
 const user='我想商量短存：短存条件是免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。请苏月白回应。';let m=turn(base(),1,user,'苏月白说：「我还要想想。」');m=turn(m,2,'我同意短存，免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求。',reply);assert.equal(m.worldState.commitments[0].status,'proposed');assert.equal(m.worldState.commitments[0].counterpartyResponse.decision,'uncertain');
 m=turn(m,3,'请确认原条件。','苏月白说：「我同意原条件，午后随时可以取丹。」');assert.equal(m.worldState.commitments[0].status,'committed');
});

test('an observing player does not take over the custodian short reply beside her ledger',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 const reply='苏月白放下笔。她抽出账册，写了两个字。闻雪照隔着柜台看不清，只看见她落笔。\n「定了。」她把账册合上，「我这边记的，到酉时，你来取。」';const r=counterpartyResponse({...opts,content:reply});assert.equal(r?.decision,'accepted');assert.equal(r.quote,'「定了。」');
 const other='苏月白放下笔。她抽出账册。林青走来，闻雪照看不清。\n「定了。」她把账册合上，「我这边记的，到酉时，你来取。」';assert.notEqual(counterpartyResponse({...opts,content:other})?.quote,'「定了。」');
});

test('an assurance that access will not fail is not a refusal of custody',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 for(const content of ['苏月白说：「你要取的是自己的东西，不能因为我不在铺里就取不成。」','苏月白说：「我不在铺里，你要的东西也不该拿不成。」'])assert.notEqual(counterpartyResponse({...opts,content})?.decision,'declined',content);
 for(const content of ['苏月白说：「我不接这桩短存。」','苏月白说：「我看这方案不成。」','苏月白说：「不能因为我不在铺里就取不成，但我不收这枚丹。」'])assert.equal(counterpartyResponse({...opts,content})?.decision,'declined',content);
});

test('explicit component-wise assent is retained without inferring acceptance from partial statements',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求',allowShort:true};
 const reply='苏月白说：「不要钱，我应。不办手续，我也应——我不写牌、不画押。你什么时候来取，我什么时候递还，不问原因。」';assert.equal(counterpartyResponse({...opts,content:reply})?.decision,'accepted');
 for(const content of ['苏月白说：「不要钱，我应。不办手续，我也应。」','苏月白说：「不要钱，我应。不办手续，我不答应。你什么时候来取，我什么时候递还。」','林青说：「不要钱，我应。不办手续，我也应。你什么时候来取，我什么时候递还。」'])assert.notEqual(counterpartyResponse({...opts,content})?.decision,'accepted',content);
 assert.notEqual(counterpartyResponse({...opts,allowShort:false,content:reply})?.decision,'accepted');
});
