import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { adjudicateActionEnvelope, replayActionHistory } from '../server/simulation/worldStateArbiter.js';
import { initialItemLedger, renderGroundedLedger, groundTurnLedgerEnvelope } from '../server/simulation/groundedLedger.js';
import { actorScenePresence, reconcileMessagePresence } from '../server/simulation/actorPresence.js';
import { ensureSimulationMemory } from '../server/simulation/npcSimulation.js';
import { WorldSimulationService } from '../server/services/worldSimulationService.js';
import { SessionService } from '../server/services/sessionService.js';
import { JsonStore } from '../server/lib/jsonStore.js';
import { counterpartyResponse } from '../server/simulation/commitmentDialogue.js';

function memory() { return ensureSimulationMemory({worldState:{protagonist:{name:'闻雪照',inventory:['三枚养魂丹','灰信','雷纹玉牌']},location:{current:'药铺'}},simulation:{actors:[{id:'su',name:'苏月白'}]}}); }
const env = actions => ({spec:'lra.action/v1',actorId:'narrator',actions});
function apply(mem, actions, user='', assistant='') { return adjudicateActionEnvelope({memory:mem,envelope:env(actions),evidenceContext:{userMessage:{id:'u',content:user},assistantMessage:{id:'a',content:assistant}}}); }
const proof = (source,quote) => ({source,quote});
const proposal = {type:'commitment.update',commitmentId:'deposit',title:'寄存',terms:'三日内取回',counterparty:'su',status:'proposed',evidence:proof('assistant','苏月白说：“寄存须三日内取回。”')};
const commit = {type:'commitment.update',commitmentId:'deposit',status:'committed',evidence:proof('user','我同意寄存，三日内取回')};
function move(mem, quote, source='user', overrides={}) { return {type:'item.move',itemId:initialItemLedger(mem).find(x=>x.name==='养魂丹').id,quantity:1,actor:source==='user'?'player':'su',holder:'',location:'柜台',evidence:proof(source,quote),...overrides}; }

