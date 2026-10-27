import test from 'node:test';
import assert from 'node:assert/strict';
import { counterpartyResponse } from '../server/simulation/commitmentDialogue.js';
import { ensureSimulationMemory } from '../server/simulation/npcSimulation.js';
import { groundTurnLedgerEnvelope } from '../server/simulation/groundedLedger.js';
import { adjudicateActionEnvelope, replayActionHistory } from '../server/simulation/worldStateArbiter.js';
import { WorldSimulationService } from '../server/services/worldSimulationService.js';
import { SessionService } from '../server/services/sessionService.js';
import { JsonStore } from '../server/lib/jsonStore.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const terms='免费保管一枚养魂丹至今日酉时，我可随时取回，不加手续或其他要求';
const options={counterparty:'苏月白',player:'闻雪照',actors:['苏月白','林青'],terms,allowShort:true};
const response='苏月白说：「你把它搁我这儿，不要灵石，不要凭证，不问来路——这三样我都应了。」她继续说：「酉时之前，随时来取。我若不在柜前，就在后间碾药，喊一声便听得见。」她补充：「我不收你的东西，就不能把干系推给你。」';

test('conditional responsibility is not a refusal; ambiguous access remains attributable',()=>{
  const result=counterpartyResponse({...options,content:response});
  assert.equal(result.decision,'uncertain');
  assert.match(result.quote,/三样我都应了/);
  assert.ok(result.observations.some(x=>x.kind==='pickup-access-uncertain' && /后间碾药/.test(x.quote)));
  const assent='苏月白说：「这三样我都应了。我不收你的东西，就不能把干系推给你。」';
  assert.equal(counterpartyResponse({...options,content:assent}).decision,'accepted');
  for(const content of ['苏月白说：「我不收你的东西。」','苏月白说：「我不收你的东西，就不能把干系推给你，我不同意这方案。」','苏月白说：「我不收你的东西，就不能把干系推给你。」她接着说：「这短存我不接受。」'])
    assert.equal(counterpartyResponse({...options,content}).decision,'declined',content);
  assert.notEqual(counterpartyResponse({...options,content:'林青说：「这三样我都应了。」'})?.decision,'accepted');
});

test('uncertain custody response survives multiple turns without inventing agreement or delivery',()=>{
  let memory=ensureSimulationMemory({worldState:{protagonist:{name:'闻雪照',inventory:['三枚养魂丹']},location:{current:'药铺'}},simulation:{actors:[{id:'su',name:'苏月白'}]}});
  const turn=(n,user,assistant)=>{const context={userMessage:{id:`u${n}`,content:user},assistantMessage:{id:`a${n}`,content:assistant}}; const envelope=groundTurnLedgerEnvelope(memory,null,context); if(envelope)memory=adjudicateActionEnvelope({memory,envelope,evidenceContext:context}).memory;};
  turn(1,`我想商量短存：短存条件是${terms}。请苏月白回应。`,response);
  assert.equal(memory.worldState.commitments[0].status,'proposed');
  assert.equal(memory.worldState.commitments[0].counterpartyResponse.decision,'uncertain');
  turn(2,`我同意短存，${terms}。丹还在我这里。`,'苏月白说：「我听见了。」');
  assert.equal(memory.worldState.commitments[0].status,'proposed');
  assert.ok(memory.worldState.protagonist.inventory.includes('三枚养魂丹'));
  turn(3,'请确认我来取时是否随时能取，不必等待。','苏月白说：「可以，我同意原条件。」');
  assert.equal(memory.worldState.commitments[0].status,'committed');
});

