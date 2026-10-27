import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectInventedPlayerReply } from '../server/agent/responseAgency.js';
import { inspectAgreementReply, enforceAgreementReply } from '../server/agent/agreementGuard.js';

const memory={worldState:{protagonist:{name:'闻雪照',inventory:[]}},simulation:{actors:[{name:'苏月白'},{name:'林青'}]}};
const user='我询问短存，暂时不交出物品。';
test('a new NPC question cannot manufacture an answer from the player',()=>{
 for(const content of ['苏月白问：「你身上带了几枚？」听完答复，她收起药勺。','苏月白说：「你打算去哪里？」她听了你的回答，便打开门。','苏月白问：「你要不要留下？」等到你的回应后，她关上门。']){
  assert.equal(inspectInventedPlayerReply(content,memory,user)[0]?.kind,'invented-player-answer',content);
  assert.ok(inspectAgreementReply(content,memory,user).issues.some(x=>x.kind==='invented-player-answer'));
 }
});
test('waiting, prior answers, other speakers and explicit co-writing stay available',()=>{
 for(const content of ['苏月白问：「你身上带了几枚？」她等着你的答复。','苏月白问：「你要去哪？」她没有听到答复，便继续整理药材。','苏月白问：「你之前说过要去哪？」她想起昨天听完答复的情景。','闻雪照问：「你身上带了几枚？」苏月白听完答复，摇摇头。','苏月白对林青说：「你身上带了几枚？」林青答道：「三枚。」苏月白听完答复，点点头。','苏月白问：「你身上带了几枚？」林青回答说自己不知道。她听完答复，放下药勺。'])assert.equal(inspectInventedPlayerReply(content,memory,user).length,0,content);
 assert.equal(inspectInventedPlayerReply('苏月白问：「你去哪里？」听完答复，她点头。',memory,'请替我回答她的问题。').length,0);
});
test('the faulty draft is rewritten once and the corrected reply is rechecked',async()=>{
 let calls=0;const initial='苏月白问：「你身上带了几枚？」听完答复，她收起药勺。';
 const result=await enforceAgreementReply({result:{content:initial},memory,userMessage:user,messages:[{role:'user',content:user}],complete:async messages=>{calls++;assert.match(messages.at(-1).content,/invented-player-answer/);return {content:'苏月白问：「你身上带了几枚？」她停下手，等着你的答复。'};}});
 assert.equal(calls,1);assert.equal(result.agreementIntegrity.repaired,true);assert.match(result.content,/等着你的答复/);
});

test('adjacent quoted player answers to new NPC questions are not invented',()=>{
 for(const content of ['苏月白问：「你身上几枚？」\n\n「三枚。」','苏月白说：「你带了多少颗？」闻雪照回答：「三颗。」','苏月白问：「你要去哪？」闻雪照答：「西市。」'])assert.equal(inspectInventedPlayerReply(content,memory,user)[0]?.kind,'invented-player-answer',content);
 for(const content of ['苏月白问：「你身上几枚？」林青答：「三枚。」','苏月白问：「你身上几枚？」苏月白接着说道：「三枚，是我自己的数目。」','苏月白对林青说：「你身上几枚？」\n「三枚。」','闻雪照问：「你身上几枚？」苏月白答：「三枚。」','苏月白问：「你身上几枚？」她放下秤等着回应。'])assert.equal(inspectInventedPlayerReply(content,memory,user).length,0,content);
 assert.equal(inspectInventedPlayerReply('苏月白问：「你身上几枚？」\n「三枚。」',memory,'我回答：三枚。').length,0);
 assert.equal(inspectInventedPlayerReply('苏月白问：「你身上几枚？」\n「三枚。」',memory,'请替我回答她的问题。').length,0);
});

test('the narrator cannot add an unexpressed conditional player promise',()=>{
 const content='闻雪照说：「你若应，我此刻就把丹取出来；你若不应，我另寻别处。」';assert.equal(inspectInventedPlayerReply(content,memory,user)[0]?.kind,'invented-player-intent');
 for(const value of ['苏月白说：「你若应，我此刻就把丹取出来。」','闻雪照说：「我现在还没有交出丹。」','闻雪照说：「你若应，我不会立刻交出丹。」','闻雪照说：「我想商量短存，丹还在我这里。」'])assert.equal(inspectInventedPlayerReply(value,memory,user).length,0,value);
 assert.equal(inspectInventedPlayerReply(content,memory,'你若应，我此刻就把丹取出来。').length,0);
 assert.equal(inspectInventedPlayerReply(content,memory,'如果你同意，我马上取出丹药。').length,0);
 assert.equal(inspectInventedPlayerReply(content,memory,'请替我决定并表达我的行动。').length,0);
 assert.equal(inspectInventedPlayerReply(content,memory,'如果你同意，我马上拿出信。')[0]?.kind,'invented-player-intent');
 assert.equal(inspectInventedPlayerReply(content,memory,'如果你同意，我马上交出丹。')[0]?.kind,'invented-player-intent');
});