test('pending proposal cannot become a promise through NPC recollection, silence, hypothetical or quoted NPC speech',()=>{
 const pending=apply(memory(),[proposal],'',proposal.evidence.quote).memory;
 for (const [user,assistant,action] of [
  ['我先去街对面看看','苏月白说：“你答应了寄存。”',{...commit,evidence:proof('assistant','你答应了寄存')}],
  ['如果我同意寄存，三日内取回呢？','',commit],
  ['我没有说我同意寄存，三日内取回','',commit],
  ['苏月白说：“我同意寄存，三日内取回。”','',commit],
  ['我同意寄存，三日内取回吗？','',commit]
 ]) { const r=apply(pending,[action],user,assistant);assert.equal(r.result.accepted.length,0);assert.equal(r.memory.worldState.commitments[0].status,'proposed'); }
 const agreed=apply(pending,[commit],commit.evidence.quote);assert.equal(agreed.memory.worldState.commitments[0].status,'committed');
});
test('promise and performance are separate, immutable and replayable stages',()=>{
 const execute={type:'commitment.update',commitmentId:'deposit',status:'executed',evidence:proof('assistant','苏月白完成寄存封存')};
 const p=apply(memory(),[proposal],'',proposal.evidence.quote).memory;
 assert.equal(apply(p,[execute],'',execute.evidence.quote).result.rejected[0].code,'LEDGER_COMMITMENT_REQUIRED');
 const a=apply(p,[commit],commit.evidence.quote).memory;
 assert.equal(apply(a,[{...execute,evidence:proof('assistant','苏月白准备完成寄存封存')}],'','苏月白准备完成寄存封存').result.accepted.length,0);
 assert.equal(apply(a,[{...execute,terms:'立刻赠送'}],'',execute.evidence.quote).result.rejected[0].code,'LEDGER_TERMS_IMMUTABLE');
 assert.equal(apply(a,[execute],'',execute.evidence.quote).result.rejected[0].code,'LEDGER_EXECUTION_REQUIRED','a bare completion claim has no accepted item receipt');
});
test('rejection does not become consent later without a new proposal',()=>{
 const p=apply(memory(),[proposal],'',proposal.evidence.quote).memory;
 const reject={...commit,status:'rejected',evidence:proof('user','我拒绝寄存条件')};
 const r=apply(p,[reject],reject.evidence.quote).memory;
 assert.equal(r.worldState.commitments[0].status,'rejected');assert.equal(apply(r,[commit],commit.evidence.quote).result.accepted.length,0);
});
test('a player proposal remains pending through refusal and commits only when the counterparty later accepts',()=>{
 let m=memory();const terms='免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求';
 const turn=(n,user,assistant)=>{const context={userMessage:{id:`bilateral-u${n}`,content:user},assistantMessage:{id:`bilateral-a${n}`,content:assistant}};const envelope=groundTurnLedgerEnvelope(m,null,context);if(envelope)m=adjudicateActionEnvelope({memory:m,envelope,evidenceContext:context}).memory;};
 turn(1,`我想商量短存：短存条件是${terms}。请苏月白回应。`,'苏月白说：「我不接受这个方案。」');
 assert.equal(m.worldState.commitments[0].status,'proposed');assert.equal(m.worldState.commitments[0].counterpartyResponse.decision,'declined');
 turn(2,`我同意短存，${terms}。`,'苏月白说：「这短存，我不应。」');
 assert.equal(m.worldState.commitments[0].status,'proposed');assert.equal(m.worldState.commitments[0].counterpartyResponse.decision,'declined');assert.equal(m.worldState.commitments[0].playerConfirmation.source,'user');
 turn(3,'请苏月白再考虑原方案。','苏月白说：「我同意原条件。」');
 assert.equal(m.worldState.commitments[0].status,'committed');assert.equal(m.worldState.commitments[0].counterpartyResponse.decision,'accepted');assert.equal(m.worldState.commitments[0].history.at(-1).source,'assistant');
});
test('an attributed standalone 依你 records consent to the player proposal and later confirmation commits it',()=>{
 let m=memory();const terms='免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求';
 const turn=(n,user,assistant)=>{const context={userMessage:{id:`yini-u${n}`,content:user},assistantMessage:{id:`yini-a${n}`,content:assistant}};const envelope=groundTurnLedgerEnvelope(m,null,context);if(envelope)m=adjudicateActionEnvelope({memory:m,envelope,evidenceContext:context}).memory;};
 turn(1,`我想商量短存：短存条件是${terms}。请苏月白回应。`,'苏月白抬眼：「不加手续，不加条件。」她把药匣推回柜下。「依你。丹你拿出来，我给你一个空匣。」');
 assert.equal(m.worldState.commitments[0].status,'proposed');assert.equal(m.worldState.commitments[0].counterpartyResponse.decision,'accepted');
 turn(2,`我同意短存，${terms}。`,'苏月白说：「我方才说的那条，还是那条。」');
 assert.equal(m.worldState.commitments[0].status,'committed');assert.equal(m.worldState.commitments[0].history.at(-1).source,'user');
});
test('依你 in questions, speculation, refusals or another speaker is not consent',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管至今日酉时'};
 for(const content of ['苏月白说：「依你？」','苏月白说：「如果依你，我还要考虑。」','苏月白说：「我不能依你。」','林青说：「依你。」','闻雪照说：「依你。」','苏月白说：「依你的说法，这事不成。」'])assert.notEqual(counterpartyResponse({...opts,content})?.decision,'accepted',content);
});
test('a brief response with an immediate named speaker beat is saved for the uniquely requested offer',()=>{
 let m=memory();const terms='免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求';
 const turn=(n,user,assistant)=>{const context={userMessage:{id:`brief-u${n}`,content:user},assistantMessage:{id:`brief-a${n}`,content:assistant}};const envelope=groundTurnLedgerEnvelope(m,null,context);if(envelope)m=adjudicateActionEnvelope({memory:m,envelope,evidenceContext:context}).memory;};
 turn(1,`我想商量短存：短存条件是${terms}。请苏月白回应。`,'闻雪照说完，药碾停了。「可以。」*苏月白放下药碾，抬起头。*「酉时前随到随取。」');
 assert.equal(m.worldState.commitments[0].status,'proposed');assert.equal(m.worldState.commitments[0].counterpartyResponse.decision,'accepted');assert.equal(m.worldState.commitments[0].counterpartyResponse.quote,'「可以。」');
 turn(2,`我同意短存，${terms}。`,'苏月白说：「好，按原条件。」');assert.equal(m.worldState.commitments[0].status,'committed');
});
test('brief replies cannot be attributed to another speaker, another question, or multiple pending offers',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'三日内取回',allowShort:true};
 for(const content of ['林青说：「可以。」*苏月白抬头。*「随时取。」','苏月白问：「可以吗？」','苏月白说：「可以？」','闻雪照说：「可以。」'])assert.notEqual(counterpartyResponse({...opts,content})?.decision,'accepted',content);
 const m=memory();m.simulation.actors.push({id:'lin',name:'林青'});m.worldState.commitments=[{id:'p',title:'短存',terms:'三日内取回',counterparty:'苏月白',status:'proposed',history:[]}];
 for(const user of ['请苏月白回答茶能喝吗？','短存期间这茶可以喝吗？']){
  const context={userMessage:{id:'u',content:user},assistantMessage:{id:'a',content:'苏月白说：「可以。」'}};const env=groundTurnLedgerEnvelope(m,null,context);const next=env?adjudicateActionEnvelope({memory:m,envelope:env,evidenceContext:context}).memory:m;assert.notEqual(next.worldState.commitments[0].counterpartyResponse?.decision,'accepted',user);
 }
 m.worldState.commitments.push({id:'q',title:'借柜',terms:'到午前',counterparty:'苏月白',status:'proposed',history:[]});
 const context={userMessage:{id:'u2',content:'请苏月白回应原方案。'},assistantMessage:{id:'a2',content:'苏月白说：「可以。」'}};const env=groundTurnLedgerEnvelope(m,null,context);const next=env?adjudicateActionEnvelope({memory:m,envelope:env,evidenceContext:context}).memory:m;assert.ok(next.worldState.commitments.every(x=>x.counterpartyResponse?.decision!=='accepted'));
});
test('an attributed affirmative followed by a restatement is consent only when it retains the original terms',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管至今日酉时，不加手续',allowShort:true};
 const good='苏月白听完闻雪照的提议，答复：「可以。免费替你保管到今日酉时，随时取回，不加手续。」';
 assert.equal(counterpartyResponse({...opts,content:good})?.decision,'accepted');
 for(const content of ['苏月白说：「可以。免费替你保管到今日午时。」','苏月白说：「可以。免费保管到今日酉时，但是你必须先交押金。」','苏月白说：「我同意吗？」','苏月白说：「我没说我同意。」'])assert.notEqual(counterpartyResponse({...opts,content})?.decision,'accepted',content);
});
test('a unique proposal can be accepted by offering both receipt and return, without inventing delivery',()=>{
 let m=memory();const terms='免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求';
 const user=`我想商量短存：短存条件是${terms}。请苏月白回应。`;
 const reply='苏月白说：「你要放，就放这儿。你要取，随时开口——我在里间配药也好，你唤一声，我出来给你。」';
 const context={userMessage:{id:'offer-u',content:user},assistantMessage:{id:'offer-a',content:reply}};const e=groundTurnLedgerEnvelope(m,null,context);m=adjudicateActionEnvelope({memory:m,envelope:e,evidenceContext:context}).memory;
 assert.equal(m.worldState.commitments[0].status,'proposed');assert.equal(m.worldState.commitments[0].counterpartyResponse.decision,'accepted');assert.ok(m.worldState.protagonist.inventory.includes('三枚养魂丹'));
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白'],terms,allowShort:true};
 for(const content of ['苏月白说：「你要放，就放这儿。你要取，我不出来给你。」','苏月白说：「你要放，就放这儿。你要取，先交押金我出来给你。」','苏月白说：「你要放，就放这儿。我不保管，你要取我出来给你。」'])assert.notEqual(counterpartyResponse({...opts,content})?.decision,'accepted',content);
});
test('a temporal clause about a completed player remark does not steal the next NPC reply',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管至今日酉时',allowShort:true};
 const good='苏月白在柜台后捣药。闻雪照把那句话说完的时候，她的杵停住了。她放下药杵，看向闻雪照。「不收钱。这是我答应的，不是我要你答应的。」';
 assert.equal(counterpartyResponse({...opts,content:good})?.decision,'accepted');
 for(const content of ['苏月白捣药。闻雪照把话说完的时候，林青开口：「我同意。」','苏月白捣药。闻雪照把话说完的时候，药僮走来，说：「我同意。」','苏月白捣药。闻雪照说：「我同意。」'])assert.notEqual(counterpartyResponse({...opts,content})?.decision,'accepted',content);
});
test('a concrete restatement followed by 那就这样 records consent to the unique proposal',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管至今日酉时，我随时取回',allowShort:true};
 const good='苏月白说：「存到酉时，随时取回，不收钱。」她点了点桌面。「我听着是这样，那就这样。」';
 assert.equal(counterpartyResponse({...opts,content:good})?.decision,'accepted');
 for(const content of ['苏月白说：「存到午时，随时取回。」她点头。「我听着是这样，那就这样。」','苏月白说：「存到酉时，随时取回。」林青说：「我不同意。」苏月白说：「我听着是这样，那就这样。」','苏月白说：「如果存到酉时，随时取回。」她摇头。「我听着是这样，那就这样。」','苏月白说：「存到酉时，随时取回。」她问：「我听着是这样，那就这样？」'])assert.notEqual(counterpartyResponse({...opts,content})?.decision,'accepted',content);
});
test('应下 is affirmative only when attributed and not denied or hypothetical',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms:'免费保管至今日酉时',allowShort:true};
 for(const content of ['苏月白说：「这话我应下了。」','苏月白说：「这条件我应承了。」'])assert.equal(counterpartyResponse({...opts,content})?.decision,'accepted',content);
 for(const content of ['苏月白说：「这话我没有应下。」','苏月白说：「如果我应下了呢？」','林青说：「这话我应下了。」','苏月白说：「这话我应下了吗？」'])assert.notEqual(counterpartyResponse({...opts,content})?.decision,'accepted',content);
});
test('a question, hypothetical or negated inability does not become refusal of the original offer',()=>{
 const opts={counterparty:'苏月白',player:'闻雪照',actors:['苏月白'],terms:'免费保管至今日酉时'};
 for(const content of ['苏月白说：「原话我接不住吗？」','苏月白说：「如果原话我接不住，我会告诉你。」','苏月白说：「原话我不是接不住。」'])assert.notEqual(counterpartyResponse({...opts,content})?.decision,'declined',content);
});
test('unattributed, speculative, unrelated or another NPC assent cannot complete a player proposal',()=>{
 const m=memory();const terms='三日内取回';const userMessage={id:'u',content:`我同意暂存，${terms}。`};
 m.worldState.commitments=[{id:'p',title:'暂存',terms,actor:'闻雪照',counterparty:'苏月白',status:'proposed',history:[{source:'user'}]}];m.simulation.actors.push({id:'lin',name:'林青',location:'药铺'});
 for(const content of ['苏月白沉默不语。','林青说：「我同意原条件。」','苏月白说：「如果我同意暂存，还需要想一想。」','闻雪照说：「我同意原条件。」']){
  const context={userMessage,assistantMessage:{id:'a',content}};const envelope=groundTurnLedgerEnvelope(m,null,context);const next=envelope?adjudicateActionEnvelope({memory:m,envelope,evidenceContext:context}).memory:m;
  assert.equal(next.worldState.commitments[0].status,'proposed',content);
 }
});
test('a conditional or uncertain NPC statement is not an accepted offer',()=>{
 const m=memory();const quote='苏月白说：我不确定寄存须三日内取回吗？';
 const uncertain={...proposal,evidence:proof('assistant',quote)};const pending=apply(m,[uncertain],'',quote).memory;
 assert.equal(pending.worldState.commitments[0].status,'proposed');assert.notEqual(pending.worldState.commitments[0].counterpartyResponse?.decision,'accepted');
 const consent=commit.evidence.quote;const next=apply(pending,[commit],consent).memory;assert.equal(next.worldState.commitments[0].status,'proposed');
});
test('placing one of three pills, NPC custody, return and gift preserve quantities and distinguish owner from holder',()=>{
 let m=memory();const original=structuredClone(m);
 const put=move(m,'闻雪照把一枚养魂丹放在柜台');m=apply(m,[put],put.evidence.quote).memory;
 assert.deepEqual(original.worldState.protagonist.inventory,['三枚养魂丹','灰信','雷纹玉牌']);
 assert.equal(m.worldState.itemLedger.filter(x=>x.name==='养魂丹').reduce((n,x)=>n+x.quantity,0),3);
 assert.ok(m.worldState.protagonist.inventory.includes('养魂丹×2枚'));
 let lot=m.worldState.itemLedger.find(x=>!x.holder);
 const take=move(m,'苏月白把一枚养魂丹收进木匣','assistant',{itemId:lot.id,holder:'su',location:'木匣'});
 m=apply(m,[take],'',take.evidence.quote).memory;lot=m.worldState.itemLedger.find(x=>x.id===lot.id);
 assert.equal(lot.owner,'闻雪照');assert.equal(lot.holder,'苏月白');assert.equal(lot.location,'木匣');
 const back=move(m,'闻雪照取回一枚养魂丹，收回随身','user',{itemId:lot.id,holder:'player',location:'随身'});
 m=apply(m,[back],back.evidence.quote).memory;assert.ok(m.worldState.protagonist.inventory.includes('养魂丹×3枚'));
 const gift={...move(m,'闻雪照把一枚养魂丹送给苏月白','user',{itemId:lot.id,holder:'su',location:'随身'}),type:'item.transfer',owner:'su'};
 m=apply(m,[gift],gift.evidence.quote).memory;assert.equal(m.worldState.itemLedger.find(x=>x.id===lot.id).owner,'苏月白');
 assert.ok(m.worldState.protagonist.inventory.includes('养魂丹×2枚'));assert.equal(m.worldState.resourceLedger.length,4);
});
test('custody guard rejects imagined, quoted, fabricated, excessive and duplicate movement without partial mutations',()=>{
 const m=memory();
 for(const q of ['苏月白说：“闻雪照把一枚养魂丹放在柜台”','闻雪照准备把一枚养魂丹放在柜台','闻雪照没有把一枚养魂丹放在柜台']) {
  const r=apply(m,[move(m,q)],q);assert.equal(r.result.accepted.length,0);assert.equal(r.memory.worldState.itemLedger,undefined);
 }
 const q='闻雪照把一枚养魂丹放在柜台';
 assert.equal(apply(m,[move(m,q)],'闻雪照只是看着柜台').result.accepted.length,0);
 assert.equal(apply(m,[move(m,q,'user',{quantity:4})],q).result.accepted.length,0);
 assert.equal(apply(m,[move(m,q,'user',{quantity:2})],q).result.accepted.length,0);
 assert.equal(apply(m,[move(m,'苏月白收起三枚养魂丹','assistant',{quantity:3,holder:'su',location:'随身'})],'','苏月白收起三枚养魂丹').result.accepted.length,0);
 const placed=apply(m,[move(m,q)],q).memory;
 const lot=placed.worldState.itemLedger.find(x=>!x.holder);
 assert.equal(apply(placed,[move(placed,q,'user',{itemId:lot.id})],q).result.accepted.length,0);
 assert.equal(apply(placed,[{type:'state.set',path:'protagonist.inventory',value:['三枚养魂丹']}]).result.rejected[0].code,'LEDGER_DIRECT_WRITE_FORBIDDEN');
 const fakeGift={...move(placed,'闻雪照把一枚养魂丹交给苏月白暂存','user',{itemId:lot.id,holder:'su',location:'随身'}),type:'item.transfer',owner:'su'};
 assert.equal(apply(placed,[fakeGift],fakeGift.evidence.quote).result.accepted.length,0);
});
test('registering an already tracked item cannot refill inventory; new acquisition needs user evidence',()=>{
 const a={type:'item.register',itemId:'letter',name:'封蜡纸信',quantity:1,evidence:proof('user','闻雪照带着一封封蜡纸信')};
 const r=apply(memory(),[a],a.evidence.quote);assert.equal(r.result.accepted.length,1);
 assert.equal(apply(r.memory,[{...a,itemId:'letter-2'}],a.evidence.quote).result.rejected[0].code,'LEDGER_ITEM_ALREADY_TRACKED');
 assert.equal(apply(memory(),[{...a,quantity:3}],a.evidence.quote).result.rejected[0].code,'LEDGER_QUANTITY_NOT_GROUNDED');
 assert.match(renderGroundedLedger(r.memory),/待协商不是承诺/);
});
test('real session reload and history replay restore commitment and inventory at the selected branch',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ledger-'));
 try {
  let sessions=new SessionService(new JsonStore(dir));let s=await sessions.createSessionWithConfig({id:'ledger',title:'ledger',config:{}});s.memory=memory();s.memory.worldStateBaseline=structuredClone(s.memory.worldState);s.memory.simulationBaseline=structuredClone(s.memory.simulation);
  const world=new WorldSimulationService({sessionService:sessions});const turns=[
   {u:'先讲条件',a:proposal.evidence.quote,actions:[proposal]},
   {u:'闻雪照把一枚养魂丹放在柜台',a:'苏月白没有接。',actions:[move(s.memory,'闻雪照把一枚养魂丹放在柜台')]},
   {u:commit.evidence.quote,a:'苏月白点头。',actions:[commit]}
  ];
  for(const [i,t] of turns.entries()) {
   const userMessage={id:'u'+i,role:'user',content:t.u},assistantMessage={id:'a'+i,role:'assistant',content:t.a};
   s.messages.push(userMessage,assistantMessage);world.applyTurn({session:s,userMessage,assistantMessage,actionEnvelope:env(t.actions)});await sessions.saveSession(s);sessions=new SessionService(new JsonStore(dir));s=await sessions.getSession('ledger');
  }
  assert.equal(s.memory.worldState.commitments[0].status,'committed');assert.ok(s.memory.worldState.protagonist.inventory.includes('养魂丹×2枚'));
  const replay=replayActionHistory({memory:s.memory,messages:s.messages}).memory;
  assert.deepEqual(replay.worldState.itemLedger,s.memory.worldState.itemLedger);assert.deepEqual(replay.worldState.commitments,s.memory.worldState.commitments);
  const rollback=replayActionHistory({memory:s.memory,messages:s.messages.slice(0,4)}).memory;assert.equal(rollback.worldState.commitments[0].status,'proposed');
  const edited=structuredClone(s.messages);edited[4].content='我只是看看';const invalidated=replayActionHistory({memory:s.memory,messages:edited}).memory;assert.equal(invalidated.worldState.commitments[0].status,'proposed');
 } finally {await fs.rm(dir,{recursive:true,force:true});}
});

