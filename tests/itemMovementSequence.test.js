import test from 'node:test';
import assert from 'node:assert/strict';
import { groundTurnLedgerEnvelope, initialItemLedger } from '../server/simulation/groundedLedger.js';
import { adjudicateActionEnvelope } from '../server/simulation/worldStateArbiter.js';
import { inspectAgreementReply } from '../server/agent/agreementGuard.js';
import { inspectTurnGrounding } from '../server/agent/turnGrounding.js';
import { ensureSimulationMemory } from '../server/simulation/npcSimulation.js';
const base = () => ensureSimulationMemory({worldState:{protagonist:{name:'沈砚',inventory:[]},location:'药铺',itemLedger:[
  {id:'pill',name:'凝露丹',quantity:1,unit:'枚',owner:'沈砚',holder:'陈舟',location:'木匣',container:'木匣'},
  {id:'white',name:'白信',quantity:1,unit:'封',owner:'沈砚',holder:'陈舟',location:'随身'},
  {id:'blue',name:'青信',quantity:1,unit:'封',owner:'沈砚',holder:'林青',location:'随身'}
]},simulation:{actors:[{id:'chen',name:'陈舟',location:'药铺',status:'在场'},{id:'lin',name:'林青',location:'药铺',status:'在场'}]}});
const apply = (memory, content, user='等一下。') => {
 const context={userMessage:{id:'u',content:user},assistantMessage:{id:'a',content}};
 const envelope=groundTurnLedgerEnvelope(memory,null,context);
 return envelope ? adjudicateActionEnvelope({memory,envelope,evidenceContext:context}).memory : memory;
};
const item = (memory,id='pill') => initialItemLedger(memory).find(x=>x.id===id);
const released='陈舟打开木匣。她把那枚丹提出来，移到柜面那块垫布上方，松手。\n\n凝露丹落在垫布上，轻轻滚了一下。';
test('a released item landing on a previously identified counter mat leaves its container',()=>{
 const m=apply(base(),released);
 assert.equal(item(m).holder,'');assert.equal(item(m).location,'柜面那块垫布');assert.equal(item(m).container,'');assert.equal(item(m).owner,'沈砚');
 assert.deepEqual(inspectAgreementReply(released,base(),'请陈舟把凝露丹从木匣取出，放回柜台。').issues,[]);
});
for (const [label,prose] of [
 ['suspended','陈舟打开木匣。她把那枚丹提到柜面垫布上方，仍用两指捏着。'],
 ['negated release',released.replace('松手','没有松手')],
 ['conditional release',released.replace('她把','如果她把')],
 ['remembered release',released.replace('她把','昨天她把')],
 ['quoted claim',`陈舟说：「${released}」`],
 ['unbound mat','陈舟打开木匣。凝露丹落在垫布上。'],
 ['intervening actor',released.replace('凝露丹落在','林青端来茶水。凝露丹落在')],
 ['another object',released.replace('那枚丹','一只杯子')]
]) test(`a ${label} does not manufacture a completed return`,()=>{
 const before=base(),after=apply(before,prose);
 assert.deepEqual(initialItemLedger(after),initialItemLedger(before));
});
test('a fresh container move does not carry an item that was already removed',()=>{
 const prose=released+'陈舟把木匣放进抽屉。';const m=apply(base(),prose);
 assert.equal(item(m).holder,'');assert.equal(item(m).location,'柜面那块垫布');assert.equal(item(m).container,'');
});
test('a sleeve movement is a state change even when the holder and owner are unchanged',()=>{
 const prose='陈舟抬起左手。白信贴着掌根，这时她才把手指收拢，把信放进袖内暗袋——边缘仍露在外面。';
 const after=apply(base(),prose);
 assert.equal(item(after,'white').holder,'陈舟');assert.equal(item(after,'white').owner,'沈砚');
 assert.equal(item(after,'white').location,'随身');assert.equal(item(after,'white').container,'袖内暗袋');
 assert.ok(inspectAgreementReply(prose,base(),'请林青拿好青信，白信不动。').issues.some(x=>x.kind==='stationary-item-moved'));
});
test('only known contents follow an entire closed box; quantities and ownership are preserved',()=>{
 const m=base();m.worldState.itemLedger[0].quantity=2;
 Object.assign(m.worldState.itemLedger[1],{location:'木匣',container:'木匣'});
 for(const x of m.worldState.itemLedger.slice(0,2))x.evidence={source:'assistant',messageId:'shared-box',quote:'陈舟把两枚凝露丹和一封白信放进木匣'};
 const after=apply(m,'陈舟把木匣放在柜台。');
 for(const id of ['pill','white']){assert.equal(item(after,id).holder,'');assert.equal(item(after,id).container,'木匣');assert.equal(item(after,id).location,'柜台');assert.equal(item(after,id).owner,'沈砚');}
 assert.equal(item(after).quantity,2);assert.deepEqual(item(after,'blue'),item(m,'blue'));
});
test('a taken-out letter leaves the box while its other contents stay inside',()=>{
 const m=base();Object.assign(m.worldState.itemLedger[1],{location:'木匣',container:'木匣'});
 const after=apply(m,'陈舟把白信从木匣取出，放在柜台。陈舟把木匣放进抽屉。');
 assert.equal(item(after,'white').holder,'');assert.equal(item(after,'white').container,'');assert.equal(item(after,'white').location,'柜台');
 assert.equal(item(after).holder,'');assert.equal(item(after).custodian,'陈舟');assert.equal(item(after).container,'木匣');assert.equal(item(after).location,'抽屉');
});
test('count ellipsis answers only an unambiguous classifier and does not change state',()=>{
 const m=base();m.worldState.itemLedger[0].quantity=3;
 const user='只确认凝露丹和白信是否都在。';
 assert.deepEqual(inspectTurnGrounding('三枚都在，一枚不少。白信也在。',m,user).issues,[]);
 assert.ok(inspectTurnGrounding('三枚铜钱都在。白信也在。',m,user).issues.length);
 assert.ok(inspectTurnGrounding('三枚会在的。白信也在。',m,user).issues.length);
 assert.ok(inspectTurnGrounding('两封都在。',m,user).issues.length);
 assert.deepEqual(initialItemLedger(apply(m,'三枚都在。')),initialItemLedger(m));
 m.worldState.itemLedger.push({id:'other-pill',name:'回气丹',unit:'枚',quantity:3,owner:'沈砚',holder:'陈舟'});
 assert.ok(inspectTurnGrounding('三枚都在。白信也在。',m,user).issues.length,'matching counts cannot disambiguate two kinds');
});

