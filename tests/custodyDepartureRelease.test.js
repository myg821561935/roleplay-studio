import test from 'node:test';
import assert from 'node:assert/strict';
import {ensureSimulationMemory} from '../server/simulation/npcSimulation.js';
import {groundTurnLedgerEnvelope,applyGroundedLedgerAction,initialItemLedger} from '../server/simulation/groundedLedger.js';
import {adjudicateActionEnvelope} from '../server/simulation/worldStateArbiter.js';
import {activeCustodyCommitments} from '../server/simulation/commitmentAvailability.js';
import {inspectAgreementReply} from '../server/agent/agreementGuard.js';
const base=()=>ensureSimulationMemory({worldState:{location:'药铺',protagonist:{name:'沈砚',inventory:[]},itemLedger:[{id:'white',name:'白信',quantity:1,owner:'沈砚',holder:'陈舟',custodian:'陈舟',location:'随身'}],commitments:[{id:'p',title:'短存',terms:'陈舟保管白信，沈砚随时可取回',counterparty:'陈舟',actor:'沈砚',status:'executed',history:[]}]},simulation:{actors:[{id:'chen',name:'陈舟',location:'药铺',status:'在场'},{id:'lin',name:'林青',location:'药铺',status:'在场'}]}});
const user='请陈舟把白信放回柜台，然后出门去东巷，我留在这里。';
const response='陈舟把白信放回柜台。陈舟走出药铺。';
function project(m,request,content){const context={userMessage:{id:'u',content:request},assistantMessage:{id:'a',content}},envelope=groundTurnLedgerEnvelope(m,null,context);return envelope?adjudicateActionEnvelope({memory:m,envelope,evidenceContext:context}):{memory:m,result:{accepted:[],rejected:[]}};}
const item=m=>initialItemLedger(m).find(x=>x.id==='white');
const blocked=(m,request,content)=>inspectAgreementReply(content,m,request).issues.some(x=>x.kind==='custodian-departure');
test('explicitly authorized departure after actual placement is accepted and saved as released custody',()=>{
 const m=base();assert.equal(blocked(m,user,response),false);
 const r=project(m,user,response);assert.deepEqual([item(r.memory).holder,item(r.memory).custodian,item(r.memory).location],['','','柜台']);
 assert.equal(activeCustodyCommitments(r.memory).length,0);assert.equal(r.memory.simulation.actors.find(x=>x.name==='陈舟').status,'已离场');assert.equal(r.result.rejected.length,0);
});
test('a unique, concrete letter alias can ground the requested completed placement',()=>{
 const m=base(),content='陈舟把这封信放回柜台。陈舟走出药铺。';
 assert.equal(blocked(m,user,content),false);const r=project(m,user,content);
 assert.equal(item(r.memory).custodian,'');assert.equal(r.memory.simulation.actors.find(x=>x.name==='陈舟').status,'已离场');
});
test('an ambiguous alias cannot decide which of two held letters was placed',()=>{
 const m=base();m.worldState.itemLedger.push({id:'blue',name:'青信',quantity:1,owner:'沈砚',holder:'陈舟',custodian:'陈舟',location:'随身'});
 const content='陈舟把这封信放回柜台。陈舟走出药铺。';assert.equal(blocked(m,user,content),true);
 const r=project(m,user,content);assert.equal(item(r.memory).custodian,'陈舟');assert.notEqual(r.memory.simulation.actors[0].status,'已离场');
});
for(const [label,request,content] of [
 ['no placement',user,'陈舟走出药铺。'],
 ['not placed',user,'陈舟把白信举在柜台上方，没有放下。陈舟走出药铺。'],
 ['departure first',user,'陈舟走出药铺。陈舟把白信放回柜台。'],
 ['explicit denial','请陈舟把白信放回柜台，然后不要出门。',response],
 ['contradictory later denial','请陈舟把白信放回柜台，然后出门，但不要离开药铺。',response],
 ['denied placement','请陈舟不要把白信放回柜台，然后出门。',response],
 ['conditional','如果天亮，请陈舟把白信放回柜台，然后出门。',response],
 ['continue custody','请陈舟把白信放回柜台，然后出门，但仍由陈舟继续保管。',response],
 ['another actor is authorized','请陈舟把白信放回柜台，然后林青出门。',response],
 ['no authorization','请陈舟把白信放回柜台。',response],
 ['wrong surface',user,'陈舟把白信放在桌面。陈舟走出药铺。'],
 ['other item',user,'陈舟把青信放回柜台。陈舟走出药铺。']
])test(`cannot release custody for ${label}`,()=>{
 const m=base();assert.equal(blocked(m,request,content),true);
 const r=project(m,request,content);assert.equal(activeCustodyCommitments(r.memory).length,1);assert.notEqual(r.memory.simulation.actors.find(x=>x.name==='陈舟').status,'已离场');
});
test('authorizing another person to leave does not cancel the custodian responsibility',()=>{
 const m=base(),request='请陈舟把白信放回柜台，然后林青出门。',content='陈舟把白信放回柜台。林青走出药铺。';
 assert.equal(blocked(m,request,content),false);const r=project(m,request,content);
 assert.equal(item(r.memory).custodian,'陈舟');assert.equal(activeCustodyCommitments(r.memory).length,1);assert.equal(r.memory.simulation.actors.find(x=>x.name==='林青').status,'已离场');
});
test('another person leaving does not discharge the named custodian who stays',()=>{
 const m=base(),content='陈舟把白信放回柜台。林青走出药铺。';
 const r=project(m,user,content);assert.equal(item(r.memory).custodian,'陈舟');assert.equal(activeCustodyCommitments(r.memory).length,1);
 assert.equal(r.memory.simulation.actors.find(x=>x.name==='陈舟').status,'在场');assert.equal(r.memory.simulation.actors.find(x=>x.name==='林青').status,'已离场');
});
for(const intermediate of ['林青从门口进来，她走出药铺','林青站在门口，她走出药铺','林青看向沈砚，她走出药铺'])test(`another named actor followed by a pronoun cannot release custody: ${intermediate}`,()=>{
 const m=base(),content=`陈舟把白信放回柜台。${intermediate}。`;
 const r=project(m,user,content);
 assert.equal(item(r.memory).custodian,'陈舟');assert.equal(activeCustodyCommitments(r.memory).length,1);
 assert.equal(r.memory.simulation.actors.find(x=>x.name==='陈舟').status,'在场');
 assert.equal(r.memory.simulation.actors.find(x=>x.name==='林青').status,'已离场');
});
test('the actual named custodian departure after a different person remains valid',()=>{
 const m=base(),content='陈舟把白信放回柜台。林青从门口进来，她走出药铺。陈舟走出药铺。';
 const r=project(m,user,content);assert.equal(item(r.memory).custodian,'');assert.equal(activeCustodyCommitments(r.memory).length,0);
 assert.equal(r.memory.simulation.actors.find(x=>x.name==='陈舟').status,'已离场');
});
test('an actual authorized reposition can release custody even when the coarse position is unchanged',()=>{
 const m=base();Object.assign(m.worldState.itemLedger[0],{holder:'',location:'柜台'});
 assert.equal(blocked(m,user,response),false);const r=project(m,user,response);
 assert.deepEqual([item(r.memory).holder,item(r.memory).custodian,item(r.memory).location],['','','柜台']);
 assert.equal(activeCustodyCommitments(r.memory).length,0);assert.equal(r.memory.simulation.actors[0].status,'已离场');
});
test('unchanged location and responsibility remains a duplicate without authorized departure',()=>{
 const m=base();Object.assign(m.worldState.itemLedger[0],{holder:'',location:'柜台'});
 const content='陈舟把白信放回柜台。',action={id:'same',type:'item.move',itemId:'white',quantity:1,actor:'陈舟',holder:'',location:'柜台',evidence:{source:'assistant',quote:'陈舟把白信放回柜台'}};
 const before=structuredClone(m);assert.throws(()=>applyGroundedLedgerAction(m,action,{userMessage:{id:'u',content:'请陈舟把白信放回柜台。'},assistantMessage:{id:'a',content}}),e=>e.code==='LEDGER_DUPLICATE_TRANSITION');
 assert.deepEqual(m,before);
});
for(const location of ['柜台下','柜台底下','柜台下面','柜台内','柜台里面','柜台侧边','柜台上方','柜台旁边'])test(`an object at ${location} is not a release on the counter`,()=>{
 const m=base(),content=`陈舟把白信放在${location}。陈舟走出药铺。`;
 const r=project(m,user,content);
 assert.equal(activeCustodyCommitments(r.memory).length,1);assert.notEqual(r.memory.simulation.actors[0].status,'已离场');
 assert.equal(blocked(m,user,content),true);
});
for(const location of ['柜台','柜台上','柜台上面','柜台靠里侧'])test(`an object placed at ${location} is available on the requested counter`,()=>{
 const m=base(),content=`陈舟把白信放在${location}。陈舟走出药铺。`;
 const r=project(m,user,content);assert.equal(activeCustodyCommitments(r.memory).length,0);assert.equal(r.memory.simulation.actors[0].status,'已离场');
});
test('a placement followed by departure in the same sentence releases custody',()=>{
 const m=base(),content='陈舟把白信放回柜台，随后她走出药铺。';
 assert.equal(blocked(m,user,content),false);const r=project(m,user,content);
 assert.equal(item(r.memory).custodian,'');assert.equal(r.memory.simulation.actors.find(x=>x.name==='陈舟').status,'已离场');
});
test('a second item still under the same promise prevents the custodian leaving',()=>{
 const m=base();m.worldState.itemLedger.push({id:'blue',name:'青信',quantity:1,owner:'沈砚',holder:'陈舟',custodian:'陈舟',location:'随身'});m.worldState.commitments[0].terms='陈舟保管白信和青信，沈砚随时可取回';
 assert.equal(blocked(m,user,response),true);const r=project(m,user,response);assert.equal(item(r.memory).custodian,'');assert.equal(activeCustodyCommitments(r.memory)[0].items[0].name,'青信');assert.notEqual(r.memory.simulation.actors[0].status,'已离场');
});
test('a whole box is not the requested loose item placed on the counter',()=>{
 const m=base();Object.assign(m.worldState.itemLedger[0],{location:'木匣',container:'木匣'});
 const content='陈舟把木匣放回柜台。陈舟走出药铺。';assert.equal(blocked(m,user,content),true);const r=project(m,user,content);assert.equal(activeCustodyCommitments(r.memory).length,1);
});