test('clarification survives session reload and replay without premature custody',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'custody-clarification-'));
  try {
    let sessions=new SessionService(new JsonStore(dir));
    let session=await sessions.createSessionWithConfig({id:'clarification',title:'clarification',config:{}});
    session.memory=ensureSimulationMemory({worldState:{protagonist:{name:'闻雪照',inventory:['三枚养魂丹']},location:{current:'药铺'}},simulation:{actors:[{id:'su',name:'苏月白'}]}});
    session.memory.worldStateBaseline=structuredClone(session.memory.worldState);
    session.memory.simulationBaseline=structuredClone(session.memory.simulation);
    const turns=[
      [`我想商量短存：短存条件是${terms}。请苏月白回应。`,response],
      [`我同意短存，${terms}。丹还在我这里。`,'苏月白说：「我听见了。」'],
      ['请确认我来取时是否随时能取，不必等待。','苏月白说：「可以，我同意原条件。」']
    ];
    for(const [i,[u,a]] of turns.entries()){
      const userMessage={id:`u${i}`,role:'user',content:u},assistantMessage={id:`a${i}`,role:'assistant',content:a};
      session.messages.push(userMessage,assistantMessage);
      new WorldSimulationService({sessionService:sessions}).applyTurn({session,userMessage,assistantMessage,actionEnvelope:null});
      await sessions.saveSession(session);sessions=new SessionService(new JsonStore(dir));session=await sessions.getSession('clarification');
      assert.equal(session.memory.worldState.commitments[0].status,i<2?'proposed':'committed');
      assert.ok(session.memory.worldState.protagonist.inventory.includes('三枚养魂丹'));
    }
    const replay=replayActionHistory({memory:session.memory,messages:session.messages}).memory;
    assert.deepEqual(replay.worldState.commitments,session.memory.worldState.commitments);
    assert.deepEqual(replay.worldState.itemLedger,session.memory.worldState.itemLedger);
  } finally {await fs.rm(dir,{recursive:true,force:true});}
});

test('conditional delayed pickup and indirect handling are retained together without inventing refusal',()=>{
  const content='苏月白说：「丹交我这里，不加手续，随时取。」她说：「不过我不碰它，不揭盖，不看丹色。」她继续说：「我若在后堂配药，你喊一声，我未必立刻听得见。所以最好挑我在柜台的时候来取。」';
  const result=counterpartyResponse({...options,content});
  assert.equal(result.decision,'uncertain');
  assert.ok(result.observations.some(x=>x.kind==='handling-method-uncertain' && content.includes(x.quote)));
  assert.ok(result.observations.some(x=>x.kind==='pickup-access-uncertain' && content.includes(x.quote)));
  for(const s of [
    '苏月白说：「我不同意保管这枚丹。」',
    '苏月白说：「我不碰它，不看丹色。我不接受这个短存方案。」'
  ])assert.equal(counterpartyResponse({...options,content:s})?.decision,'declined',s);
  for(const s of [
    '林青说：「丹我不碰。」',
    '苏月白说：「如果我不碰丹，会怎么样？」',
    '苏月白说：「不是我不碰丹，我会亲手收好。」',
    '苏月白说：「我在后堂时，喊一声我立刻听见，不影响取回。」'
  ])assert.notEqual(counterpartyResponse({...options,content:s})?.decision,'uncertain',s);
});

test('handling and pickup ambiguity blocks commitment until a fresh clarification',()=>{
  let memory=ensureSimulationMemory({worldState:{protagonist:{name:'闻雪照',inventory:['三枚养魂丹']},location:{current:'药铺'}},simulation:{actors:[{id:'su',name:'苏月白'}]}});
  const turn=(n,user,assistant)=>{const context={userMessage:{id:`handling-u${n}`,content:user},assistantMessage:{id:`handling-a${n}`,content:assistant}};const e=groundTurnLedgerEnvelope(memory,null,context);if(e)memory=adjudicateActionEnvelope({memory,envelope:e,evidenceContext:context}).memory;};
  turn(1,`我想商量短存：短存条件是${terms}。请苏月白回应。`,'苏月白说：「这丹我不碰，不看丹色。」她接着说：「我若在后堂配药，你喊一声，我未必立刻听得见。所以最好挑我在柜台的时候来取。」');
  assert.equal(memory.worldState.commitments[0].counterpartyResponse.decision,'uncertain');
  turn(2,`我同意短存，${terms}。丹还在我这里。`,'苏月白说：「我听见了。」');
  assert.equal(memory.worldState.commitments[0].status,'proposed');
  turn(3,'请确认按原条件收存且随时可以取回。','苏月白说：「可以，我同意原条件。」');
  assert.equal(memory.worldState.commitments[0].status,'committed');
  assert.ok(memory.worldState.protagonist.inventory.includes('三枚养魂丹'));
});

test('another person declining a separate request is not the custodian declining storage',()=>{
  for(const conditional of ['因为你不答应','因为您不同意','即使她不接受','哪怕他不答应','就算对方不同意','因为闻雪照不答应','即使林青不同意']){
    const content=`苏月白说：「好。」她补充：「我不会${conditional}就改口，这丹照旧替你保管。」`;
    assert.equal(counterpartyResponse({...options,content})?.decision,'accepted',content);
    const denied=`苏月白说：「好。」她补充：「我不会${conditional}就改口，但我不接受这个短存方案。」`;
    assert.equal(counterpartyResponse({...options,content:denied})?.decision,'declined',denied);
  }
  for(const content of ['苏月白说：「我不答应短存。」','苏月白说：「我因为太忙不同意短存。」','苏月白说：「好。」她说：「原方案我不接受。」'])
    assert.equal(counterpartyResponse({...options,content})?.decision,'declined',content);
});

