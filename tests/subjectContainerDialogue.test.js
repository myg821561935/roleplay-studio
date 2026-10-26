import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectAgreementReply} from '../server/agent/agreementGuard.js';
import {buildSceneContinuity} from '../server/agent/sceneContinuity.js';
import {inspectQuestionAttribution} from '../server/agent/questionHistory.js';
import {renderTurnGrounding} from '../server/agent/turnGrounding.js';
import {groundTurnLedgerEnvelope,applyGroundedLedgerAction,initialItemLedger} from '../server/simulation/groundedLedger.js';
import {ensureSimulationMemory} from '../server/simulation/npcSimulation.js';
import {parseFactExtractionResult} from '../server/agent/factExtractor.js';
import {buildOpenAICompatibleRequest} from '../server/provider/openaiCompatible.js';
const base=()=>ensureSimulationMemory({worldState:{location:'药铺',protagonist:{name:'沈砚',inventory:[]},itemLedger:[{id:'pill',name:'凝露丹',quantity:1,owner:'沈砚',holder:'陈舟',location:'青瓷匣',container:'青瓷匣'}],commitments:[{id:'p',title:'短存',terms:'免费保管凝露丹，随时取回',counterparty:'陈舟',actor:'沈砚',status:'executed',history:[]}]},simulation:{actors:[{id:'chen',name:'陈舟',location:'药铺',status:'在场'}]}});
const project=(m,content,user='等一下。')=>{
 const context={userMessage:{id:'u',content:user},assistantMessage:{id:'a',content}};
 for(const action of groundTurnLedgerEnvelope(m,null,context)?.actions||[])try{applyGroundedLedgerAction(m,action,context);}catch{}
 return m;
};
for(const subject of ['汉子','过路客人','灰袍男子','顾客'])test(`unknown ${subject} interrupts inherited departure subject`,()=>{
 const content=`陈舟收起药秤。${subject}接了香，道声谢，出门去了。`;
 assert.deepEqual(inspectAgreementReply(content,base(),'等一下。').issues,[]);
 assert.ok(inspectAgreementReply(content+'陈舟出门去了。',base(),'等一下。').issues.some(x=>x.kind==='custodian-departure'));
});
for(const subject of ['陈舟的目光','陈舟的视线','她的目光','陈舟的手'])test(`${subject} landing cannot move an item`,()=>{
 const before=base(),content=`陈舟收起药秤。${subject}落在青瓷匣正中。`;
 assert.deepEqual(initialItemLedger(project(base(),content)),initialItemLedger(before));
 const action={type:'item.move',itemId:'pill',quantity:1,actor:'陈舟',holder:'陈舟',location:'青瓷匣正中',evidence:{source:'assistant',quote:content.split('。')[1]}};
 assert.throws(()=>applyGroundedLedgerAction(before,action,{userMessage:{id:'u',content:'等一下'},assistantMessage:{id:'a',content}}),e=>e.code==='LEDGER_EVENT_NOT_EXECUTED');
});
test('ceramic box identity and contents move together without changing ownership',()=>{
 const m=project(base(),'陈舟把青瓷匣放在柜台。');const p=initialItemLedger(m)[0];
 assert.deepEqual([p.holder,p.location,p.container,p.owner],['','柜台','青瓷匣','沈砚']);
 assert.deepEqual(inspectAgreementReply('陈舟把青瓷匣放在柜台。',base(),'请陈舟把整只青瓷匣放到柜台，不取出丹。').issues,[]);
});
test('specified container cannot be substituted; partial unnamed relocation is not accepted as completed',()=>{
 const m=base();m.worldState.itemLedger[0].holder='';m.worldState.itemLedger[0].location='柜台';m.worldState.itemLedger[0].container='';
 assert.ok(inspectAgreementReply('陈舟把凝露丹放进青瓷匣。',m,'请陈舟把凝露丹放进木匣。').issues.some(x=>x.kind==='requested-container-mismatch'));
 assert.ok(inspectAgreementReply('陈舟端起匣子。',base(),'请陈舟把整只青瓷匣搬到柜台。').issues.some(x=>x.kind==='container-move-unresolved'));
 assert.match(renderTurnGrounding(m,'请陈舟把这枚丹放进木匣。'),/陈舟把凝露丹放进木匣/);
});
test('question attribution is recorded from accepted dialogue, never inverted by recap',()=>{
 const m=base(),messages=[{id:'q1',role:'assistant',content:'陈舟放下药秤。她抬眼。「我只是想知道，这丹在到你手上之前，经过了谁的手。」'}];
 m.sceneContinuity=buildSceneContinuity({messages,memory:m});assert.equal(m.sceneContinuity.questions[0].speaker,'陈舟');
 const claim='陈舟说：「你方才问我这丹之前经过了谁的手，我答不上来。」';
 assert.ok(inspectAgreementReply(claim,m,'继续。').issues.some(x=>x.kind==='question-speaker-reversed'));
 assert.deepEqual(inspectQuestionAttribution('陈舟说：「方才是我问你，经过了谁的手。」',m),[]);
 assert.deepEqual(inspectQuestionAttribution(claim,m,'这丹之前经过了谁的手？'),[]);
 const statement=buildSceneContinuity({messages:[{id:'s1',role:'assistant',content:'陈舟说：「你什么时候来取，我都给你。什么都没接过。」'}],memory:m});assert.deepEqual(statement.questions,[]);
 const hidden=buildSceneContinuity({messages:[{...messages[0],excluded:true}],memory:m});assert.deepEqual(hidden.questions,[]);
});
test('strict fact validation rejects invalid syntax/schema instead of accepting an empty result',()=>{
 for(const raw of ['not json','{"obligations":[{},"worldBook":[]}','[]','{"memoryCards":{}}','{"worldState":[]}'])assert.throws(()=>parseFactExtractionResult(raw,{strict:true}),/FACT_OUTPUT_INVALID/);
 assert.deepEqual(parseFactExtractionResult('{}',{strict:true}),{});
 const provider={baseUrl:'https://api.deepseek.com',apiKey:'test',model:'test',responseFormat:'json_object'};
 assert.deepEqual(JSON.parse(buildOpenAICompatibleRequest({provider,messages:[{role:'user',content:'JSON {}'}]}).init.body).response_format,{type:'json_object'});
 assert.equal(JSON.parse(buildOpenAICompatibleRequest({provider:{...provider,responseFormat:undefined},messages:[]}).init.body).response_format,undefined);
});

