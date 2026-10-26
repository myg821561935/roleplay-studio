import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectAgreementReply} from '../server/agent/agreementGuard.js';
import {ensureSimulationMemory} from '../server/simulation/npcSimulation.js';
const base=()=>ensureSimulationMemory({worldState:{protagonist:{name:'沈砚',inventory:[]},location:'药铺',itemLedger:[{id:'pill',name:'凝露丹',quantity:1,owner:'沈砚',holder:'',custodian:'陈舟',location:'柜台',container:'木匣'}],commitments:[{id:'c',title:'短存',terms:'保管凝露丹，随时可取',actor:'沈砚',counterparty:'陈舟',status:'executed'}]},simulation:{actors:[{id:'chen',name:'陈舟',status:'在场',location:'药铺'},{id:'lin',name:'林青',status:'在场',location:'药铺'}]}});
const user='请陈舟把装着凝露丹的整只木匣搬到柜台，不要取出里面的东西。';
const issue=(content,m=base(),request=user)=>inspectAgreementReply(content,m,request).issues.some(x=>x.kind==='container-move-unresolved');
for(const content of [
 '陈舟把木匣搬到柜台。',
 '陈舟把木匣挪至柜台。',
 '陈舟把木匣搬到柜台，没有打开匣盖。',
 '陈舟没有打开匣盖，陈舟把木匣搬到柜台。',
 '陈舟将柜台里侧那只装着凝露丹的木匣搬到柜台外侧。',
 '陈舟将装有凝露丹的整只木匣从柜台内侧搬到柜台上。',
 '陈舟把木匣从柜台靠里的一边挪到柜台靠外的一边。'
])test(`the same counter may contain a real completed move: ${content}`,()=>assert.equal(issue(content),false));
for(const content of [
 '陈舟看着柜台上的木匣。',
 '陈舟把木匣端起来，没有放到柜台。',
  '陈舟把木匣搬到柜台上方，仍托在空中。',
 '陈舟准备把木匣搬到柜台。',
 '陈舟把铁匣放在柜台，木匣留在原处。',
  '沈砚把木匣搬到柜台。',
  '林青把木匣搬到柜台。',
  '陈舟看着林青把木匣搬到柜台。',
 '陈舟说：「我把木匣搬到柜台。」'
])test(`an already-correct broad location is not evidence of a box move: ${content}`,()=>assert.equal(issue(content),true));
test('a box still held by a person is not put on the counter',()=>{
 const m=base();m.worldState.itemLedger[0].holder='陈舟';m.worldState.itemLedger[0].location='木匣';
 assert.equal(issue('陈舟把木匣端起来，托在两手间。',m),true);
});
test('all known contents of the intended box remain in it',()=>{
 const m=base();const evidence={messageId:'prior',quote:'陈舟把凝露丹和青信放进木匣'};m.worldState.itemLedger[0].evidence=evidence;
 m.worldState.itemLedger.push({id:'letter',name:'青信',quantity:1,owner:'沈砚',holder:'',custodian:'陈舟',location:'柜台',container:'木匣',evidence});
 assert.equal(issue('陈舟把木匣搬到柜台。',m),false);
 assert.equal(issue('陈舟把木匣端起来，没有放到柜台。',m),true);
});
test('same-named boxes at the same location do not establish common contents',()=>{
 for(const commitment of [true,false]) {
  const m=base();if(!commitment)m.worldState.commitments=[];
  m.worldState.itemLedger.push({id:'letter',name:'青信',quantity:1,owner:'沈砚',holder:'',custodian:'陈舟',location:'柜台',container:'木匣'});
  assert.equal(issue('陈舟把木匣搬到柜台。',m,'请陈舟把整只木匣搬到柜台。'),true);
  assert.equal(issue('陈舟把木匣搬到柜台。',m,'请陈舟把装着凝露丹的整只木匣搬到柜台。青信不动。'),true);
  assert.equal(issue('陈舟把装着凝露丹和青信的木匣搬到柜台。',m,'请陈舟把整只木匣搬到柜台。'),false);
 }
});
test('an item requested to stay still cannot move with its proven box within the same counter',()=>{
 for(const commitment of [true,false]) {
  const m=base();if(!commitment)m.worldState.commitments=[];
  const evidence={messageId:'prior',quote:'陈舟把凝露丹和青信放进木匣'};m.worldState.itemLedger[0].evidence=evidence;
  m.worldState.itemLedger.push({id:'letter',name:'青信',quantity:1,owner:'沈砚',holder:'',custodian:'陈舟',location:'柜台',container:'木匣',evidence});
  const request='请陈舟把装着凝露丹的整只木匣搬到柜台。青信不动。';
  assert.ok(inspectAgreementReply('陈舟把木匣搬到柜台。',m,request).issues.some(x=>x.kind==='stationary-item-moved'));
 }
});
test('a different box on the same counter is not the requested object',()=>{
 const m=base();m.worldState.itemLedger.push({id:'letter',name:'青信',quantity:1,owner:'沈砚',holder:'',custodian:'陈舟',location:'柜台',container:'铁匣'});
 assert.equal(issue('陈舟把铁匣搬到柜台。',m),true);
});
test('a drawer beneath the counter is not the counter surface',()=>{
 const m=base();m.worldState.itemLedger[0].location='柜台下的抽屉';
 assert.equal(issue('陈舟把木匣搬到柜台下面，仍在抽屉中。',m),true);
 assert.equal(issue('陈舟把木匣搬到柜台，又把木匣放回柜台下的抽屉。',m),true);
});
test('a subsequent plan or negation does not erase the completed placement',()=>{
 const m=base();m.worldState.itemLedger[0].location='抽屉';
 assert.equal(issue('陈舟把木匣搬到柜台，打算稍后把木匣放回抽屉。',m),false);
 assert.equal(issue('陈舟把木匣搬到柜台，没有把木匣放回抽屉。',m),false);
});
test('a specific known box without any commitment still activates its physical request',()=>{
 const m=base();m.worldState.commitments=[];m.worldState.itemLedger[0].location='柜台下的抽屉';
 for(const user of ['请陈舟把装着凝露丹的整只木匣搬到柜台。','请陈舟把整只木匣搬到柜台。','请陈舟把整只木匣挪到柜台。','请陈舟把整只木匣推到柜台。','请陈舟把整只木匣搬至柜台。']){
  const result=inspectAgreementReply('陈舟把木匣搬到柜台下面，仍在抽屉中。',m,user);
  assert.equal(result.active,true,user);assert.ok(result.issues.some(x=>x.kind==='container-move-unresolved'),user);
 }
 assert.equal(issue('陈舟把木匣搬到柜台。',m,'请陈舟把整只木匣搬到柜台。'),false);
});
test('negated box movement is not converted into a requested move',()=>{
 const m=base();m.worldState.commitments=[];m.worldState.itemLedger[0].location='柜台下的抽屉';
 for(const user of ['请陈舟不要把整只木匣搬到柜台。','请陈舟先看整只木匣，暂时不要搬到柜台。']){
  const result=inspectAgreementReply('陈舟看着木匣，没有搬动。',m,user);
  assert.ok(!result.issues.some(x=>x.kind==='container-move-unresolved'),user);
 }
});
test('unknown container names and requests with ambiguous multiple actors are not assigned a move',()=>{
 const m=base();m.worldState.commitments=[];m.worldState.itemLedger[0].location='抽屉';
 assert.equal(inspectAgreementReply('陈舟看着铁匣。',m,'请陈舟把铁匣搬到柜台。').active,false);
 assert.ok(!inspectAgreementReply('林青看着木匣。',m,'请陈舟和林青把木匣搬到柜台。').issues.some(x=>x.kind==='container-move-unresolved'));
});

