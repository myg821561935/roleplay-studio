import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectAgreementReply } from '../server/agent/agreementGuard.js';
import { groundTurnLedgerEnvelope, initialItemLedger } from '../server/simulation/groundedLedger.js';
import { adjudicateActionEnvelope } from '../server/simulation/worldStateArbiter.js';
import { ensureSimulationMemory } from '../server/simulation/npcSimulation.js';
import { actorScenePresence } from '../server/simulation/actorPresence.js';
const base = () => ensureSimulationMemory({worldState:{protagonist:{name:'沈砚',inventory:[]},location:'药铺',itemLedger:[
 {id:'white',name:'白信',quantity:1,owner:'沈砚',holder:'陈舟',location:'随身'},
 {id:'blue',name:'青信',quantity:1,owner:'沈砚',holder:'',location:'柜台'}
]},simulation:{actors:[{id:'chen',name:'陈舟',location:'药铺',status:'在场'},{id:'lin',name:'林青',location:'药铺',status:'在场'}]}});
const apply = (memory,content) => {
 const context={userMessage:{id:'u',content:'等一下。'},assistantMessage:{id:'a',content}};
 const envelope=groundTurnLedgerEnvelope(memory,null,context);
 return envelope?adjudicateActionEnvelope({memory,envelope,evidenceContext:context}).memory:memory;
};
test('a bold completed placement is not invalidated by the count of adjacent objects',()=>{
 const m=base(), content='**陈舟把白信放在柜台台面上**，*搁在青信右边，两封之间隔了一指半。*';
 const after=initialItemLedger(apply(m,content));
 assert.equal(after.find(x=>x.id==='white').holder,'');
 assert.equal(after.find(x=>x.id==='white').location,'柜台台面');
 assert.equal(after.find(x=>x.id==='blue').location,'柜台');
 assert.deepEqual(inspectAgreementReply(content,m,'请陈舟把白信放回柜台台面。青信不动。').issues,[]);
});
test('optional pickup after the requested surface placement is not an extra prerequisite',()=>{
 const m=base(), content='陈舟把白信放回柜台。她说：「要收，你自己收；不收，先放着。」';
 assert.deepEqual(inspectAgreementReply(content,m,'请陈舟把白信放回柜台。').issues,[]);
 assert.ok(inspectAgreementReply('陈舟没有取出白信。「你自己取，我不动。」',m,'请陈舟把白信放回柜台。').issues.some(x=>x.kind==='delegated-extra-step'));
 assert.ok(inspectAgreementReply('陈舟把白信放回柜台。「你必须签字才能拿。」',m,'请陈舟把白信放回柜台。').issues.some(x=>x.kind==='unconfirmed-condition'));
 assert.ok(inspectAgreementReply('陈舟把白信放回柜台。「你要交押金才能取。」',m,'请陈舟把白信放回柜台。').issues.some(x=>x.kind==='unconfirmed-condition'));
 assert.deepEqual(inspectAgreementReply('陈舟把白信放回柜台。「你必须签字才能拿。」',m,'我同意签字，请陈舟把白信放回柜台。').issues,[]);
 assert.ok(inspectAgreementReply('陈舟把白信放回柜台。「你要交押金才能取。」',m,'我同意签字，请陈舟把白信放回柜台。').issues.some(x=>x.kind==='unconfirmed-condition'));
 assert.ok(inspectAgreementReply('陈舟把白信放回柜台。「你必须签字才能拿。」',m,'我同意短存不加签字，请陈舟把白信放回柜台。').issues.some(x=>x.kind==='unconfirmed-condition'));
 assert.deepEqual(inspectAgreementReply('陈舟把白信放回柜台。「你不用签字就能拿。」',m,'请陈舟把白信放回柜台。').issues,[]);
 assert.deepEqual(inspectAgreementReply('陈舟把白信放回柜台。「买药必须签字才能拿。」',m,'请陈舟把白信放回柜台。').issues,[]);
});
test('a completed handoff quantity is not the number of people or props in later clauses',()=>{
 const m=base();m.worldState.itemLedger[1].holder='陈舟';m.worldState.itemLedger[1].location='随身';
 const content='林青摊开右手。陈舟把青信放进她掌心，没有立刻松指，两个人同时握了一下，动作像交接一件药杵。林青合指，握着青信。';
 assert.equal(initialItemLedger(apply(m,content)).find(x=>x.id==='blue').holder,'林青');
});
test('hand posture and work within the room do not become travel destinations',()=>{
 for(const content of ['林青的手空了。她在半空停了一下，五指动了动。','陈舟在里侧整理药碾。','陈舟走到柜台后面整理药材。','林青把纸摆正，四边和掌纹的走向对齐，然后合指。']) {
  const after=apply(base(),content);
  assert.ok(after.simulation.actors.every(x=>x.status==='在场'),content);
  assert.ok(after.simulation.actors.every(x=>!x.location.includes('整理')&&!x.location.includes('半空')),content);
 }
});
test('along-route extraction keeps the route rather than the aspect particle',()=>{
 const after=apply(base(),'陈舟出了门。她沿着门外石板往右去了。');
 assert.equal(after.simulation.actors[0].location,'门外石板往右（途中）');
 assert.equal(after.simulation.actors[0].status,'已离场');
});
test('a qualified shop room does not erase a present actor with the shorter shop label',()=>{
 const m=base();m.worldState.location='望舒仙市·陈舟药铺前堂';
 assert.notEqual(actorScenePresence(m,'陈舟'),'absent');
 m.simulation.actors[0].location='北街';
 assert.equal(actorScenePresence(m,'陈舟'),'absent');
});
test('a position measured in steps from the counter remains inside the shop',()=>{
 const m=base();m.simulation.actors[0].location='柜台前三步';
 assert.notEqual(actorScenePresence(m,'陈舟'),'absent');
});
