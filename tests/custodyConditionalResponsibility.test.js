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
