import test from 'node:test';
import assert from 'node:assert/strict';
import { applyGroundedLedgerAction, groundTurnLedgerEnvelope, initialItemLedger } from '../server/simulation/groundedLedger.js';
import { adjudicateActionEnvelope } from '../server/simulation/worldStateArbiter.js';
import { inspectAgreementReply } from '../server/agent/agreementGuard.js';
import { actorPresenceEvents } from '../server/agent/sceneContinuity.js';
import { ensureSimulationMemory } from '../server/simulation/npcSimulation.js';
const base=()=>ensureSimulationMemory({worldState:{location:'药铺',protagonist:{name:'沈砚',inventory:['一枚凝露丹']},commitments:[{id:'p',title:'短存',terms:'免费保管一枚凝露丹，随时取回',counterparty:'陈舟',actor:'沈砚',status:'committed',history:[]}]},simulation:{actors:[{id:'chen',name:'陈舟',location:'药铺',status:'在场'},{id:'lin',name:'林青',location:'药铺',status:'在场'}]}});
const user='沈砚把一枚凝露丹放在柜台。短存现在可以实际收存，请陈舟把凝露丹放进木匣保管。';
const ctx=(content,id='1',u=user)=>({userMessage:{id:'u'+id,content:u},assistantMessage:{id:'a'+id,content}});
const apply=(memory,context)=>adjudicateActionEnvelope({memory,envelope:groundTurnLedgerEnvelope(memory,null,context),evidenceContext:context});
for (const verb of ['放到木匣正中','放进木匣','放入木匣','置于木匣']) test(`custody execution consumes the accepted receipt: ${verb}`,()=>{
 const m=base(),content=`陈舟把凝露丹${verb}。`,r=apply(m,ctx(content));
 assert.equal(r.memory.worldState.commitments[0].status,'executed');
 assert.equal(initialItemLedger(r.memory)[0].holder,'陈舟');
 assert.deepEqual(inspectAgreementReply(content,m,user).issues,[]);
 assert.equal(r.result.rejected.length,0);
});
test('completion claims, old receipts, wrong custodians and partial receipts cannot fulfill custody',()=>{
 for(const content of ['陈舟完成短存封存。','陈舟说：「陈舟把凝露丹放进木匣。」','陈舟准备把凝露丹放进木匣。','林青把凝露丹放进木匣。']){
  const r=apply(base(),ctx(content));assert.equal(r.memory.worldState.commitments[0].status,'committed',content);
 }
 const m=apply(base(),ctx('陈舟把凝露丹放进木匣。')).memory;m.worldState.commitments[0].status='committed';
 const action={type:'commitment.update',commitmentId:'p',status:'executed',evidence:{source:'assistant',quote:'陈舟把凝露丹放进木匣'}};
 assert.throws(()=>applyGroundedLedgerAction(m,action,ctx(action.evidence.quote,'later')),e=>e.code==='LEDGER_EXECUTION_REQUIRED');
 const partial=base();partial.worldState.commitments[0].terms='免费保管两枚凝露丹，随时取回';
 assert.equal(apply(partial,ctx('陈舟把凝露丹放进木匣。')).memory.worldState.commitments[0].status,'committed');
 const two=base();two.worldState.protagonist.inventory.push('白信');two.worldState.commitments[0].terms='免费保管凝露丹和白信，随时取回';
 assert.equal(apply(two,ctx('陈舟把凝露丹放进木匣。')).memory.worldState.commitments[0].status,'committed');
});
test('execution evidence must match an accepted current-turn item receipt and its final custody',()=>{
 const before=base(),content='陈舟把凝露丹放到木匣正中。陈舟把凝露丹放回柜台。';
 assert.equal(apply(before,ctx(content)).memory.worldState.commitments[0].status,'committed');
 const receipt=ctx('陈舟把凝露丹放进木匣。');const m=apply(before,receipt).memory;m.worldState.commitments[0].status='committed';
 const quote='陈舟完成短存封存';receipt.assistantMessage.content+='。'+quote;
 assert.throws(()=>applyGroundedLedgerAction(m,{type:'commitment.update',commitmentId:'p',status:'executed',evidence:{source:'assistant',quote}},receipt),e=>e.code==='LEDGER_EXECUTION_REQUIRED');
});
for(const motion of ['陈舟的手离开了抽屉','陈舟放下药秤。她的手离开了抽屉','陈舟的手离开药铺门框','陈舟的视线离开了柜台','陈舟的袖口没入抽屉','陈舟的手回到了柜台','陈舟没有离开药铺','陈舟离开了柜台，站到桌边'])test(`local or body movement does not create absence: ${motion}`,()=>{
 const content=`陈舟把凝露丹放进木匣。${motion}。`,r=apply(base(),ctx(content));
 assert.deepEqual(inspectAgreementReply(content,base(),user).issues,[]);
 assert.ok(!actorPresenceEvents(content,'陈舟',['陈舟','林青']).some(e=>e.status==='departed'), 'history must not poison later prompts');
 assert.notEqual(r.memory.simulation.actors.find(a=>a.id==='chen').status,'已离场');
});
for (const motion of ['陈舟离开了药铺','陈舟收回手，转身离开药铺','陈舟的手离开抽屉。陈舟离开药铺','陈舟没有碰抽屉，陈舟离开药铺','陈舟走出药铺','陈舟收起药秤。她离开药铺'])test(`a real exit remains blocked during custody: ${motion}`,()=>{
 assert.ok(inspectAgreementReply(`陈舟把凝露丹放进木匣。${motion}。`,base(),user).issues.some(e=>e.kind==='custodian-departure'));
});
test('saved multi-turn service keeps completion, hand movements, returns and actual departure consistent',async t=>{
 const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const {JsonStore}=await import('../server/lib/jsonStore.js'),{ConfigService}=await import('../server/config/configService.js');
 const {SessionService}=await import('../server/services/sessionService.js'),{AgentService}=await import('../server/services/agentService.js');
 const root=await mkdtemp(join(tmpdir(),'custody-evidence-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const config=new ConfigService(new JsonStore(root));await config.saveProviders({activeProviderId:'fake',providers:[{id:'fake',kind:'openai-compatible',baseUrl:'https://example.invalid/v1',apiKey:'fake',model:'fake'}]});
 let sessions=new SessionService(new JsonStore(root)),s=await sessions.getSession('main');s.memory=base();await sessions.saveSession(s);
 const turns=[
  [user,'陈舟把凝露丹放到木匣正中。陈舟的手离开了抽屉。','陈舟','木匣正中',false],
  ['请陈舟把木匣放在柜台，不要取出丹。','陈舟把木匣放在柜台。陈舟的视线离开了柜台。','','柜台',false],
  ['请陈舟把凝露丹取出，放在掌心。','陈舟把凝露丹从木匣取出，放在掌心。','陈舟','随身',false],
  ['请陈舟把空木匣放进抽屉，凝露丹不动。','陈舟把空木匣放进抽屉。陈舟的手离开了抽屉。','陈舟','随身',false],
  ['请陈舟把凝露丹放回柜台，我不接。','陈舟把凝露丹放回柜台。','','柜台',false],
  ['沈砚把凝露丹取回，收进随身袋。','陈舟收回了手。','沈砚','随身',false],
  ['请陈舟出门去东巷。','陈舟走出药铺。','沈砚','随身',true],
  ['只确认凝露丹还在吗，不推进剧情。','一枚都在。','沈砚','随身',true]
 ];
 let reply='',calls=0;const providerClient={complete:async({messages})=>{
  if(/事实提取器/u.test(messages[0]?.content))return {content:'{}'};
  if(/记忆整理器/u.test(messages[0]?.content))return {content:'{"rollingSummary":"丹已归还，陈舟出门。"}'};
  calls++;return {content:reply};
 }};
 for(const [i,[u,a,holder,location,away]] of turns.entries()){
  reply=a;const agent=new AgentService({configService:config,sessionService:sessions,providerClient});
  const result=await agent.sendMessage({sessionId:'main',content:u});await agent.backgroundMaintenance.flush();
  sessions=new SessionService(new JsonStore(root));s=await sessions.getSession('main');
  assert.equal(s.messages.length,2*(i+1));assert.equal(result.reply.agreementIntegrity.repaired,false,`turn ${i+1}`);
  assert.equal(s.memory.worldState.commitments[0].status,'executed');
  const item=initialItemLedger(s.memory)[0];assert.equal(item.holder,holder);assert.equal(item.location,location);assert.equal(item.owner,'沈砚');
  assert.equal(s.memory.simulation.actors.find(x=>x.id==='chen').status==='已离场',away,`turn ${i+1} presence`);
  if(!away)assert.ok(!s.memory.sceneContinuity?.actors.some(x=>x.actor==='陈舟'&&x.status==='departed'));
 }
 assert.equal(calls,8);
});
