import test from 'node:test';
import assert from 'node:assert/strict';
import {groundTurnLedgerEnvelope,initialItemLedger} from '../server/simulation/groundedLedger.js';
import {adjudicateActionEnvelope} from '../server/simulation/worldStateArbiter.js';
import {ensureSimulationMemory} from '../server/simulation/npcSimulation.js';
import {resolveActingPerson} from '../server/simulation/actorReferences.js';
const base=()=>ensureSimulationMemory({worldState:{protagonist:{name:'闻雪照',inventory:[]},location:'药铺',itemLedger:[{id:'pill',name:'养魂丹',quantity:1,unit:'枚',owner:'闻雪照',holder:'',custodian:'苏月白',location:'柜台',container:'木匣'}]},simulation:{actors:[{id:'su',name:'苏月白',location:'药铺',status:'在场'},{id:'lin',name:'林青',location:'药铺',status:'在场'}]}});
function project(content,memory=base()){
 const context={userMessage:{id:'u',content:'请苏月白打开木匣，把养魂丹取到掌心托着。'},assistantMessage:{id:'a',content}};
 const envelope=groundTurnLedgerEnvelope(memory,null,context);
 const result=envelope?adjudicateActionEnvelope({memory,envelope,evidenceContext:context}):{memory};
 return {item:initialItemLedger(result.memory).find(x=>x.id==='pill'),envelope,result};
}
const unchanged=()=>initialItemLedger(base())[0];
for(const suffix of ['托在了自己掌心里','托在了自己的掌心中','托在自己掌心里','托在掌心','握在了手心里','拿在了自己手中','放在了自己的掌心里','托到了自己的掌心里','捧在自己的手心中'])test(`completed take-out is grounded: ${suffix}`,()=>{
 const content=`苏月白把一枚养魂丹从匣中取出，${suffix}。`;
 const {item}=project(content);
 assert.equal(item.owner,'闻雪照');assert.equal(item.quantity,1);assert.equal(item.holder,'苏月白');assert.equal(item.location,'随身');assert.equal(item.container||'','');
 assert.equal(item.evidence.quote,content.slice(0,-1));assert.equal(item.evidence.source,'assistant');
});
for(const content of [
 '苏月白还没有把养魂丹从匣中取出，准备托在了自己掌心里。',
 '苏月白把养魂丹从匣中取出，准备托在了自己掌心里。',
 '苏月白把养魂丹从匣中取出，未能托在掌心。',
 '苏月白把养魂丹从匣中取出，试图托在掌心。',
 '苏月白把养魂丹从匣中取出，想托在掌心里。',
 '苏月白把养魂丹从匣中取出，她想托在掌心里。',
 '苏月白把养魂丹从匣中取出，希望托在掌心里。',
 '苏月白把养魂丹从匣中取出，但没有托在了自己掌心里。',
 '苏月白如果把养魂丹从匣中取出，托在了自己掌心里。',
 '苏月白说：「我把养魂丹从匣中取出，托在了自己掌心里。」',
 '苏月白的目光落在匣中，养魂丹被取出后托在了自己掌心里。'
])test(`unexecuted or unsupported hand action is not manufactured: ${content}`,()=>assert.deepEqual(project(content).item,unchanged()));
test('an intermediate palm position does not override the later completed counter placement',()=>{
 const {item}=project('苏月白把养魂丹从匣中取出，托在了自己掌心里，随后放在柜台。');
 assert.equal(item.owner,'闻雪照');assert.equal(item.holder,'');assert.equal(item.location,'柜台');assert.equal(item.container||'','');
});
for(const suffix of ['后打算放回柜台','，但还没放回柜台','，准备随后放回柜台'])test(`later unfinished relocation does not erase actual palm custody: ${suffix}`,()=>{
 const {item}=project(`苏月白把养魂丹从匣中取出，托在掌心${suffix}。`);
 assert.equal(item.holder,'苏月白');assert.equal(item.location,'随身');assert.equal(item.container||'','');
});
for(const suffix of ['，随后打算放回木匣','，打算递给林青','后打算递给林青'])test(`later planned relocation does not move an item already in hand: ${suffix}`,()=>{
 const {item}=project(`苏月白把养魂丹从匣中取出，托在掌心${suffix}。`);
 assert.equal(item.holder,'苏月白');assert.equal(item.location,'随身');assert.equal(item.container||'','');
});
test('a subsequent completed placement supersedes an intermediate 放在掌心',()=>{
 const {item}=project('苏月白把养魂丹从匣中取出，放在掌心，随后放回柜台。');
 assert.equal(item.holder,'');assert.match(item.location,/柜台/);assert.equal(item.container||'','');
});
for(const intervening of ['林青托在了掌心里','林青随后托在掌心里','一名妇人托在了掌心里'])test(`an overt different actor cannot be treated as the first actor's hand: ${intervening}`,()=>{
 const {item}=project(`苏月白把养魂丹从匣中取出，${intervening}。`);
 assert.notEqual(item.holder,'苏月白');
});
test('a previously named unique box can be placed on the counter as 匣子',()=>{
 const memory=base();Object.assign(memory.worldState.itemLedger[0],{holder:'苏月白',location:'木匣',container:'木匣'});
 const content='苏月白把装着养魂丹的木匣从格里端了出来。她用的是两只手。她在匣底托了一下，走三步，把匣子放在柜台上早先腾出的那块空处。';
 const {item}=project(content,memory);assert.equal(item.holder,'');assert.equal(item.container,'木匣');assert.match(item.location,/柜台/);assert.equal(item.owner,'闻雪照');
});
test('an ambiguous box or a denied placement cannot move its contents',()=>{
 const m=base();Object.assign(m.worldState.itemLedger[0],{holder:'苏月白',location:'木匣',container:'木匣'});
 m.worldState.itemLedger.push({id:'letter',name:'青信',quantity:1,owner:'闻雪照',holder:'苏月白',location:'铁匣',container:'铁匣'});
 assert.deepEqual(initialItemLedger(project('苏月白把匣子放在柜台。',m).result.memory),initialItemLedger(m));
 assert.deepEqual(project('苏月白没有把匣子放在柜台。',base()).item,unchanged());
});
test('a looked-at player is not the actor putting the item in the box',()=>{
 const memory=base();Object.assign(memory.worldState.itemLedger[0],{holder:'',location:'柜台',container:''});
 const content='苏月白没有立刻伸手。她看了丹一会儿，收起手，转身打开木匣。她说着，抬头看了闻雪照一眼。她伸手，把那一枚养魂丹放进了木匣，合上盖。';
 const {item}=project(content,memory);
 assert.equal(item.holder,'苏月白');assert.equal(item.location,'木匣');assert.equal(item.owner,'闻雪照');
});
test('subject recovery cannot jump past a new actor or choose from the roster',()=>{
 const names=['闻雪照','苏月白','林青'],quote='把养魂丹放进木匣';
 const actor=content=>resolveActingPerson({content,quote,actors:names});
 assert.equal(actor(`苏月白伸手。林青转身。她看了闻雪照一眼。她伸手，${quote}。`),'林青');
 assert.equal(actor(`苏月白伸手。路人拿起茶杯。她看了闻雪照一眼。她伸手，${quote}。`),'');
 assert.equal(actor(`她看了闻雪照一眼。她伸手，${quote}。`),'');
});
test('later known subjects, looked-at objects, and unknown entrants cannot be assigned to the earlier actor',()=>{
 const names=['闻雪照','陈舟','林青'],quote='随后她把白信放在柜台';
 for(const description of ['林青从门口进来','林青站在柜台边','林青坐在桌旁']){
  const content=`陈舟收起药秤。${description}，她看了闻雪照一眼，${quote}。`;
  assert.equal(resolveActingPerson({content,quote,actors:names}),'林青');
 }
 for(const description of ['一名妇人从门口进来','林青的影子印在门上']){
  const content=`陈舟收起药秤。${description}，她看了闻雪照一眼，${quote}。`;
  assert.equal(resolveActingPerson({content,quote,actors:names}),'');
 }
});
test('a multi-person placement changes the real holder chosen from the nearest explicit subject',()=>{
 const memory=ensureSimulationMemory({worldState:{protagonist:{name:'闻雪照',inventory:[]},location:'药铺',itemLedger:[
  {id:'white',name:'白信',quantity:1,owner:'闻雪照',holder:'林青',location:'随身'},
  {id:'blue',name:'青信',quantity:1,owner:'闻雪照',holder:'陈舟',location:'随身'}
 ]},simulation:{actors:[{id:'chen',name:'陈舟',status:'在场',location:'药铺'},{id:'lin',name:'林青',status:'在场',location:'药铺'}]}});
 const content='陈舟收起药秤。林青从门口进来，她看了闻雪照一眼，随后她把白信放在柜台。';
 const context={userMessage:{id:'u',content:'请林青把白信放到柜台。'},assistantMessage:{id:'a',content}};
 const envelope=groundTurnLedgerEnvelope(memory,null,context),result=adjudicateActionEnvelope({memory,envelope,evidenceContext:context}),items=initialItemLedger(result.memory);
 assert.equal(items.find(x=>x.id==='white').holder,'');assert.match(items.find(x=>x.id==='white').location,/柜台/);
 assert.deepEqual(items.find(x=>x.id==='blue'),initialItemLedger(memory).find(x=>x.id==='blue'));
});
