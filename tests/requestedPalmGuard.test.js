import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectAgreementReply, enforceAgreementReply } from '../server/agent/agreementGuard.js';
import { ensureSimulationMemory } from '../server/simulation/npcSimulation.js';

function base() {
  return ensureSimulationMemory({
    worldState: {
      protagonist: { name:'沈砚', inventory:[] }, location:'药铺',
      itemLedger:[{id:'pill',name:'凝露丹',quantity:1,owner:'沈砚',holder:'',custodian:'陈舟',location:'柜台',container:'木匣'}]
    },
    simulation:{actors:[{id:'chen',name:'陈舟',location:'药铺',status:'在场'},{id:'lin',name:'林青',location:'药铺',status:'在场'}]}
  });
}
const request='请陈舟打开木匣，把凝露丹取到掌心托着，再把空木匣放进抽屉。我不接丹。';
const hasUnresolved=(content,m=base(),user=request)=>inspectAgreementReply(content,m,user).issues.some(x=>x.kind==='requested-palm-unresolved');

test('a completed palm claim that the ledger cannot project is corrected before commit',()=>{
  // An elliptical landing in the hand is a completed-action expression not parsed by the
  // current ledger; the guard must check a claim against the real projection.
  assert.equal(hasUnresolved('陈舟把凝露丹从木匣取出，丹安稳地停在她摊开的手心里。'),true);
});
test('a correctly projected take-out into the hand does not trigger repair',()=>{
  assert.equal(hasUnresolved('陈舟把凝露丹从木匣取出，托在掌心。'),false);
});
test('a direct request to hold an item in the hand is checked too',()=>{
  assert.equal(hasUnresolved('陈舟把凝露丹从木匣取出，丹安稳地停在她摊开的手心里。',base(),'请陈舟把凝露丹托在掌心。'),true);
});
test('a unique unnamed item resolves from the requested NPC custody',()=>{
  const reply='陈舟把凝露丹从木匣取出，丹安稳地停在她摊开的手心里。';
  assert.equal(hasUnresolved(reply,base(),'请陈舟把那枚取到掌心。'),true);
  const m=base();m.worldState.itemLedger.push({id:'other',name:'灰信',quantity:1,owner:'沈砚',holder:'陈舟',custodian:'陈舟',location:'随身'});
  assert.equal(hasUnresolved(reply,m,'请陈舟把那枚取到掌心。'),false);
});
for(const content of [
  '陈舟没有把凝露丹从木匣取出，也没有托在掌心。',
  '陈舟不把凝露丹从木匣取出，也不托在掌心。',
  '陈舟说：「我会把凝露丹取出，托在掌心。」',
  '陈舟想，如果她把凝露丹从匣中取出，就会托在掌心。',
  '陈舟说：「我无法取出凝露丹。」',
  '陈舟只是托起空木匣，凝露丹仍在匣中。'
]) test(`incomplete, negative or quoted statements are not claimed completion: ${content}`,()=>{
  assert.equal(hasUnresolved(content),false);
});
test('a fresh user request does not manufacture a completed action',()=>{
  assert.equal(hasUnresolved('陈舟点点头，表示听到了。'),false);
});
test('a negated or conditional requested take-out does not demand completion',()=>{
  const reply='陈舟把凝露丹从木匣取出，丹安稳地停在她摊开的手心里。';
  assert.equal(hasUnresolved(reply,base(),'请陈舟打开木匣，不要把凝露丹取到掌心。'),false);
  assert.equal(hasUnresolved(reply,base(),'请陈舟打开木匣，如果安全再把凝露丹取到掌心。'),false);
});
test('different named objects or an ambiguous actor cannot be assigned to the request',()=>{
  const m=base();m.worldState.itemLedger.push({id:'other',name:'凝露丹',quantity:1,owner:'沈砚',holder:'',custodian:'林青',location:'另一只木匣',container:'木匣'});
  assert.equal(hasUnresolved('陈舟把凝露丹从木匣取出，丹安稳地停在她摊开的手心里。',m),false);
  const single=base();
  assert.equal(hasUnresolved('林青把凝露丹从木匣取出，捧在自己的手心中。',single),false);
});
test('a refusal of the targeted action does not suppress a separate positive completion claim',()=>{
  assert.equal(hasUnresolved('陈舟没有锁门。陈舟把凝露丹从木匣取出，丹安稳地停在她摊开的手心里。'),true);
});
test('a failed correction prevents the response from being accepted',async()=>{
  const draft={content:'陈舟把凝露丹从木匣取出，丹安稳地停在她摊开的手心里。'};
  await assert.rejects(()=>enforceAgreementReply({result:draft,memory:base(),userMessage:request,messages:[],complete:async()=>draft}),e=>e.code==='AGREEMENT_REPAIR_FAILED'&&e.issues.some(x=>x.kind==='requested-palm-unresolved'));
});

test('an accepted palm move followed by the requested counter placement is not a mismatch',()=>{
  const user='请陈舟把凝露丹取到掌心托着，然后放回柜台。';
  const reply='陈舟把凝露丹从木匣取出，托在掌心。陈舟把凝露丹放回柜台。';
  assert.equal(hasUnresolved(reply,base(),user),false);
});
test('an accepted palm move followed by the requested drawer placement is not a mismatch',()=>{
  const user='请陈舟把凝露丹取到掌心托着，然后放进抽屉。';
  const reply='陈舟把凝露丹从木匣取出，托在掌心。陈舟把凝露丹放进抽屉。';
  assert.equal(hasUnresolved(reply,base(),user),false);
});
test('later plans, denials or unrelated container moves do not prove a completed release',()=>{
  const user='请陈舟把凝露丹取到掌心托着，然后放回柜台。';
  for(const reply of [
    '陈舟把凝露丹从木匣取出，托在掌心。她准备把凝露丹放回柜台。',
    '陈舟把凝露丹从木匣取出，托在掌心。陈舟没有把凝露丹放回柜台。',
    '陈舟把凝露丹从木匣取出，托在掌心。陈舟把空木匣放回柜台。'
  ]) assert.equal(hasUnresolved(reply,base(),user),false,'the accepted palm remains the final fact');
});
test('a claimed but unprojected palm move is not excused by a later placement',()=>{
  const user='请陈舟把凝露丹取到掌心托着，然后放回柜台。';
  const reply='陈舟把凝露丹从木匣取出，丹安稳地停在她摊开的手心里。陈舟把凝露丹放回柜台。';
  assert.equal(hasUnresolved(reply,base(),user),true);
});
test('a later release is not authorized by a negated release request',()=>{
  const user='请陈舟把凝露丹取到掌心托着，暂时不要放回柜台。';
  const reply='陈舟把凝露丹从木匣取出，托在掌心。陈舟把凝露丹放回柜台。';
  assert.equal(hasUnresolved(reply,base(),user),true);
});
test('a negated return request does not trigger a missing-return claim',()=>{
  const user='请陈舟把凝露丹取到掌心托着，暂时不要放回柜台。';
  const reply='陈舟把凝露丹从木匣取出，托在掌心。';
  assert.equal(inspectAgreementReply(reply,base(),user).issues.some(x=>x.kind==='unresolved-return-evidence'),false);
});