test('a player confirmation and a separate optional request do not negate custody',()=>{
  let memory=ensureSimulationMemory({worldState:{protagonist:{name:'闻雪照',inventory:['三枚养魂丹']},location:{current:'药铺'}},simulation:{actors:[{id:'su',name:'苏月白'}]}});
  const turn=(n,user,assistant)=>{const context={userMessage:{id:`other-u${n}`,content:user},assistantMessage:{id:`other-a${n}`,content:assistant}};const e=groundTurnLedgerEnvelope(memory,null,context);if(e)memory=adjudicateActionEnvelope({memory,envelope:e,evidenceContext:context}).memory;};
  turn(1,`我想商量短存：短存条件是${terms}。请苏月白回应。`,'苏月白说：「这格子先给你空着。」');
  assert.equal(memory.worldState.commitments[0].status,'proposed');
  turn(2,`我同意短存，${terms}。丹还在我这里。`,'苏月白说：「好。」她补充：「你若不答应另一件事，我也不勉强。这匣丹一样替你看着，我不会因为你不答应就改口。」');
  assert.equal(memory.worldState.commitments[0].counterpartyResponse.decision,'accepted');
  assert.equal(memory.worldState.commitments[0].status,'committed');
  assert.ok(memory.worldState.protagonist.inventory.includes('三枚养魂丹'));
});

test('a concrete disclosure demand and its refusal consequence remain attributable even when the proposal is declined',()=>{
  const content='苏月白说：「我不答应原短存。你得答我一句实话，这枚丹是给谁备的。」她说：「你不肯答，那也容易。」她继续说：「丹你收回去，就当我没说过。」';
  const result=counterpartyResponse({...options,content});
  assert.equal(result.decision,'declined');
  const observation=result.observations.find(x=>x.kind==='disclosure-question-gate');
  assert.ok(observation && content.includes(observation.quote) && content.includes(observation.contextQuote) && content.includes(observation.outcomeQuote));
  for(const other of [
    '苏月白说：「你得答我一句实话，这丹是给谁备的。」林青说：「你不肯答，丹你拿回去。」',
    '苏月白说：「你不必回答，这丹是给谁备的都行。」她说：「你不肯答也可以收存。」',
    '苏月白说：「这丹是给谁备的？」她说：「你不肯答，也没有关系。」',
    '苏月白说：「你得答我一句实话，这丹是给谁备的。」她说：「你不肯答，丹你收回去。」她说：「不用回答也可以收存。」'
  ])assert.ok(!counterpartyResponse({...options,content:other})?.observations?.some(x=>x.kind==='disclosure-question-gate'),other);
});

test('a declined conditional offer does not become committed without a fresh agreement',()=>{
  let memory=ensureSimulationMemory({worldState:{protagonist:{name:'闻雪照',inventory:['三枚养魂丹']},location:{current:'药铺'}},simulation:{actors:[{id:'su',name:'苏月白'}]}});
  const turn=(n,user,assistant)=>{const context={userMessage:{id:`purpose-u${n}`,content:user},assistantMessage:{id:`purpose-a${n}`,content:assistant}};const e=groundTurnLedgerEnvelope(memory,null,context);if(e)memory=adjudicateActionEnvelope({memory,envelope:e,evidenceContext:context}).memory;};
  turn(1,`我想商量短存：短存条件是${terms}。请苏月白回应。`,'苏月白说：「我不接受原短存。你得答我一句实话，这丹是给谁备的。」她说：「你不肯答，那也容易。」她接着说：「丹你收回去。」');
  assert.equal(memory.worldState.commitments[0].status,'proposed');
  assert.equal(memory.worldState.commitments[0].counterpartyResponse.decision,'declined');
  assert.ok(memory.worldState.commitments[0].counterpartyResponse.observations.some(x=>x.kind==='disclosure-question-gate'));
  turn(2,`我同意短存，${terms}。丹还在我这里。`,'苏月白说：「我还是不答应。」');
  assert.equal(memory.worldState.commitments[0].status,'proposed');
  assert.ok(memory.worldState.protagonist.inventory.includes('三枚养魂丹'));
});