test('a unique named wooden box and the generic wooden box remain equivalent',()=>{
 const m=base();m.worldState.commitments=[];m.worldState.itemLedger[0].container='杉木小匣';m.worldState.itemLedger[0].location='柜台';
 for(const user of ['请陈舟把整只木匣搬到柜台。','请陈舟把整只杉木小匣搬到柜台。']) {
  assert.equal(issue('陈舟把杉木小匣搬到柜台。',m,user),false,user);
  assert.equal(issue('陈舟看着杉木小匣。',m,user),true,user);
 }
});
test('ceramic, iron and distinctly named woods cannot replace the requested wooden box',()=>{
 const m=base();m.worldState.commitments=[];m.worldState.itemLedger[0].container='杉木小匣';m.worldState.itemLedger[0].location='柜台';
 for(const content of ['陈舟把青瓷匣搬到柜台。','陈舟把铁匣搬到柜台。','陈舟把樟木小匣搬到柜台。'])assert.equal(issue(content,m,'请陈舟把整只杉木小匣搬到柜台。'),true,content);
});
test('multiple different compatible wooden box labels remain ambiguous',()=>{
 const m=base();m.worldState.commitments=[];m.worldState.itemLedger[0].container='杉木小匣';
 m.worldState.itemLedger.push({id:'letter',name:'青信',quantity:1,owner:'沈砚',holder:'',custodian:'陈舟',location:'柜台',container:'樟木木匣'});
 assert.equal(issue('陈舟把木匣搬到柜台。',m,'请陈舟把整只木匣搬到柜台。'),true);
});
