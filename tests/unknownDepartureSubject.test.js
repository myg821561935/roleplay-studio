import test from 'node:test';
import assert from 'node:assert/strict';
import {actorDepartureEvents} from '../server/simulation/actorMovementEvidence.js';
import {continuityProse} from '../server/agent/sceneContinuity.js';
import {inspectAgreementReply} from '../server/agent/agreementGuard.js';
import {ensureSimulationMemory} from '../server/simulation/npcSimulation.js';
import {resolveActingPerson} from '../server/simulation/actorReferences.js';

const actors=['闻雪照','苏月白','陈舟'];
const departure=content=>actorDepartureEvents({content:continuityProse(content),actors});
test('an unnamed visitor remains the subject after looking at named people',()=>{
 const quote='走到柜台前三步，他停下来，取下斗笠';
 const content=`苏月白站在柜台。斗笠修士站起来了。他走过来。他先看苏月白，再看闻雪照。${quote}。`;
 assert.equal(resolveActingPerson({content,quote,actors}), '');
});
test('an unnamed visitor who stands up interrupts a prior known actor',()=>{
 const quote='走到柜台前三步，他停下来，取下斗笠';
 const content=`苏月白把药匣挪好。靠门长凳上的斗笠修士站起来了。他走过来，脚步不重。${quote}。`;
 assert.equal(resolveActingPerson({content,quote,actors}), '');
});
const m=()=>ensureSimulationMemory({worldState:{location:'药铺',protagonist:{name:'闻雪照',inventory:[]},itemLedger:[{id:'pill',name:'养魂丹',quantity:1,owner:'闻雪照',holder:'苏月白',location:'木匣'}],commitments:[{id:'storage',title:'短存',terms:'免费保管养魂丹，随时取回',counterparty:'苏月白',actor:'闻雪照',status:'executed',history:[]}]},simulation:{actors:[{id:'su',name:'苏月白',location:'药铺',status:'在场'},{id:'chen',name:'陈舟',location:'药铺',status:'在场'}]}});
for(const content of [
 '苏月白把手收回。挑水的人从门外过了，木桶晃出两声闷水响，走远了。苏月白往门口瞥一眼。',
 '苏月白站在柜台。挑着柴的老人经过，步子越走越快，走远了。',
 '苏月白收起药秤。送信的少年从街边走过，衣角在风里飘了两下，走远了。',
 '苏月白看向闻雪照。一个卖水人从门外过了，木桶晃出水响，走远了。',
 '苏月白收起药秤。挑水的人从门外过了，走远了。',
 '苏月白收起药秤。木桶从门外滚过，走远了。',
 '苏月白看了挑水的人，仍站在柜台。',
 '苏月白没有走远，仍站在柜台。',
 '苏月白没出门。',
 '苏月白说：「挑水的人从门外过了，走远了。」苏月白仍在柜台。'
])test(`unrelated passing persons and negated or quoted departures are not attributed: ${content}`,()=>{
 assert.deepEqual(departure(content),[]);
 assert.ok(!inspectAgreementReply(content,m(),'请苏月白留在药铺。').issues.some(x=>x.kind==='custodian-departure'));
});
for(const content of [
 '苏月白把手收回。挑水的人从门外过了，木桶晃出两声闷水响。苏月白走远了。',
 '苏月白站在柜台。挑水的人从门外过了，苏月白走出药铺。',
 '陈舟站在门口，苏月白把匣子留下。苏月白走出药铺。',
 '苏月白看了闻雪照。她走出药铺。'
 ,'苏月白看了闻雪照。晨光从窗外进来。她走出药铺。'
])test(`a new explicit actor or unambiguous pronoun still records actual departure: ${content}`,()=>{
 assert.ok(departure(content).some(x=>x.actor==='苏月白'));
 assert.ok(inspectAgreementReply(content,m(),'请苏月白留在药铺。').issues.some(x=>x.kind==='custodian-departure'));
});
test('a pronoun after an unknown person remains ambiguous instead of guessing the custodian',()=>{
 assert.deepEqual(departure('苏月白站在柜台。挑水的人从门外过了。她走远了。'),[]);
});
for(const object of ['木桶','马车','货车','牛车','车轮','木船'])test(`an explicitly gendered pronoun can return to the known person after ${object} moves`,()=>{
 const content=`苏月白站在柜台。${object}从门外滚过。她走出药铺。`;
 assert.ok(departure(content).some(x=>x.actor==='苏月白'));
 assert.ok(inspectAgreementReply(content,m(),'请苏月白留在药铺。').issues.some(x=>x.kind==='custodian-departure'));
 assert.deepEqual(departure(`苏月白站在柜台。${object}从门外滚过，走远了。`),[]);
});
test('a passing vehicle operator remains a person and does not disambiguate the subsequent pronoun',()=>{
 assert.deepEqual(departure('苏月白站在柜台。马车夫从门外经过。她走出药铺。'),[]);
});
