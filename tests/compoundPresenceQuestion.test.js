import test from 'node:test';
import assert from 'node:assert/strict';
import {groundTurnLedgerEnvelope,applyGroundedLedgerAction,initialItemLedger} from '../server/simulation/groundedLedger.js';
import {ensureSimulationMemory} from '../server/simulation/npcSimulation.js';
import {actorScenePresence,reconcileMessagePresence} from '../server/simulation/actorPresence.js';
import {buildQuestionHistory,inspectQuestionAttribution} from '../server/agent/questionHistory.js';
import {inspectAgreementReply} from '../server/agent/agreementGuard.js';

const base=()=>ensureSimulationMemory({worldState:{protagonist:{name:'沈砚',inventory:['青信','白信']},location:'陈舟药铺'},simulation:{actors:[{id:'chen',name:'陈舟',location:'药铺柜台前',status:'在场'},{id:'lin',name:'林青',location:'陈舟药铺',status:'在场'}]}});
const context=(user,id='1')=>({userMessage:{id:`u${id}`,content:user},assistantMessage:{id:`a${id}`,content:'陈舟点头。'}});
function apply(m,user,id){const c=context(user,id);for(const action of groundTurnLedgerEnvelope(m,null,c)?.actions||[])applyGroundedLedgerAction(m,action,c);return initialItemLedger(m);}
const holders=m=>Object.fromEntries(initialItemLedger(m).map(x=>[x.name,x.holder]));
for(const user of [
 '沈砚把青信交给陈舟，请她拿在手里；白信仍由我随身带着，暂时不交。',
 '沈砚把青信交给陈舟，白信仍由我随身带着，暂时不交。',
 '沈砚没有交出白信，沈砚把青信交给陈舟。',
 '沈砚把青信交给陈舟，沈砚没有把白信交给林青。',
 '沈砚把青信交给陈舟；沈砚准备把白信交给林青。',
 '如果陈舟同意，沈砚把白信交给林青；沈砚把青信交给陈舟。'
])test(`compound evidence scopes each object: ${user}`,()=>{
 const m=base();apply(m,user);assert.deepEqual(holders(m),{青信:'陈舟',白信:'沈砚'});
 assert.deepEqual(inspectAgreementReply('陈舟点头。',base(),user).issues,[]);
 const white=initialItemLedger(base()).find(x=>x.name==='白信');
 const forged={type:'item.move',itemId:white.id,quantity:1,actor:'沈砚',holder:'陈舟',location:'随身',evidence:{source:'user',quote:user.replace(/。$/u,'')}};
 const before=base();assert.throws(()=>applyGroundedLedgerAction(before,forged,context(user)));assert.deepEqual(before,base());
});
for(const user of ['沈砚暂时不把白信交给陈舟。','沈砚不交给陈舟白信。','如果同意，沈砚把白信交给陈舟。'])test(`no executed action from ${user}`,()=>{
 const m=base();apply(m,user);assert.deepEqual(holders(m),{青信:'沈砚',白信:'沈砚'});
 const item=initialItemLedger(m).find(x=>x.name==='白信');
 const quote=user.includes('如果')?'沈砚把白信交给陈舟':user.slice(0,-1);
 assert.throws(()=>applyGroundedLedgerAction(m,{type:'item.move',itemId:item.id,quantity:1,actor:'沈砚',holder:'陈舟',location:'随身',evidence:{source:'user',quote}},context(user)),e=>e.code==='LEDGER_EVENT_NOT_EXECUTED');
});
test('independent destinations, omitted player subject and joint return stay ordered',()=>{
 const m=base();apply(m,'沈砚把青信交给陈舟，再把白信交给林青。','1');
 assert.deepEqual(holders(m),{青信:'陈舟',白信:'林青'});
 apply(m,'沈砚把青信和白信取回，收进随身袋。','2');
 assert.deepEqual(holders(m),{青信:'沈砚',白信:'沈砚'});
 assert.ok(initialItemLedger(m).every(x=>x.container==='随身袋'&&x.owner==='沈砚'));
 apply(m,'沈砚把青信交给陈舟，沈砚把青信取回，收进随身袋。','3');
 assert.deepEqual(holders(m),{青信:'沈砚',白信:'沈砚'});
});
test('an intervening NPC subject cannot lend a player action to the next clause',()=>{
 const m=base();apply(m,'沈砚把青信交给陈舟；林青看着柜台，再把白信交给陈舟。');
 assert.equal(holders(m).白信,'沈砚');
});
test('contrastive negation affects only the denied object',()=>{
 const user='沈砚不是把青信交给陈舟，而是把白信交给林青。',m=base();
 apply(m,user);assert.deepEqual(holders(m),{青信:'沈砚',白信:'林青'});
 assert.deepEqual(inspectAgreementReply('林青点头。',base(),user).issues,[]);
});
for(const location of ['药铺柜台前','药铺的柜台后','陈舟药铺柜台旁','药铺','望舒仙市·药铺柜台前'])test(`venue aliases preserve an actor at ${location}`,()=>{
 const m=base();m.simulation.actors[0].location=location;m.worldState.location='望舒仙市·陈舟药铺';
 assert.notEqual(actorScenePresence(m,'陈舟'),'absent');
 const message={turnFrame:{validation:{status:'accepted'},scene:{presentActors:['沈砚','陈舟']}},roleplayPanels:{sceneStatus:'在场：沈砚、陈舟'}};
 reconcileMessagePresence(message,m);assert.ok(message.turnFrame.scene.presentActors.includes('陈舟'));
});
for(const location of ['林青药铺柜台前','北城·药铺柜台前','药铺门外','东巷','东巷口'])test(`distinct location ${location} still means absent`,()=>{
 const m=base();m.simulation.actors[0].location=location;m.worldState.location='望舒仙市·陈舟药铺';
 assert.equal(actorScenePresence(m,'陈舟'),'absent');
});
test('a local alias never overrides a completed departure',()=>{const m=base();m.simulation.actors[0].status='已离场';assert.equal(actorScenePresence(m,'陈舟'),'absent');});
test('two explicitly different subrooms are not scene aliases',()=>{const m=base();m.worldState.location='陈舟药铺前堂';m.simulation.actors[0].location='陈舟药铺后堂柜台前';assert.equal(actorScenePresence(m,'陈舟'),'absent');});
const npcQuestion={id:'q1',role:'assistant',content:'陈舟抬眼。「我得先知道，你的事能不能让人知道。」'};
const questionMemory=messages=>{const m=base();m.sceneContinuity={questions:buildQuestionHistory(messages,['沈砚','陈舟','林青'],'沈砚')};return m;};
test('elliptical speaker reversal is checked against the last unique accepted question',()=>{
 const m=questionMemory([npcQuestion,{id:'a2',role:'assistant',content:'陈舟说：「你不答，我按不能让人知道办。」'}]);
 assert.equal(m.sceneContinuity.questions.length,1);
 for(const phrase of ['方才你问的那句我没答','你方才问的那个问题我没答'])assert.equal(inspectQuestionAttribution(`陈舟说：「${phrase}。」`,m).length,1);
 for(const content of ['陈舟说：「刚才是我问你那句。」','陈舟说：「不是方才你问的那句。」','陈舟对林青说：「方才你问的那句我没答。」'])assert.deepEqual(inspectQuestionAttribution(content,m),[]);
 assert.deepEqual(inspectQuestionAttribution('陈舟说：「方才你问的那句我没答。」',m,'药铺有几位客人？'),[]);
});
test('competing questions, hidden sources and actual player questions remain unresolved or valid',()=>{
 const claim='陈舟说：「方才你问的那句我没答。」';
 for(const messages of [
  [{...npcQuestion,excluded:true}],
  [{id:'u1',role:'user',content:'你的事能不能让人知道？'}],
  [{...npcQuestion,content:'陈舟说：「谁送的信？」「你要去哪里？」'}],
  [{...npcQuestion,content:'陈舟说：「谁送的信？你要去哪里？」'}],
  [{...npcQuestion,content:'陌生人说：「谁送的信？」'}]
 ])assert.deepEqual(inspectQuestionAttribution(claim,questionMemory(messages)),[]);
});