test('explicit player fallback repairs paraphrased model evidence without inferring consent',()=>{
 let m=memory();
 const userMessage={id:'p1',content:'闻雪照对苏月白说：「暂存条件是三日内取回。我只是提出方案。」'};
 const assistantMessage={id:'a1',content:'苏月白只讲条件。'};
 const bad={...proposal,title:'向药铺寄存的方案',terms:'三日内取回且附加费用',evidence:proof('user','暂存条件是三日内取回')};
 let e=groundTurnLedgerEnvelope(m,env([bad]),{userMessage,assistantMessage});
 let r=adjudicateActionEnvelope({memory:m,envelope:e,evidenceContext:{userMessage,assistantMessage}});m=r.memory;
 assert.equal(m.worldState.commitments[0].title,'暂存');assert.equal(m.worldState.commitments[0].terms,'三日内取回');assert.equal(m.worldState.commitments[0].status,'proposed');
 const u={id:'p2',content:'闻雪照把一枚养魂丹放在柜台。她说：「先放这里，不要封存。」'};
 e=groundTurnLedgerEnvelope(m,env([move(m,'先放这里，不要封存')]),{userMessage:u,assistantMessage});
 r=adjudicateActionEnvelope({memory:m,envelope:e,evidenceContext:{userMessage:u,assistantMessage}});
 assert.ok(r.memory.worldState.protagonist.inventory.includes('养魂丹×2枚'));assert.equal(r.memory.worldState.commitments[0].status,'proposed');
 const consent={id:'p3',content:'我同意暂存，三日内取回。但还没有交付，不要现在执行。'};
 const acceptance={id:'a3',content:'苏月白说：「我同意原条件。」'};
 e=groundTurnLedgerEnvelope(r.memory,null,{userMessage:consent,assistantMessage:acceptance});
 r=adjudicateActionEnvelope({memory:r.memory,envelope:e,evidenceContext:{userMessage:consent,assistantMessage:acceptance}});
 assert.equal(r.memory.worldState.commitments[0].status,'committed');
});
test('duplicate evidence cannot move the same unit twice; another named actor is not the player',()=>{
 const m=memory(),q='闻雪照把一枚养魂丹放在柜台',a=move(m,q);
 const r=apply(m,[{...a,id:'first'},{...a,id:'second'}],q);
 assert.equal(r.result.accepted.length,1);assert.equal(r.result.rejected[0].code,'LEDGER_DUPLICATE_EVIDENCE');assert.ok(r.memory.worldState.protagonist.inventory.includes('养魂丹×2枚'));
 const bad=move(m,'苏月白把一枚养魂丹放在柜台');assert.equal(apply(m,[bad],bad.evidence.quote).result.accepted.length,0);
});