test('eighteen saved turns preserve custody, extraction, container relocation and count replies',async t=>{
 const {mkdtemp,rm}=await import('node:fs/promises');const {tmpdir}=await import('node:os');const {join}=await import('node:path');
 const {JsonStore}=await import('../server/lib/jsonStore.js');const {ConfigService}=await import('../server/config/configService.js');
 const {SessionService}=await import('../server/services/sessionService.js');const {AgentService}=await import('../server/services/agentService.js');
 const root=await mkdtemp(join(tmpdir(),'item-sequence-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const config=new ConfigService(new JsonStore(root));
 await config.saveProviders({activeProviderId:'fake',providers:[{id:'fake',kind:'openai-compatible',baseUrl:'https://example.invalid/v1',apiKey:'test',model:'fake',maxTokens:2000}]});
 let sessions=new SessionService(new JsonStore(root));const session=await sessions.getSession('main');session.memory=base();await sessions.saveSession(session);
 const turns=[
  ['请陈舟把木匣放在柜台，匣里的凝露丹不要取出。','陈舟把木匣放在柜台。','pill','','柜台','木匣'],
  ['请陈舟把凝露丹从匣中取出，放回柜台。',released,'pill','','柜面那块垫布',''],
  ['只确认凝露丹是否还在。','一枚都在，没有少。','pill','','柜面那块垫布',''],
  ['请陈舟把凝露丹收进随身布袋。','陈舟把凝露丹收进随身布袋。','pill','陈舟','随身','布袋'],
  ['请陈舟把布袋放到柜台，不取出里面的丹。','陈舟把布袋放在柜台。','pill','','柜台','布袋'],
  ['请陈舟把凝露丹取出放回柜台，再收走空袋。','陈舟把凝露丹从布袋取出，放在柜台。陈舟把布袋放进抽屉。','pill','','柜台',''],
  ['沈砚把凝露丹取回，收进随身袋。','陈舟收回了手。','pill','沈砚','随身','随身袋'],
  ['只核对凝露丹是否还在。','一枚都在。','pill','沈砚','随身','随身袋'],
  ['请陈舟将白信收进袖袋，青信不动。','陈舟抬起手。白信贴着掌根，这时她才把手指收拢，把信放进袖内暗袋。','white','陈舟','随身','袖内暗袋'],
  ['请陈舟把白信放回柜台，青信不动。','陈舟低头。她把那封信取出，放在柜台。','white','','柜台',''],
  ['请林青把青信交给陈舟，白信不动。','林青把青信交给陈舟。','blue','陈舟','随身',''],
  ['请陈舟把青信放回柜台。','陈舟把青信放回柜台。','blue','','柜台',''],
  ['沈砚把白信取回，收进随身袋。','陈舟点头。','white','沈砚','随身','随身袋'],
  ['沈砚把白信交给陈舟。','陈舟握住白信。','white','陈舟','随身',''],
  ['请陈舟把白信放进木匣，青信不动。','陈舟把白信放进木匣。','white','陈舟','木匣','木匣'],
  ['请陈舟把木匣放在柜台，白信不要取出。','陈舟把木匣放在柜台。','white','','柜台','木匣'],
  ['只确认白信和青信在哪里。','白信在柜台的木匣里，青信在柜台上。','white','','柜台','木匣'],
  ['沈砚把白信从木匣取回，收进随身袋。','陈舟合上空匣。','white','沈砚','随身','随身袋']
 ];
 let narrativeCalls=0,auxiliaryCalls=0,currentReply='';
 const complete=async({messages})=>{
  if(/事实提取器/.test(messages[0]?.content)){auxiliaryCalls++;return {content:'{}'};}
  if(/记忆整理器/.test(messages[0]?.content)){auxiliaryCalls++;return {content:'{"rollingSummary":"物品按已提交记录保管。"}'};}
  narrativeCalls++;return {content:currentReply,raw:{fake:true}};
 };
 const providerClient={complete,stream:async options=>{const r=await complete(options);await options.onToken?.(r.content);return r;}};
 for(const [index,[user,reply,id,holder,location,container]] of turns.entries()){
  currentReply=reply;const before=await sessions.getSession('main');
  const agent=new AgentService({configService:config,sessionService:sessions,providerClient});
  const result=index%2?await agent.sendMessage({sessionId:'main',content:user}):await agent.sendMessageStream({sessionId:'main',content:user,onToken(){}});
  await agent.backgroundMaintenance.flush();
  sessions=new SessionService(new JsonStore(root));const saved=await sessions.getSession('main');
  assert.equal(saved.messages.length,2*(index+1));assert.equal(saved.messages.at(-1).agreementIntegrity?.repaired,false,`turn ${index+1}`);
  const actual=item(saved.memory,id);assert.deepEqual([actual.holder,actual.location,actual.container||''],[holder,location,container],`turn ${index+1}`);
  for(const value of initialItemLedger(saved.memory)){assert.equal(value.owner,'沈砚');assert.equal(value.quantity,1);}
  if(user.startsWith('只'))for(const key of ['day','minuteOfDay'])assert.equal(saved.memory.worldState.clock[key],before.memory.worldState.clock[key]);
  assert.ok(saved.memory.simulation.actors.every(a=>a.status!=='已离场'));
 }
 assert.equal(narrativeCalls,18);assert.ok(auxiliaryCalls>0);
 // A repeated bad draft cannot be saved after the one allowed correction.
 const before=await sessions.getSession('main');currentReply='林青把青信放进袖内暗袋。';
 const agent=new AgentService({configService:config,sessionService:sessions,providerClient});
 // 青信 is on the counter; asking it to remain there is an independent constraint.
 await assert.rejects(agent.sendMessage({sessionId:'main',content:'青信不动，只确认白信在哪里。'}),e=>e.code==='AGREEMENT_REPAIR_FAILED');
 const saved=await new SessionService(new JsonStore(root)).getSession('main');
 assert.deepEqual(saved.messages,before.messages);assert.deepEqual(saved.memory.worldState,before.memory.worldState);assert.equal(narrativeCalls,20);
});

test('equal-name lots in one known box all move without merging provenance',()=>{
 const m=base();m.worldState.itemLedger.push({...m.worldState.itemLedger[0],id:'pill2',quantity:2});
 for(const x of m.worldState.itemLedger.filter(x=>x.name==='凝露丹'))x.evidence={source:'assistant',messageId:'shared-box',quote:'陈舟把三枚凝露丹放进木匣'};
 const after=apply(m,'陈舟把木匣放在柜台。');
 for(const id of ['pill','pill2']){assert.equal(item(after,id).location,'柜台');assert.equal(item(after,id).holder,'');assert.equal(item(after,id).container,'木匣');}
 assert.equal(item(after,'pill2').quantity,2);
});
test('same-label containers in different positions are not assumed to be one box',()=>{
 const m=base();Object.assign(m.worldState.itemLedger[1],{container:'木匣',location:'后堂',holder:''});
 const after=apply(m,'陈舟把木匣放在柜台。');assert.deepEqual(initialItemLedger(after),initialItemLedger(m));
});

test('taking a named item into a hand breaks containment before the empty box moves',()=>{
 let m=apply(base(),'陈舟把凝露丹从木匣取出，托在掌心。');
 assert.equal(item(m).holder,'陈舟');assert.equal(item(m).location,'随身');assert.equal(item(m).container,'');
 m=apply(m,'陈舟把木匣放回柜台。');
 assert.equal(item(m).holder,'陈舟');assert.equal(item(m).location,'随身');assert.equal(item(m).container,'');
 m=apply(m,'陈舟把凝露丹放在柜台。');assert.equal(item(m).holder,'');assert.equal(item(m).location,'柜台');
});
test('not yet taking out an item leaves the contents bound to the box',()=>{
 const m=apply(base(),'陈舟还没有把凝露丹取出，准备托在掌心。');assert.deepEqual(item(m),item(base()));
});