test('an invitation to deposit is not revoked by declining unrelated actions involving visitors',()=>{
  const content='苏月白说：「丹你放我这儿。酉时之前，什么时候来取都行。不收钱。」她接着说：「我不替你把人挡在门外，也不把人领到你面前。这两件事，我都不做。」';
  const answer=counterpartyResponse({...options,content});assert.equal(answer.decision,'accepted');assert.match(answer.quote,/丹你放我这儿/);
  for(const reply of [
    '苏月白说：「丹你放我这儿。午时之前，什么时候来取都行。不收钱。」',
    '苏月白说：「如果丹你放我这儿，酉时之前什么时候来取都行，不收钱。」',
    '苏月白说：「丹你放我这儿。酉时之前，什么时候来取都不行。不收钱。」',
    '苏月白说：「丹你放我这儿。酉时之前，什么时候来取都行，但必须先交押金。」',
    '林青说：「丹你放我这儿。酉时之前，什么时候来取都行。不收钱。」'
  ])assert.notEqual(counterpartyResponse({...options,content:reply})?.decision,'accepted',reply);
  for(const reply of [
    `${content}她补充：「但这个短存方案我不接受。」`,
    '苏月白说：「免费保管和有偿寄存，这两件事我都不做。」',
    '苏月白说：「我不替你把人挡在门外，也不把人领到你面前。这两件事我都不做，丹我也不收。」'
  ])assert.equal(counterpartyResponse({...options,content:reply})?.decision,'declined',reply);
});

test('self-placement and a possible wait retain separate evidence without inventing delivery',()=>{
  const content='苏月白说：「这三条我应了。酉时之前，你什么时候来都行，来了就取。」她接着说：「放这儿。你自己放，我不碰你的丹。」她又说：「我要去后院看火，你若来得不巧，等半盏茶的工夫。」';
  const result=counterpartyResponse({...options,content});assert.equal(result.decision,'uncertain');
  for(const kind of ['self-storage-alternative','pickup-access-uncertain'])assert.ok(result.observations.some(x=>x.kind===kind && content.includes(x.quote)),kind);
  for(const reply of [
    '苏月白说：「丹你不用自己放，我会替你收下。」',
    '林青说：「你自己放，我不碰你的丹。」',
    '苏月白说：「假如你自己放，我不碰你的丹。」',
    '苏月白说：「你自己放，我不碰你的信。」'
  ])assert.ok(!counterpartyResponse({...options,content:reply})?.observations?.some(x=>x.kind==='self-storage-alternative'),reply);
  for(const reply of [
    '苏月白说：「我要去后院看火，你若来得不巧，不必等半盏茶。」',
    '林青说：「我要去后院看火，你若来得不巧，等半盏茶。」',
    '苏月白问：「我要去后院，你来时要等半盏茶吗？」'
  ])assert.ok(!counterpartyResponse({...options,content:reply})?.observations?.some(x=>x.kind==='pickup-access-uncertain'),reply);
});

test('a different handling proposal cannot be committed by confirming only the original terms',()=>{
  let memory=ensureSimulationMemory({worldState:{protagonist:{name:'闻雪照',inventory:['三枚养魂丹']},location:{current:'药铺'}},simulation:{actors:[{id:'su',name:'苏月白'}]}});
  const turn=(n,user,assistant)=>{const context={userMessage:{id:`self-u${n}`,content:user},assistantMessage:{id:`self-a${n}`,content:assistant}};const e=groundTurnLedgerEnvelope(memory,null,context);if(e)memory=adjudicateActionEnvelope({memory,envelope:e,evidenceContext:context}).memory;};
  turn(1,`我想商量短存：短存条件是${terms}。请苏月白回应。`,'苏月白说：「这三条我应了。酉时之前，你什么时候来都行，来了就取。」她说：「放这儿。你自己放，我不碰你的丹。」她说：「我要去后院看火，你若来得不巧，等半盏茶。」');
  const original=memory.worldState.commitments.find(x=>x.title==='短存'),alternative=memory.worldState.commitments.find(x=>x.title==='自行存取');
  assert.equal(original.counterpartyResponse.decision,'uncertain');assert.equal(alternative.status,'proposed');assert.equal(alternative.offerReference.time,'酉时之前');
  assert.ok(original.counterpartyResponse.observations.some(x=>x.kind==='pickup-access-uncertain'));
  turn(2,`我同意短存，${terms}。丹还在我这里。`,'苏月白说：「我听见了。」');
  assert.equal(memory.worldState.commitments.find(x=>x.title==='短存').status,'proposed');
  assert.ok(memory.worldState.protagonist.inventory.includes('三枚养魂丹'));
});