test('eighteen service turns commit and reload compound actions, scene presence and question attribution',async t=>{
 const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const {JsonStore}=await import('../server/lib/jsonStore.js'),{ConfigService}=await import('../server/config/configService.js');
 const {SessionService}=await import('../server/services/sessionService.js'),{AgentService}=await import('../server/services/agentService.js');
 const root=await mkdtemp(join(tmpdir(),'compound-presence-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const config=new ConfigService(new JsonStore(root));await config.saveProviders({activeProviderId:'fake',providers:[{id:'fake',kind:'openai-compatible',baseUrl:'https://api.deepseek.com',apiKey:'fake',model:'fake'}]});
 let sessions=new SessionService(new JsonStore(root)),s=await sessions.getSession('main');s.memory=base();await sessions.saveSession(s);
 const frame=answer=>answer+'\n<turn_frame>'+JSON.stringify({scene:{location:'陈舟药铺',presentActors:['沈砚','陈舟','林青']}})+'</turn_frame>';
 const turns=[
 ['沈砚把青信交给陈舟，请她拿在手里；白信仍由我随身带着，暂时不交。','陈舟点头。','陈舟','沈砚'],
 ['沈砚把白信交给林青。','林青点头。','陈舟','林青'],
 ['继续。',npcQuestion.content,'陈舟','林青'],
 ['稍等。','陈舟说：「你不答，我按不能让人知道办。」','陈舟','林青'],
 ['继续。','陈舟说：「方才是我问你那句。」','陈舟','林青'],
 ['沈砚把青信和白信取回，收进随身袋。','陈舟点头。','沈砚','沈砚'],
 ['沈砚把青信交给陈舟，再把白信交给林青。','陈舟点头。','陈舟','林青'],
 ['沈砚把青信取回；白信仍由林青拿着。','陈舟点头。','沈砚','林青'],
 ['沈砚暂时不把青信交给陈舟。','陈舟点头。','沈砚','林青'],
 ['沈砚把白信取回，收进随身袋。','林青点头。','沈砚','沈砚'],
 ['沈砚没有交出白信，沈砚把青信交给陈舟。','陈舟点头。','陈舟','沈砚'],
 ['只确认白信还在吗？','白信仍由沈砚持有。','陈舟','沈砚'],
 ['沈砚把青信取回。','陈舟点头。','沈砚','沈砚'],
 ['请陈舟出门去东巷。','陈舟走出药铺。','沈砚','沈砚'],
 ['只确认陈舟在场吗？','陈舟已经离开药铺。','沈砚','沈砚'],
 ['等待陈舟回来。','陈舟回到陈舟药铺。','沈砚','沈砚'],
 ['继续。','陈舟走到药铺柜台前。','沈砚','沈砚'],
 ['只确认两封信的持有人。','青信和白信都由沈砚持有。','沈砚','沈砚']
 ];
 let answer='',calls=0,aux=0,repairDraft=false;
 const client={complete:async({messages})=>{
  if(/事实提取器|记忆整理器/u.test(messages[0]?.content)){aux++;return {content:/事实提取器/u.test(messages[0].content)?'{}':'{"rollingSummary":"两封信物归原主。"}'};}
  calls++;if(repairDraft){repairDraft=false;return {content:frame('陈舟说：「方才你问的那句我没答。」')};}
  return {content:frame(answer)};
 }};
 for(const [i,[user,reply,blue,white]] of turns.entries()){
  answer=reply;repairDraft=i===4;
  const agent=new AgentService({configService:config,sessionService:sessions,providerClient:client});
  const result=await agent.sendMessage({sessionId:'main',content:user}).catch(e=>{e.message=`turn ${i+1}: ${e.message}`;throw e;});await agent.backgroundMaintenance.flush();
  sessions=new SessionService(new JsonStore(root));s=await sessions.getSession('main');
  assert.equal(s.messages.length,2*(i+1));assert.deepEqual(holders(s.memory),{青信:blue,白信:white},`turn ${i+1}`);
  assert.equal(result.reply.agreementIntegrity.repaired,i===4,`turn ${i+1} correction`);
  const present=i<13||i>=15;
  assert.equal(s.messages.at(-1).turnFrame.scene.presentActors.includes('陈舟'),present,`turn ${i+1} frame ${JSON.stringify({actors:s.memory.simulation.actors,location:s.memory.worldState.location,frame:s.messages.at(-1).turnFrame.scene})}`);
  assert.equal(s.memory.characterRegistry.currentAct.members.some(x=>x.name==='陈舟'),present,`turn ${i+1} registry`);
  assert.ok(initialItemLedger(s.memory).every(x=>x.owner==='沈砚'));
 }
 assert.equal(calls,19);assert.ok(aux>0);
 const before=structuredClone(s),bad=new AgentService({configService:config,sessionService:sessions,providerClient:{complete:async()=>({content:frame('陈舟说：「你方才问我你的事能不能让人知道，我没答。」')})}});
 // A new NPC question gives this refusal a unique, current topic.
 s.messages.push({id:'uq',role:'user',content:'继续。'},{...npcQuestion,id:'aq'});s.memory.sceneContinuity={questions:buildQuestionHistory(s.messages,['沈砚','陈舟','林青'],'沈砚')};await sessions.saveSession(s);
 const prior=await sessions.getSession('main');await assert.rejects(()=>bad.sendMessage({sessionId:'main',content:'继续。'}));
 const after=await sessions.getSession('main');assert.deepEqual(after.messages,prior.messages);assert.deepEqual(after.memory.worldState,prior.memory.worldState);
 assert.equal(before.messages.length,36);
});