test('NPC indirect prose tracks a unique pill moved with a ruler, but not a refused letter or ambiguous pronoun',()=>{
 let m=memory();const put=move(m,'闻雪照把一枚养魂丹放在柜台');m=apply(m,[put],put.evidence.quote).memory;
 const context={userMessage:{id:'npc-u',content:'请实际收好养魂丹，灰信先别动。'},assistantMessage:{id:'npc-a',content:'苏月白收回手。\n\n「信我不接。」\n\n她从扁木匣里抽出旧竹尺，尺端压住黄麻纸，一推，纸带着丹滑了半寸，压到暗屉上沿；再一挑，连纸带丹落了进去。'}};
 const e=groundTurnLedgerEnvelope(m,null,context);assert.ok(e);
 const r=adjudicateActionEnvelope({memory:m,envelope:e,evidenceContext:context});
 const pill=r.memory.worldState.itemLedger.find(x=>x.quantity===1&&x.name==='养魂丹');assert.equal(pill.holder,'');assert.equal(pill.custodian,'苏月白');assert.equal(pill.location,'暗屉');assert.equal(pill.owner,'闻雪照');
 assert.equal(r.memory.worldState.itemLedger.find(x=>x.name==='灰信').holder,'闻雪照');
 const ambiguous={...context,assistantMessage:{id:'other',content:'苏月白收回手。少年伸出手。她把丹放进木匣。'}};
 assert.equal(groundTurnLedgerEnvelope(m,null,ambiguous),null);
 const back={userMessage:{id:'back-u',content:'请放回柜台。'},assistantMessage:{id:'back-a',content:'苏月白拉开暗屉。她没有用手去拿黄麻纸，改用竹尺抄起，纸连着丹滑出来，落在青石上，轻得几乎没有声音。'}};
 const b=adjudicateActionEnvelope({memory:r.memory,envelope:groundTurnLedgerEnvelope(r.memory,null,back),evidenceContext:back});
 assert.equal(b.memory.worldState.itemLedger.find(x=>x.id===pill.id).holder,'');assert.equal(b.memory.worldState.itemLedger.find(x=>x.id===pill.id).location,'青石');
});