test('eighteen real service commits reload subject, ceramic custody, questions and JSON maintenance',async t=>{
 const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const {JsonStore}=await import('../server/lib/jsonStore.js'),{ConfigService}=await import('../server/config/configService.js');
 const {SessionService}=await import('../server/services/sessionService.js'),{AgentService}=await import('../server/services/agentService.js');
 const root=await mkdtemp(join(tmpdir(),'subject-dialogue-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const config=new ConfigService(new JsonStore(root));await config.saveProviders({activeProviderId:'fake',providers:[{id:'fake',kind:'openai-compatible',baseUrl:'https://api.deepseek.com',apiKey:'fake',model:'fake'}]});
 let sessions=new SessionService(new JsonStore(root)),s=await sessions.getSession('main');s.memory=base();await sessions.saveSession(s);
 const turns=[
 ['等一下。','陈舟收起药秤。汉子接了香，道声谢，出门去了。','陈舟','青瓷匣'],
 ['继续。','陈舟抬眼。「这丹之前经过了谁的手？」','陈舟','青瓷匣'],
 ['先等一下。','陈舟说：「刚才是我问你，这丹之前经过了谁的手。」陈舟的目光落在青瓷匣上。','陈舟','青瓷匣'],
 ['请陈舟把整只青瓷匣搬到柜台。','陈舟把青瓷匣放在柜台。','','青瓷匣'],
 ['请陈舟把凝露丹取出放在掌心。','陈舟把凝露丹从青瓷匣取出，放在掌心。','陈舟',''],
 ['请陈舟把凝露丹放进青瓷匣。','陈舟把凝露丹放进青瓷匣。','陈舟','青瓷匣'],
 ['请陈舟把整只青瓷匣放在柜台。','陈舟把青瓷匣放在柜台。','','青瓷匣'],
 ['只确认凝露丹还在吗？','凝露丹还在柜台上的青瓷匣里。','','青瓷匣'],
 ['请陈舟把凝露丹取出放回柜台，再收走空匣。','陈舟把凝露丹从青瓷匣取出，放在柜台。陈舟把空青瓷匣放进抽屉。','',''],
 ['请陈舟把凝露丹放进木匣。','陈舟把凝露丹放进木匣。','陈舟','木匣'],
 ['请陈舟把整只木匣搬到柜台。','陈舟把木匣放在柜台。','','木匣'],
 ['请陈舟把凝露丹取出放在掌心。','陈舟把凝露丹从木匣取出，放在掌心。','陈舟',''],
 ['请陈舟把凝露丹放回柜台。','陈舟把凝露丹放回柜台。','',''],
 ['沈砚把凝露丹取回，收进随身袋。','陈舟点头。','沈砚','随身袋'],
 ['请陈舟出门去东巷。','陈舟走出药铺。','沈砚','随身袋'],
 ['只确认凝露丹还在吗？','凝露丹仍在沈砚的随身袋里。','沈砚','随身袋'],
 ['等待陈舟回来。','陈舟回到药铺。','沈砚','随身袋'],
 ['陈舟之前问过这丹经过谁的手吗？','陈舟说：「是我问过你的。」','沈砚','随身袋']
 ];
 let reply='',calls=0,aux=0;const providerClient={complete:async({messages,provider})=>{
  if(/事实提取器|记忆整理器/u.test(messages[0]?.content)){aux++;assert.equal(provider.responseFormat,'json_object');return {content:/事实提取器/u.test(messages[0].content)?'{}':'{"rollingSummary":"丹已归还，陈舟返回。"}'};}
  assert.equal(provider.responseFormat,undefined);calls++;return {content:reply};
 }};
 for(const [i,[user,answer,holder,container]]of turns.entries()){
  reply=answer;const agent=new AgentService({configService:config,sessionService:sessions,providerClient});
  const result=await agent.sendMessage({sessionId:'main',content:user}).catch(e=>{e.message=`turn ${i+1}: ${e.message}`;throw e;});await agent.backgroundMaintenance.flush();
  sessions=new SessionService(new JsonStore(root));s=await sessions.getSession('main');
  assert.equal(s.messages.length,2*(i+1));assert.equal(result.reply.agreementIntegrity.repaired,false,`turn ${i+1}`);
  const item=initialItemLedger(s.memory)[0];assert.equal(item.holder,holder,`turn ${i+1}`);assert.equal(item.container||'',container,`turn ${i+1}`);assert.equal(item.owner,'沈砚');
  if(i<14)assert.notEqual(s.memory.simulation.actors[0].status,'已离场');
 }
 assert.equal(calls,18);assert.ok(aux>0);
 const before=structuredClone(s.memory.worldState),agent=new AgentService({configService:config,sessionService:sessions,providerClient:{complete:async()=>({content:'{"worldState":'})}});
 await agent.tryExtractFacts({session:s,provider:{baseUrl:'https://api.deepseek.com'}});
 assert.equal(s.memory.lastFactExtractionError,'FACT_OUTPUT_INVALID_JSON');assert.deepEqual(s.memory.worldState,before);
});