test('four service turns save and reload explicitly authorized release, departure, return and player pickup',async t=>{
 const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const {JsonStore}=await import('../server/lib/jsonStore.js'),{ConfigService}=await import('../server/config/configService.js');
 const {SessionService}=await import('../server/services/sessionService.js'),{AgentService}=await import('../server/services/agentService.js');
 const root=await mkdtemp(join(tmpdir(),'custody-release-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const config=new ConfigService(new JsonStore(root));await config.saveProviders({activeProviderId:'fake',providers:[{id:'fake',kind:'openai-compatible',baseUrl:'https://example.invalid/v1',apiKey:'fake',model:'fake'}]});
 let sessions=new SessionService(new JsonStore(root)),s=await sessions.getSession('main');s.memory=base();await sessions.saveSession(s);
 const turns=[
  [user,response,'','柜台',true],
  ['只核对白信还在吗，不推进剧情。','白信还在柜台。','','柜台',true],
  ['我在药铺等待陈舟回来。','陈舟回到药铺。','','柜台',false],
  ['沈砚把白信取回。','陈舟点头。','沈砚','随身',false]
 ];
 let reply='',calls=0;const providerClient={complete:async({messages})=>{
  if(/事实提取器/u.test(messages[0]?.content))return {content:'{}'};
  if(/记忆整理器/u.test(messages[0]?.content))return {content:'{"rollingSummary":"白信在柜台，陈舟按要求出门又回来。"}'};
  calls++;return {content:reply};
 }};
 for(const [i,[request,content,holder,location,away]] of turns.entries()){
  reply=content;const agent=new AgentService({configService:config,sessionService:sessions,providerClient});const result=await agent.sendMessage({sessionId:'main',content:request});await agent.backgroundMaintenance.flush();
  sessions=new SessionService(new JsonStore(root));s=await sessions.getSession('main');assert.equal(s.messages.length,2*(i+1));assert.equal(result.reply.agreementIntegrity.repaired,false);
  assert.deepEqual([item(s.memory).holder,item(s.memory).custodian,item(s.memory).location],[holder,'',location]);
  assert.equal(s.memory.simulation.actors.find(x=>x.name==='陈舟').status==='已离场',away);assert.equal(activeCustodyCommitments(s.memory).length,0);
 }
 assert.equal(calls,4);
});
test('service saves and reloads an authorized release when the item was already on the counter',async t=>{
 const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const {JsonStore}=await import('../server/lib/jsonStore.js'),{ConfigService}=await import('../server/config/configService.js');
 const {SessionService}=await import('../server/services/sessionService.js'),{AgentService}=await import('../server/services/agentService.js');
 const root=await mkdtemp(join(tmpdir(),'same-surface-release-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const config=new ConfigService(new JsonStore(root));await config.saveProviders({activeProviderId:'fake',providers:[{id:'fake',kind:'openai-compatible',baseUrl:'https://example.invalid/v1',apiKey:'fake',model:'fake'}]});
 let sessions=new SessionService(new JsonStore(root)),s=await sessions.getSession('main');s.memory=base();Object.assign(s.memory.worldState.itemLedger[0],{holder:'',location:'柜台'});await sessions.saveSession(s);
 const providerClient={complete:async({messages})=>({content:/事实提取器/u.test(messages[0]?.content)?'{}':/记忆整理器/u.test(messages[0]?.content)?'{"rollingSummary":"白信已放好。"}':response})};
 const agent=new AgentService({configService:config,sessionService:sessions,providerClient}),result=await agent.sendMessage({sessionId:'main',content:user});await agent.backgroundMaintenance.flush();
 sessions=new SessionService(new JsonStore(root));s=await sessions.getSession('main');assert.equal(result.reply.agreementIntegrity.repaired,false);
 assert.deepEqual([item(s.memory).holder,item(s.memory).custodian,item(s.memory).location],['','','柜台']);
 assert.equal(activeCustodyCommitments(s.memory).length,0);assert.equal(s.memory.simulation.actors[0].status,'已离场');
});