test('custody lifecycle records receipt and whole-container return without inferring unwrapping or player pickup',()=>{
 let m=memory();
 const turn=(id,user,assistant)=>{
  const context={userMessage:{id:'u-'+id,content:user},assistantMessage:{id:'a-'+id,content:assistant}};
  const envelope=groundTurnLedgerEnvelope(m,null,context);
  if(envelope) m=adjudicateActionEnvelope({memory:m,envelope,evidenceContext:context}).memory;
 };
 turn(1,'闻雪照对苏月白说：「短存条件是今日酉时取回。」','苏月白点头。');
 assert.equal(m.worldState.commitments[0].status,'proposed');
 turn(2,'我同意短存，今日酉时取回。','苏月白等着。');
 assert.equal(m.worldState.commitments[0].status,'committed');
 turn(3,'闻雪照把一枚养魂丹放在柜台。短存现在可以执行，请实际收存养魂丹。','苏月白展开油纸。她把纸上的丹送到匣中。');
 assert.equal(m.worldState.commitments[0].status,'executed');
 const pill=()=>m.worldState.itemLedger.find(x=>x.name==='养魂丹'&&x.quantity===1);
 assert.equal(pill().holder,'苏月白');assert.equal(pill().owner,'闻雪照');
 turn(4,'请把养魂丹放回柜台，我还没取回。','苏月白拉开抽屉。她把木匣放在柜台正中，翻盖，仍旧朝着闻雪照的方向。她看了那纸包一眼，才把它托起来——两只手都没有抖——放到柜台上原来那个位置。');
 // The explicit whole-box move establishes the more precise surface position.
 // The later unnamed paper package alone cannot prove the tracked item left it.
 assert.equal(pill().holder,'');assert.equal(pill().location,'柜台正中');assert.equal(pill().container,'木匣');assert.equal(pill().owner,'闻雪照');
 turn(5,'闻雪照把一枚养魂丹取回，收进自己的随身袋。','苏月白点头。');
 assert.equal(pill().holder,'闻雪照');
 turn(6,'闻雪照把一枚养魂丹赠给苏月白。','苏月白收下了。');
 assert.equal(m.worldState.itemLedger.filter(x=>x.owner==='闻雪照'&&x.name==='养魂丹').reduce((n,x)=>n+x.quantity,0),2);
 assert.equal(m.worldState.itemLedger.filter(x=>x.name==='养魂丹').reduce((n,x)=>n+x.quantity,0),3);
});

test('a unique item sealed in a named container follows its observed movement; views cannot be overwritten',()=>{
 let m=memory();const q='闻雪照把一枚养魂丹放在柜台';m=apply(m,[move(m,q)],q).memory;
 const context={userMessage:{id:'seal-u',content:'请苏月白实际收存养魂丹。'},assistantMessage:{id:'seal-a',content:'苏月白把油纸展开，抬头看闻雪照。闻雪照没讲。随后把木匣的盒盖扣上，纸垫、丹、隔火纸，一层压一层。木匣被放进抽屉第三格，她把锁挂上去，没有落锁。'}};
 const result=adjudicateActionEnvelope({memory:m,envelope:groundTurnLedgerEnvelope(m,null,context),evidenceContext:context});
 const pill=result.memory.worldState.itemLedger.find(x=>x.name==='养魂丹'&&x.quantity===1);
 assert.equal(pill.holder,'');assert.equal(pill.custodian,'苏月白');assert.equal(pill.location,'抽屉第三格');assert.equal(pill.owner,'闻雪照');
 assert.equal(apply(result.memory,[{type:'state.set',path:'resourceLedger',value:[]}]).result.rejected[0].code,'ACTION_PATH_FORBIDDEN');
 const pending=apply(result.memory,[proposal],'',proposal.evidence.quote).memory;
 assert.equal(apply(pending,[{type:'state.set',path:'obligations',value:[]}]).result.rejected[0].code,'ACTION_PATH_FORBIDDEN');
 const unrelated={...context,assistantMessage:{id:'other-container',content:'苏月白收回手。铁匣被放进抽屉第三格。'}};
 assert.equal(groundTurnLedgerEnvelope(m,null,unrelated),null);
});

test('adjacent prose sentences resolve a placed item without mistaking a new object for it',()=>{
 let m=memory();const q='闻雪照把一枚养魂丹放在柜台';m=apply(m,[move(m,q)],q).memory;
 const lot=m.worldState.itemLedger.find(x=>x.name==='养魂丹'&&x.quantity===1);
 m=apply(m,[move(m,'苏月白把丹放进木匣','assistant',{itemId:lot.id,holder:'su',location:'木匣'})],'','苏月白把丹放进木匣').memory;
 const context={userMessage:{id:'adj-u',content:'请把养魂丹放回柜台。'},assistantMessage:{id:'adj-a',content:'苏月白打开木匣。\n\n然后她把丹放下。不是递过去，也不是推到人面前，而是放在台面上，纸包的一角朝着自己这一边。'}};
 const r=adjudicateActionEnvelope({memory:m,envelope:groundTurnLedgerEnvelope(m,null,context),evidenceContext:context});
 assert.equal(r.memory.worldState.itemLedger.find(x=>x.id===lot.id).holder,'');
 assert.equal(r.memory.worldState.itemLedger.find(x=>x.id===lot.id).location,'台面');
 const other={...context,assistantMessage:{id:'adj-other',content:'苏月白看着丹。\n\n拿出一只杯子，把它放在台面上。'}};
 assert.equal(groundTurnLedgerEnvelope(m,null,other),null);
});

