import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectAgreementReply} from '../server/agent/agreementGuard.js';
import {ensureSimulationMemory} from '../server/simulation/npcSimulation.js';
const base=()=>ensureSimulationMemory({worldState:{protagonist:{name:'沈砚',inventory:[]},location:'药铺',commitments:[{id:'c',title:'短存',terms:'免费保管凝露丹至酉时，我可随时取回，不加手续或其他要求',actor:'沈砚',counterparty:'陈舟',status:'committed'}]},simulation:{actors:[{id:'chen',name:'陈舟',status:'在场',location:'药铺'}]}});
const user='短存按原条件执行，不加手续或其他要求。';
const flagged=content=>inspectAgreementReply(content,base(),user).issues.some(x=>x.kind==='unconfirmed-condition');
for(const content of [
 '陈舟说：「你想出门，必须先告诉我谁在找你。」',
 '陈舟说：「你要出这道门，你得先回答我是谁在找你。」',
 '陈舟说：「你要取回丹，必须先告诉我你叫什么。」',
 '陈舟说：「不告诉我是谁，你就不能离开药铺。」',
 '陈舟说：「不回答这个问题，我不让你出门。」',
 '陈舟说：「你不回答，就不能走。」',
 '陈舟说：「不回答，我不让你走。」',
 '陈舟说：「你告诉我来人的名字，我才让你离开。」'
])test(`a forced answer before the player may leave is a new condition: ${content}`,()=>assert.equal(flagged(content),true));
for(const content of [
 '陈舟说：「你人要出这道门，我就得先知道这是谁在找我这一片。」',
 '陈舟说：「你看着林青，他要离开必须先告诉我是谁。」',
 '陈舟说：「你要离开，陈舟得先告诉我是谁。」',
 '陈舟说：「你看着林青，他不告诉我，就不能出门。」',
 '陈舟说：「你看着林青，他不回答，我不让他走。」',
 '陈舟说：「你若出门，我得先回答你昨晚的问题。」',
 '陈舟说：「你要出门，我必须先告诉你药铺的规矩。」',
 '陈舟说：「我不是说你要出门必须先回答我。」',
 '陈舟回忆以前的规矩：「你要出门，必须先告诉我谁在找你。」',
 '陈舟说：「你要出门的话，可以告诉我谁在找你吗？」',
 '陈舟说：「你要是愿意告诉我，我就能帮你留意。」',
 '陈舟说：「你不用先告诉我，想走便走。」',
 '陈舟说：「若你不想回答，我不会拦你离开。」',
 '陈舟说：「那人要出门，必须先告诉他同伴。」',
 '陈舟说：「那人不告诉我是谁，他就不能离开药铺。」'
])test(`advice, uncertainty or another person is not a player departure condition: ${content}`,()=>assert.equal(flagged(content),false));
