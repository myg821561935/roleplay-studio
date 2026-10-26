import test from 'node:test';
import assert from 'node:assert/strict';
import {groundTurnLedgerEnvelope,applyGroundedLedgerAction,initialItemLedger} from '../server/simulation/groundedLedger.js';
import {adjudicateActionEnvelope} from '../server/simulation/worldStateArbiter.js';
import {activeCustodyCommitments} from '../server/simulation/commitmentAvailability.js';
import {inspectAgreementReply} from '../server/agent/agreementGuard.js';
import {ensureSimulationMemory} from '../server/simulation/npcSimulation.js';
const base=()=>ensureSimulationMemory({worldState:{location:'药铺',protagonist:{name:'沈砚',inventory:[]},itemLedger:[{id:'pill',name:'凝露丹',quantity:1,owner:'沈砚',holder:'陈舟',custodian:'陈舟',location:'木匣',container:'木匣'}],commitments:[{id:'p',title:'短存',terms:'陈舟保管凝露丹，沈砚随时可取回',counterparty:'陈舟',actor:'沈砚',status:'executed',history:[]}]},simulation:{actors:[{id:'chen',name:'陈舟',location:'药铺',status:'在场'}]}});
const item=m=>initialItemLedger(m)[0];
function apply(m,user,content,id){const c={userMessage:{id:'u'+id,content:user},assistantMessage:{id:'a'+id,content}},e=groundTurnLedgerEnvelope(m,null,c);return e?adjudicateActionEnvelope({memory:m,envelope:e,evidenceContext:c}).memory:m;}
test('a closed box in a fixed drawer has no physical holder but retains retrieval responsibility',()=>{
 let m=apply(base(),'请陈舟把木匣放进抽屉。','陈舟把木匣放进抽屉。',1);
 assert.deepEqual([item(m).holder,item(m).custodian,item(m).location,item(m).container,item(m).owner],['','陈舟','抽屉','木匣','沈砚']);
 assert.equal(activeCustodyCommitments(m).length,1);
 assert.ok(inspectAgreementReply('陈舟离开了药铺。',m,'继续。').issues.some(x=>x.kind==='custodian-departure'));
 m=apply(m,'请陈舟把凝露丹取出，托在掌心。','陈舟把凝露丹从木匣取出，托在掌心。',2);
 assert.deepEqual([item(m).holder,item(m).custodian,item(m).location,item(m).container||''],['陈舟','陈舟','随身','']);
 m=apply(m,'沈砚把凝露丹取回，收进随身袋。','陈舟点头。',3);
 assert.deepEqual([item(m).holder,item(m).custodian,item(m).location,item(m).container],['沈砚','','随身','随身袋']);
 assert.equal(activeCustodyCommitments(m).length,0);
});
test('loose item in a fixed drawer is not physically held but retains custodian',()=>{
 const m=base();Object.assign(m.worldState.itemLedger[0],{location:'随身',container:''});
 const result=apply(m,'请陈舟把凝露丹放进抽屉。','陈舟把凝露丹放进抽屉。',1);
 assert.deepEqual([item(result).holder,item(result).custodian,item(result).location,item(result).container||''],['','陈舟','抽屉','']);
 assert.equal(activeCustodyCommitments(result).length,1);
});
test('explicit storage by the custodian in a drawer can complete the commitment',()=>{
 const m=base();m.worldState.commitments[0].status='committed';Object.assign(m.worldState.itemLedger[0],{holder:'',custodian:'',location:'柜台',container:''});
 const content='陈舟把凝露丹放进抽屉。',result=apply(m,'短存现在可以实际收存，请陈舟把凝露丹放进抽屉。',content,1);
 assert.deepEqual([item(result).holder,item(result).custodian,item(result).location],['','陈舟','抽屉']);
 assert.equal(result.worldState.commitments[0].status,'executed');
});
test('a model action claiming a hand holder for a box actually placed in a drawer is normalized at adjudication',()=>{
 const m=base(),content='陈舟把木匣放进抽屉。',action={type:'item.move',itemId:'pill',quantity:1,actor:'陈舟',holder:'陈舟',location:'抽屉',container:'木匣',evidence:{source:'assistant',quote:content.slice(0,-1)}};
 applyGroundedLedgerAction(m,action,{userMessage:{id:'u',content:'请陈舟把木匣放进抽屉。'},assistantMessage:{id:'a',content}});
 assert.deepEqual([item(m).holder,item(m).custodian,item(m).location,item(m).container],['','陈舟','抽屉','木匣']);
});
test('a carried pouch remains physically held',()=>{
 const result=apply(base(),'请陈舟将凝露丹取出放进随身布袋。','陈舟把凝露丹从木匣取出，收进随身布袋。',1);
 assert.deepEqual([item(result).holder,item(result).custodian,item(result).location,item(result).container],['陈舟','陈舟','随身','布袋']);
});
test('an active custody promise remains while the item rests on the counter, until the owner retrieves it',()=>{
 let m=apply(base(),'请陈舟把凝露丹放在柜台，我暂时不取，请继续保管。','陈舟把凝露丹放在柜台。她说：「我继续替你保管。」',1);
 assert.deepEqual([item(m).holder,item(m).custodian,item(m).location],['','陈舟','柜台']);assert.equal(activeCustodyCommitments(m).length,1);
 assert.ok(inspectAgreementReply('陈舟离开了药铺。',m,'继续。').issues.some(x=>x.kind==='custodian-departure'));
 m=apply(m,'沈砚把凝露丹取回。','陈舟点头。',2);
 assert.equal(item(m).holder,'沈砚');assert.equal(item(m).custodian,'');assert.equal(activeCustodyCommitments(m).length,0);
});
test('an ordinary placement with no commitment or request to keep custody does not invent one',()=>{
 const m=base();m.worldState.commitments=[];
 const after=apply(m,'请陈舟把凝露丹放在柜台。','陈舟把凝露丹放在柜台。',1);
 assert.deepEqual([item(after).holder,item(after).custodian,item(after).location],['','','柜台']);
});
test('an explicit request to continue custody is preserved even without a structured promise',()=>{
 const m=base();m.worldState.commitments=[];
 const after=apply(m,'请陈舟把凝露丹放在柜台，仍由陈舟保管。','陈舟把凝露丹放在柜台。',1);
 assert.deepEqual([item(after).holder,item(after).custodian,item(after).location],['','陈舟','柜台']);
});
for(const ending of ['小心托在两掌之间','稳稳托住'])test(`taking an item from a drawer and ${ending} actually updates palm custody`,()=>{
 const m=base();Object.assign(m.worldState.itemLedger[0],{holder:'',location:'抽屉',container:'',custodian:'陈舟'});
 const content=`陈舟从抽屉取出凝露丹，${ending}。`,after=apply(m,'请陈舟把凝露丹取出托在手中。',content,1);
 assert.deepEqual([item(after).holder,item(after).location,item(after).container||''],['陈舟','随身','']);
});
for(const content of ['陈舟从抽屉取出凝露丹，小心托在两掌之间。','陈舟从抽屉取出凝露丹，稳稳托住。','陈舟从抽屉取出凝露丹。','陈舟从抽屉取出凝露丹，放在抽屉旁。'])test(`a model cannot cite the source drawer as the destination: ${content}`,()=>{
 const m=base();Object.assign(m.worldState.itemLedger[0],{holder:'',location:'抽屉',container:'',custodian:'陈舟'});const before=structuredClone(m);
 const action={type:'item.move',itemId:'pill',quantity:1,actor:'陈舟',holder:'陈舟',location:'抽屉',evidence:{source:'assistant',quote:content.slice(0,-1)}};
 assert.throws(()=>applyGroundedLedgerAction(m,action,{userMessage:{id:'u',content:'继续。'},assistantMessage:{id:'a',content}}),e=>e.code==='LEDGER_LOCATION_SOURCE_ONLY');assert.deepEqual(m,before);
});
test('an explicitly returned item can be placed back in its source drawer',()=>{
 const m=base();Object.assign(m.worldState.itemLedger[0],{holder:'',location:'抽屉',container:'',custodian:'陈舟'});
 const content='陈舟从抽屉取出凝露丹，又把凝露丹放回抽屉。';
 const action={type:'item.move',itemId:'pill',quantity:1,actor:'陈舟',holder:'',location:'抽屉',evidence:{source:'assistant',quote:content.slice(0,-1)}};
 assert.throws(()=>applyGroundedLedgerAction(m,action,{userMessage:{id:'u',content:'继续。'},assistantMessage:{id:'a',content}}),e=>e.code==='LEDGER_DUPLICATE_TRANSITION');
});
test('saved service turns reload drawer custody, later palm retrieval, and player return',async t=>{
 const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const {JsonStore}=await import('../server/lib/jsonStore.js'),{ConfigService}=await import('../server/config/configService.js');
 const {SessionService}=await import('../server/services/sessionService.js'),{AgentService}=await import('../server/services/agentService.js');
 const root=await mkdtemp(join(tmpdir(),'drawer-custody-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const config=new ConfigService(new JsonStore(root));await config.saveProviders({activeProviderId:'fake',providers:[{id:'fake',kind:'openai-compatible',baseUrl:'https://example.invalid/v1',apiKey:'fake',model:'fake'}]});
 let sessions=new SessionService(new JsonStore(root)),session=await sessions.getSession('main');session.memory=base();await sessions.saveSession(session);
 const turns=[['请陈舟把木匣放进抽屉。','陈舟把木匣放进抽屉。','','陈舟','抽屉','木匣'],['请陈舟把凝露丹从木匣取出，托在掌心。','陈舟把凝露丹从木匣取出，托在掌心。','陈舟','陈舟','随身',''],['沈砚把凝露丹取回，收进随身袋。','陈舟点头。','沈砚','','随身','随身袋']];
 let reply='',calls=0;const providerClient={complete:async({messages})=>{if(/事实提取器/u.test(messages[0]?.content))return {content:'{}'};if(/记忆整理器/u.test(messages[0]?.content))return {content:'{"rollingSummary":"凝露丹已归还。"}'};calls++;return {content:reply};}};
 for(const [i,[user,content,holder,custodian,location,container]]of turns.entries()){
  reply=content;const agent=new AgentService({configService:config,sessionService:sessions,providerClient});await agent.sendMessage({sessionId:'main',content:user});await agent.backgroundMaintenance.flush();
  sessions=new SessionService(new JsonStore(root));session=await sessions.getSession('main');const current=item(session.memory);
  assert.deepEqual([current.holder,current.custodian,current.location,current.container||''],[holder,custodian,location,container],`turn ${i+1}`);
  assert.equal(session.messages.length,2*(i+1));assert.equal(activeCustodyCommitments(session.memory).length,i<2?1:0);
 }
 assert.equal(calls,3);
});