test('moving a closed container onto the counter preserves containment and does not claim player pickup',()=>{
 let m=memory();const q='闻雪照把一枚养魂丹放在柜台';m=apply(m,[move(m,q)],q).memory;
 const lot=m.worldState.itemLedger.find(x=>x.name==='养魂丹'&&x.quantity===1);
 m=apply(m,[move(m,'苏月白把丹放进匣里','assistant',{itemId:lot.id,holder:'su',location:'匣'})],'','苏月白把丹放进匣里').memory;
 const context={userMessage:{id:'box-u',content:'请将养魂丹放回柜台。'},assistantMessage:{id:'box-a',content:'苏月白起身开锁。她把那只木匣取出来，托在掌上，走回柜台正中，稳稳放下。麻线没有解开。她退了半步。'}};
 const r=adjudicateActionEnvelope({memory:m,envelope:groundTurnLedgerEnvelope(m,null,context),evidenceContext:context});
 const item=r.memory.worldState.itemLedger.find(x=>x.id===lot.id);
 assert.equal(item.holder,'');assert.equal(item.owner,'闻雪照');assert.equal(item.location,'柜台正中');assert.equal(item.container,'木匣');
 assert.ok(r.memory.worldState.protagonist.inventory.includes('养魂丹×2枚'));
 const unbox=apply(r.memory,[move(r.memory,'苏月白把丹放在柜台正中','assistant',{itemId:lot.id,location:'柜台正中'})],'','苏月白把丹放在柜台正中');
 assert.equal(unbox.result.accepted.length,1);assert.equal(unbox.memory.worldState.itemLedger.find(x=>x.id===lot.id).container,'');
 const next=apply(r.memory,[move(r.memory,'闻雪照把一枚养魂丹取回，收进随身袋','user',{itemId:lot.id,holder:'player',location:'随身'})],'闻雪照把一枚养魂丹取回，收进随身袋').memory;
 assert.equal(next.worldState.itemLedger.find(x=>x.id===lot.id).container,'');
});

test('relative positions beside another person do not mark an actor as leaving the scene', () => {
 const m=memory();m.simulation.actors.push({id:'lin',name:'林青',location:'药铺',status:'在场'});
 const context={userMessage:{id:'relative-u',content:'继续交谈。'},assistantMessage:{id:'relative-a',content:'林青在她左肩旁边站定，望向柜台。'}};
 const envelope=groundTurnLedgerEnvelope(m,null,context);
 assert.equal((envelope?.actions||[]).some(x=>x.type==='actor.move'&&x.actorId==='lin'),false);
 assert.equal(m.simulation.actors.find(x=>x.id==='lin').location,'药铺');
});

test('moving behind the curtain into a back room refines the scene and survives a return',()=>{
 let m=memory();m.worldState.location='药铺';m.simulation.actors.find(x=>x.name==='苏月白').location='药铺';
 const content='后堂忽然有人咳了两声。苏月白放下碗，朝帘子那边偏了下头。「你先坐着。」她掀帘进去，帘子落下。\n\n前堂一下子静下来，只剩炭火声。';
 let context={userMessage:{id:'room-u1',content:'我同意短存，丹还在我这里。'},assistantMessage:{id:'room-a1',content}};
 let envelope=groundTurnLedgerEnvelope(m,null,context), result=adjudicateActionEnvelope({memory:m,envelope,evidenceContext:context});m=result.memory;
 let actor=m.simulation.actors.find(x=>x.name==='苏月白');
 assert.equal(m.worldState.location,'药铺前堂');assert.equal(actor.location,'药铺后堂');
 const message={turnFrame:{validation:{status:'accepted'},scene:{location:'药铺',presentActors:['闻雪照','苏月白']}},roleplayPanels:{sceneStatus:'地点：药铺\n在场：闻雪照、苏月白'}};reconcileMessagePresence(message,m);assert.deepEqual(message.turnFrame.scene.presentActors,['闻雪照']);assert.equal(message.turnFrame.scene.location,'药铺前堂');assert.match(message.roleplayPanels.sceneStatus,/地点：药铺前堂/u);
 context={userMessage:{id:'room-u2',content:'我在前堂等她回来。'},assistantMessage:{id:'room-a2',content:'苏月白从后堂掀帘走回前堂，重新站到柜台后。'}};
 envelope=groundTurnLedgerEnvelope(m,null,context);m=adjudicateActionEnvelope({memory:m,envelope,evidenceContext:context}).memory;actor=m.simulation.actors.find(x=>x.name==='苏月白');
 assert.equal(actor.location,'药铺前堂');assert.notEqual(actorScenePresence(m,'苏月白'),'absent');
});

test('room transitions reject plans, conditionals, unbound curtains and player-follow uncertainty',()=>{
 for(const content of ['后堂有人咳，苏月白朝帘子看去，她没有掀帘进去。前堂安静下来。','如果后堂有人咳，苏月白便走进后堂。前堂安静下来。','苏月白正要走进后堂。前堂静下来。','苏月白掀帘进去。前堂静下来。','后堂有人咳，苏月白朝帘子望去，药童走进后堂。前堂静下来。']){
  const m=memory();m.worldState.location='药铺';m.simulation.actors.find(x=>x.name==='苏月白').location='药铺';
  const context={userMessage:{id:'negative-room-u',content:'继续。'},assistantMessage:{id:'negative-room-a',content}};
  const envelope=groundTurnLedgerEnvelope(m,null,context);const next=envelope?adjudicateActionEnvelope({memory:m,envelope,evidenceContext:context}).memory:m;
  assert.equal(next.worldState.location,'药铺',content);assert.equal(next.simulation.actors.find(x=>x.name==='苏月白').location,'药铺',content);
 }
 const m=memory();m.worldState.location='药铺';m.simulation.actors.find(x=>x.name==='苏月白').location='药铺';
 const context={userMessage:{id:'follow-u',content:'闻雪照也跟着她走进后堂。'},assistantMessage:{id:'follow-a',content:'苏月白走进后堂。前堂一下子静下来。'}};
 const next=adjudicateActionEnvelope({memory:m,envelope:groundTurnLedgerEnvelope(m,null,context),evidenceContext:context}).memory;
 assert.equal(next.worldState.location,'药铺','a follower does not establish that the player stayed in front');
});

test('an actual later building exit supersedes an earlier room return',()=>{
 const m=memory();m.worldState.location='药铺前堂';m.simulation.actors.find(x=>x.name==='苏月白').location='药铺后堂';
 const context={userMessage:{id:'room-exit-u',content:'继续。'},assistantMessage:{id:'room-exit-a',content:'苏月白走回前堂。她拿起药箱，走出药铺。'}};
 const next=adjudicateActionEnvelope({memory:m,envelope:groundTurnLedgerEnvelope(m,null,context),evidenceContext:context}).memory;
 assert.equal(next.simulation.actors.find(x=>x.name==='苏月白').status,'已离场');
});

