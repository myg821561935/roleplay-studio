import test from 'node:test';
import assert from 'node:assert/strict';
import {ensureSimulationMemory} from '../server/simulation/npcSimulation.js';
import {groundTurnLedgerEnvelope} from '../server/simulation/groundedLedger.js';
import {adjudicateActionEnvelope} from '../server/simulation/worldStateArbiter.js';
import {counterpartyCabinetOffers,counterpartyDisputeOffers,counterpartyDisclosureOffers} from '../server/simulation/commitmentDialogue.js';

const base=()=>ensureSimulationMemory({worldState:{location:'药铺',protagonist:{name:'闻雪照',inventory:['养魂丹']}},simulation:{actors:[{id:'su',name:'苏月白',location:'药铺',status:'在场'},{id:'lin',name:'林青',location:'药铺',status:'在场'}]}});
function turn(memory,n,user,assistant){const context={userMessage:{id:`u${n}`,content:user},assistantMessage:{id:`a${n}`,content:assistant}};const envelope=groundTurnLedgerEnvelope(memory,null,context);return envelope?adjudicateActionEnvelope({memory,envelope,evidenceContext:context}).memory:memory;}
const first='苏月白说：「原短存我不接。」她指向柜子。「这格柜空着，地方我让给你，从现在起到午前。丹你自己放进去，钥匙你自己收着，不收费。」';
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
