import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcileRejectedItemClaims} from '../server/agent/rejectedItemClaims.js';
const memory={worldState:{protagonist:{name:'沈砚'},itemLedger:[{id:'pill',name:'凝露丹',quantity:1,owner:'沈砚',holder:'沈砚',location:'随身'},{id:'letter',name:'白信',quantity:1,owner:'沈砚',holder:'沈砚',location:'随身'}]}};
const make=()=>({turnFrame:{scene:{summary:'凝露丹已入青瓷匣',presentActors:['沈砚','陈舟']},stateDelta:{summary:'凝露丹已交存',facts:[{text:'凝露丹在匣中',status:'confirmed'},{text:'白信仍在沈砚身上',status:'confirmed'}]},evidence:[{text:'凝露丹已放入匣中',status:'confirmed'},{text:'陈舟在药铺',status:'confirmed'}],panels:{sceneStatus:'地点：药铺\n物品：凝露丹已入匣'},validation:{status:'accepted',factAdmission:'grounded',groundedFactCount:2}},roleplayPanels:{sceneStatus:'地点：药铺\n物品：凝露丹已入匣'}});
const invalid={type:'item.move',itemId:'pill',holder:'陈舟',location:'青瓷匣',container:'青瓷匣'};
test('a rejected item move removes only unsupported item claims from structured projections',()=>{
 const message=make();const result={accepted:[{action:{type:'clock.advance'}}],rejected:[{action:invalid,code:'LEDGER_HANDOVER_REQUIRED'}]};
 assert.equal(reconcileRejectedItemClaims(message,result,memory),true);assert.equal(message.turnFrame.scene.summary,'');assert.equal(message.turnFrame.stateDelta.summary,'');
 assert.deepEqual(message.turnFrame.stateDelta.facts.map(x=>x.text),['白信仍在沈砚身上']);assert.deepEqual(message.turnFrame.evidence.map(x=>x.text),['陈舟在药铺']);
 assert.equal(message.turnFrame.validation.factAdmission,'candidate-only');assert.equal(message.roleplayPanels.sceneStatus,'地点：药铺');assert.deepEqual(message.turnFrame.scene.presentActors,['沈砚','陈舟']);
});
test('an equivalent accepted action prevents a duplicate rejected action from erasing valid claims',()=>{
 const message=make();const before=structuredClone(message);const result={accepted:[{action:{...invalid}}],rejected:[{action:{...invalid},code:'LEDGER_DUPLICATE_EVIDENCE'}]};
 assert.equal(reconcileRejectedItemClaims(message,result,memory),false);assert.deepEqual(message,before);
});
test('an accepted earlier action on the same item does not validate a different rejected destination',()=>{
 const message=make();const result={accepted:[{action:{...invalid,location:'柜台',container:''}}],rejected:[{action:invalid,code:'LEDGER_ITEM_NOT_GROUNDED'}]};
 assert.equal(reconcileRejectedItemClaims(message,result,memory),true);assert.equal(message.turnFrame.scene.summary,'');
});