test('a custodian can return between rooms without relinquishing the stored item',()=>{
 const m=memory();m.worldState.location='药铺前堂';const a=m.simulation.actors.find(x=>x.name==='苏月白');a.location='药铺后堂';a.status='在后堂';
 m.worldState.itemLedger=[{id:'pill-room',name:'养魂丹',quantity:1,owner:'闻雪照',holder:'',location:'药铺抽屉',container:'木匣',custodian:'苏月白'}];
 m.worldState.commitments=[{id:'deposit-room',title:'短存',terms:'免费保管养魂丹，可随时取回',actor:'闻雪照',counterparty:'苏月白',status:'executed',history:[]}];
 const context={userMessage:{id:'custody-room-u',content:'我在前堂等她。'},assistantMessage:{id:'custody-room-a',content:'苏月白从后堂走回前堂，站在柜台后。'}};
 const result=adjudicateActionEnvelope({memory:m,envelope:groundTurnLedgerEnvelope(m,null,context),evidenceContext:context});
 assert.equal(result.memory.simulation.actors.find(x=>x.name==='苏月白').location,'药铺前堂');
 assert.equal(result.memory.worldState.itemLedger[0].custodian,'苏月白');assert.equal(result.memory.worldState.commitments[0].status,'executed');
});

test('local posture and furniture cannot create departure, while explicit exits and named destinations still do',()=>{
 const m=memory();const actor=m.simulation.actors.find(x=>x.name==='苏月白');actor.location='药铺';actor.status='在场';
 for(const content of ['苏月白在长案前背对着门。','苏月白在桌边低头整理药材。','苏月白在药柜旁看着门外。','苏月白在柜台后抬手。','苏月白在底上铺了两层丝绵。','苏月白在匣底铺一层软布。','苏月白在盒底铺开丝绵。']){
  const context={userMessage:{id:'posture-u',content:'继续。'},assistantMessage:{id:'posture-a',content}};
  const envelope=groundTurnLedgerEnvelope(m,null,context);
  const after=(envelope?adjudicateActionEnvelope({memory:m,envelope,evidenceContext:context}).memory:m).simulation.actors.find(x=>x.id==='su');assert.notEqual(after.status,'已离场',content);assert.equal(after.location,'药铺',content);
 }
 for(const content of ['苏月白在长案前，随后离开药铺。','苏月白走出药铺。','苏月白前往东巷。','苏月白在药铺门外。','苏月白在底上铺了丝绵，随后离开药铺。','苏月白在糕点铺内。']){
  const context={userMessage:{id:'exit-u',content:'请去东巷。'},assistantMessage:{id:'exit-a',content}};
  const result=adjudicateActionEnvelope({memory:m,envelope:groundTurnLedgerEnvelope(m,null,context),evidenceContext:context});
  assert.equal(result.memory.simulation.actors.find(x=>x.id==='su').status,'已离场',content);
 }
 const outside=memory();outside.worldState.location={current:'药铺门外'};const outsideActor=outside.simulation.actors.find(x=>x.id==='su');outsideActor.location='药铺门外';outsideActor.status='在场';
 const context={userMessage:{id:'outside-u',content:'继续。'},assistantMessage:{id:'outside-a',content:'苏月白在药铺门外。'}};
 const envelope=groundTurnLedgerEnvelope(outside,null,context);const observed=envelope?adjudicateActionEnvelope({memory:outside,envelope,evidenceContext:context}).memory:outside;
 assert.equal(observed.simulation.actors.find(x=>x.id==='su').status,'在场');
});

test('a real departure survives an unrelated later negation and overrides contradictory model presence',()=>{
 const m=memory();m.simulation.actors.find(x=>x.name==='苏月白').location='药铺';
 for(const quote of ['苏月白背起药箱出门，沿墙根往东走，没有回头。','苏月白走出十几步，忽然在巷子中间停住，回身看了一眼。']) {
  const context={userMessage:{id:'travel-u',content:'请去送药。'},assistantMessage:{id:'travel-a',content:quote}};
  const actor=m.simulation.actors.find(x=>x.name==='苏月白');
  const envelope=groundTurnLedgerEnvelope(m,env([{type:'actor.move',actorId:actor.id,location:'东巷目的地'},{type:'actor.status',actorId:actor.id,status:'在场'}]),context);
  const r=adjudicateActionEnvelope({memory:m,envelope,evidenceContext:context});
  const after=r.memory.simulation.actors.find(x=>x.id===actor.id);
  assert.equal(after.status,'已离场');assert.notEqual(after.location,'东巷目的地');
 }
 const denied=groundTurnLedgerEnvelope(m,null,{userMessage:{content:'继续。'},assistantMessage:{content:'苏月白没有出门，只是提起药箱。苏月白提着药箱，并未离开药铺。'}});
 assert.equal((denied?.actions||[]).some(a=>a.type==='actor.move'),false);
});

test('a named person in an attributive object does not steal the depositing actor',()=>{
 const m=memory();
 const context={userMessage:{id:'attr-u',content:'闻雪照把一枚养魂丹放在柜台。'},assistantMessage:{id:'attr-a',content:'苏月白将闻雪照放在柜台上的那枚养魂丹放进木匣，木匣搁回药柜。'}};
 const envelope=groundTurnLedgerEnvelope(m,null,context);
 const r=adjudicateActionEnvelope({memory:m,envelope,evidenceContext:context});
 assert.ok(initialItemLedger(r.memory).some(x=>x.name==='养魂丹'&&x.quantity===1&&x.holder==='苏月白'&&x.location==='木匣'));
});

test('a route along an alley records departure without inferring arrival at the requested destination',()=>{
 const m=memory();m.simulation.actors.find(x=>x.name==='苏月白').location='药铺';
 const context={userMessage:{id:'route-u',content:'请去东巷送药。'},assistantMessage:{id:'route-a',content:'苏月白应了一声，从药柜之间走出来。她走过门槛时侧了侧身，随后便沿巷子的东头去了。'}};
 const envelope=groundTurnLedgerEnvelope(m,null,context);
 const r=adjudicateActionEnvelope({memory:m,envelope,evidenceContext:context});
 const actor=r.memory.simulation.actors.find(x=>x.name==='苏月白');
 assert.equal(actor.status,'已离场');assert.match(actor.location,/巷子的东头.*途中/u);
});

test('a trip to a doorway fixture followed by the same actor returning keeps final scene',()=>{
 const m=memory();m.worldState.location='药铺';const actor=m.simulation.actors.find(x=>x.name==='苏月白');actor.location='药铺';actor.status='在场';
 const content='苏月白走到内间门口那排药柜前，拉开抽屉，回来时手里多了一块干净的粗布。';
 const context={userMessage:{id:'return-local-u',content:'继续。'},assistantMessage:{id:'return-local-a',content}};const envelope=groundTurnLedgerEnvelope(m,null,context);const after=envelope?adjudicateActionEnvelope({memory:m,envelope,evidenceContext:context}).memory:m;
 assert.equal(after.simulation.actors.find(x=>x.name==='苏月白').location,'药铺');assert.equal(actorScenePresence(after,'苏月白'),'present');
 const msg={turnFrame:{validation:{status:'accepted'},scene:{location:'药铺',presentActors:['闻雪照']}}};reconcileMessagePresence(msg,after);assert.ok(msg.turnFrame.scene.presentActors.includes('苏月白'));
});
test('a local doorway visit without return or another actor returning does not imply the original person returned',()=>{
 for(const content of ['苏月白走到内间门口那排药柜前，拉开抽屉。','苏月白走到内间门口那排药柜前，药童回来时手里拿着布。']){
  const m=memory();m.worldState.location='药铺';const actor=m.simulation.actors.find(x=>x.name==='苏月白');actor.location='药铺';actor.status='在场';const context={userMessage:{id:'return-negative-u',content:'继续。'},assistantMessage:{id:'return-negative-a',content}};const envelope=groundTurnLedgerEnvelope(m,null,context);const after=envelope?adjudicateActionEnvelope({memory:m,envelope,evidenceContext:context}).memory:m;assert.notEqual(after.simulation.actors.find(x=>x.name==='苏月白').location,'药铺',content);
 }
});

test('a local fixture visit with an explicitly resumed return in the next sentence keeps the actor in scene',()=>{
 const m=memory();m.worldState.location='药铺';const actor=m.simulation.actors.find(x=>x.name==='苏月白');actor.location='药铺';actor.status='在场';
 const content='苏月白走到内间门口那排药柜前，拉开抽屉。抽屉里压着药包，她把它们挪到下面一层，回来时手里多了一块布。';const context={userMessage:{id:'return-next-u',content:'继续。'},assistantMessage:{id:'return-next-a',content}};const envelope=groundTurnLedgerEnvelope(m,null,context);const after=envelope?adjudicateActionEnvelope({memory:m,envelope,evidenceContext:context}).memory:m;
 assert.equal(after.simulation.actors.find(x=>x.name==='苏月白').location,'药铺');assert.equal(actorScenePresence(after,'苏月白'),'present');
});

test('an observed local return makes an initially background actor present in the frame',()=>{
 const m=memory();m.worldState.location='药铺';const actor=m.simulation.actors.find(x=>x.name==='苏月白');actor.location='药铺';actor.status='background-active';const content='苏月白走到药柜前，回来时手里多了一块布。';const context={userMessage:{id:'background-return-u',content:'继续。'},assistantMessage:{id:'background-return-a',content}};const envelope=groundTurnLedgerEnvelope(m,null,context);const after=envelope?adjudicateActionEnvelope({memory:m,envelope,evidenceContext:context}).memory:m;assert.equal(actorScenePresence(after,'苏月白'),'present');
});

test('a background actor performing a concrete action in the same scene is present',()=>{
 const m=memory();m.worldState.location='药铺';const actor=m.simulation.actors.find(x=>x.name==='苏月白');actor.location='药铺';actor.status='background-active';const content='苏月白把手在围腰上擦了擦，低头整理药材。';const context={userMessage:{id:'observed-present-u',content:'继续。'},assistantMessage:{id:'observed-present-a',content}};const envelope=groundTurnLedgerEnvelope(m,null,context);const after=envelope?adjudicateActionEnvelope({memory:m,envelope,evidenceContext:context}).memory:m;assert.equal(actorScenePresence(after,'苏月白'),'present');const msg={turnFrame:{validation:{status:'accepted'},scene:{location:'药铺',presentActors:['闻雪照']}}};reconcileMessagePresence(msg,after);assert.ok(msg.turnFrame.scene.presentActors.includes('苏月白'));
});
test('a mention, recollection, hypothetical action or different scene cannot manufacture presence',()=>{
 for(const content of ['闻雪照想起苏月白把药包放好。','如果苏月白把药包放好，她就回来。','苏月白曾经把药包放好。','苏月白准备把药包放好。','闻雪照说：「苏月白把药包放好。」']){
  const m=memory();m.worldState.location='药铺';const actor=m.simulation.actors.find(x=>x.name==='苏月白');actor.location='药铺';actor.status='background-active';const context={userMessage:{id:'unseen-u',content:'继续。'},assistantMessage:{id:'unseen-a',content}};const envelope=groundTurnLedgerEnvelope(m,null,context);const after=envelope?adjudicateActionEnvelope({memory:m,envelope,evidenceContext:context}).memory:m;assert.equal(after.simulation.actors.find(x=>x.name==='苏月白').status,'background-active',content);
 }
 const m=memory();m.worldState.location='药铺';const actor=m.simulation.actors.find(x=>x.name==='苏月白');actor.location='东巷';actor.status='background-active';const content='苏月白把手在围腰上擦了擦。';const context={userMessage:{id:'other-place-u',content:'继续。'},assistantMessage:{id:'other-place-a',content}};const envelope=groundTurnLedgerEnvelope(m,null,context);const after=envelope?adjudicateActionEnvelope({memory:m,envelope,evidenceContext:context}).memory:m;assert.equal(actorScenePresence(after,'苏月白'),'absent');
});
test('an actual later departure overrides an earlier same-scene action',()=>{
 const m=memory();m.worldState.location='药铺';const actor=m.simulation.actors.find(x=>x.name==='苏月白');actor.location='药铺';actor.status='background-active';const content='苏月白把手在围腰上擦了擦。苏月白走出药铺。';const context={userMessage:{id:'observed-left-u',content:'继续。'},assistantMessage:{id:'observed-left-a',content}};const envelope=groundTurnLedgerEnvelope(m,null,context);const after=envelope?adjudicateActionEnvelope({memory:m,envelope,evidenceContext:context}).memory:m;assert.equal(actorScenePresence(after,'苏月白'),'absent');
});

test('a player moving away does not establish another background actor in the new scene',()=>{
 const m=memory();m.worldState.location='药铺';const actor=m.simulation.actors.find(x=>x.name==='苏月白');actor.location='药铺';actor.status='background-active';const context={userMessage:{id:'player-left-u',content:'闻雪照走到东巷。'},assistantMessage:{id:'player-left-a',content:'苏月白把药包整理好。'}};const envelope=groundTurnLedgerEnvelope(m,null,context);const after=envelope?adjudicateActionEnvelope({memory:m,envelope,evidenceContext:context}).memory:m;assert.equal(after.simulation.actors.find(x=>x.name==='苏月白').status,'background-active');
});
