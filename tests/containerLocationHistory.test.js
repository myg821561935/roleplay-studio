import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectContainerLocationHistory,inspectMovementDialogue,renderContainerLocationHistory} from '../server/agent/containerLocationHistory.js';

const base = () => ({ worldState: { protagonist: { name: '闻雪照' }, itemLedger: [
 { id: 'pill', name: '养魂丹', quantity: 1, owner: '闻雪照', holder: '', container: '木匣', location: '柜台' }
] } });
const inspect = (narrative, memory=base(), user='') => inspectContainerLocationHistory(narrative,memory,user);

test('the real cabinet-to-counter repetition contradicts the accepted container location', () => {
 const output='苏月白转身去解腰侧那串钥匙。这回没急着开锁——锁早就挂在那儿，柜门也还留着那指宽的缝。她伸手进去，把木匣端了出来，托盘似的端到柜台正中。';
 const issues=inspect(output);
 assert.equal(issues.length,1);assert.equal(issues[0].kind,'container-source-conflict');
 assert.match(issues[0].evidence,/木匣在柜台/);assert.match(renderContainerLocationHistory(base()),/木匣在柜台/);
});
for (const text of [
 '苏月白从药柜把木匣端出来。',
 '苏月白从药柜取出了木匣。',
 '苏月白把木匣从药柜里拿出来。',
 '她打开抽屉。她伸手进去，把木匣取出来。'
]) test(`detects a new contradictory source: ${text}`,()=>assert.equal(inspect(text).length,1));
for (const text of [
 '苏月白从柜台把木匣端起来。',
 '苏月白把木匣放回药柜。随后她从药柜把木匣取出来。',
 '苏月白把木匣放回药柜，再从药柜取出木匣。',
 '苏月白把木匣放进抽屉。她从抽屉拿出木匣。',
 '如果苏月白从药柜把木匣取出来，她就会发现丹还在里面。',
 '苏月白没有从药柜把木匣取出来。',
 '苏月白并未从药柜取出木匣。',
 '苏月白说：「我从药柜把木匣端出来。」',
 '苏月白说她曾从药柜把木匣取出来。',
 '苏月白打开药柜，从中拿出另一只木匣。',
 '苏月白从药柜取出一个木勺，把木匣放在柜台。'
 ,'苏月白打开柜台的柜门。她伸手进去，把木匣端了出来。'
 ,'她打开药柜。她伸手进去，把木匣端着观察纹路。'
]) test(`does not invent a conflict: ${text}`,()=>assert.deepEqual(inspect(text),[]));
test('a completed player move updates the source before the assistant reply, but a request does not',()=>{
 assert.deepEqual(inspect('苏月白从药柜把木匣拿出来。',base(),'闻雪照把木匣放回药柜。'),[]);
 assert.equal(inspect('苏月白从药柜把木匣拿出来。',base(),'请苏月白把木匣放回药柜。').length,1);
 assert.equal(inspect('苏月白从药柜把木匣拿出来。',base(),'闻雪照请苏月白把木匣放回药柜。').length,1);
});
test('negation in one clause does not hide a later completed conflicting movement',()=>{
 const result=inspect('苏月白没从抽屉把木匣取出来，随后从药柜把木匣取出来。');
 assert.equal(result.length,1);assert.match(result[0].evidence,/药柜/);
});
test('two same-name boxes or an unlocated box are not guessed to be the same container',()=>{
 const m=base();m.worldState.itemLedger.push({id:'letter',name:'白信',quantity:1,owner:'闻雪照',holder:'',container:'木匣',location:'药柜'});
 assert.deepEqual(inspect('苏月白从药柜把木匣取出来。',m),[]);
 m.worldState.itemLedger.pop();m.worldState.itemLedger[0].location='未知';
 assert.deepEqual(inspect('苏月白从药柜把木匣取出来。',m),[]);
});
test('a newly placed source is relative to the new position, not the original snapshot',()=>{
 const m=base();m.worldState.itemLedger[0].location='抽屉';
 assert.equal(inspect('苏月白从药柜把木匣取出。',m).length,1);
 assert.deepEqual(inspect('苏月白从抽屉把木匣取出。',m),[]);
});
test('a drawer underneath a counter remains distinct from the counter surface',()=>{
 const m=base();m.worldState.itemLedger[0].location='柜台下的抽屉';
 assert.deepEqual(inspect('苏月白从抽屉把木匣取出来。',m),[]);
 assert.equal(inspect('苏月白从柜台把木匣取出来。',m)[0]?.kind,'container-source-conflict');
 m.worldState.itemLedger[0].location='柜台';
 assert.equal(inspect('苏月白从抽屉把木匣取出来。',m)[0]?.kind,'container-source-conflict');
});
test('a completed pickup without a known destination makes later location uncertain',()=>{
 assert.deepEqual(inspect('苏月白从柜台拿出木匣。她转身往后走。苏月白从药柜取出木匣。'),[]);
 assert.deepEqual(inspect('苏月白把木匣放回药柜，再从药柜取出木匣。苏月白从抽屉取出木匣。'),[]);
});
test('a unique loose item at a known surface also has a verifiable source',()=>{
 const m=base();m.worldState.itemLedger=[{id:'letter',name:'青信',quantity:1,owner:'闻雪照',holder:'',container:'',location:'柜台'}];
 assert.equal(inspect('苏月白从药柜里拿出青信。',m)[0]?.kind,'item-source-conflict');
 assert.deepEqual(inspect('苏月白把青信放回抽屉，再从抽屉取出青信。',m),[]);
 assert.deepEqual(inspect('苏月白没有从药柜取出青信。',m),[]);
 assert.match(renderContainerLocationHistory(m),/青信在柜台/);
 m.worldState.itemLedger.push({...m.worldState.itemLedger[0],id:'other',location:'药柜'});
 assert.deepEqual(inspect('苏月白从药柜里拿出青信。',m),[]);
});

test('a collective denial of movement must not contradict this turn’s completed container move',()=>{
 const story='苏月白把装着养魂丹的乌木匣从柜台内侧搬起来，放在柜台正中。她说：「东西在匣里，匣在台上，我在柜台后头。这三样一样没挪。」';
 assert.equal(inspectMovementDialogue(story,base())[0]?.kind,'movement-history-denial');
 assert.equal(inspectMovementDialogue('苏月白把木匣搬到柜台。她说：「我刚才没有搬过木匣。」',base())[0]?.kind,'movement-history-denial');
 assert.equal(inspectMovementDialogue('苏月白把木匣搬到柜台。她说：「我从未搬过木匣。」',base())[0]?.kind,'movement-history-denial');
});
test('movement dialogue leaves qualified, hypothetical, deceptive and ambiguous situations alone',()=>{
 for (const story of [
  '苏月白把木匣搬到柜台。她说：「搬到台上之后没再动过。」',
  '苏月白把木匣搬到柜台。她说：「东西在匣里，匣在台上，我在柜台后头。放好后都没有动。」',
  '苏月白没有把木匣搬到柜台。她说：「刚才没有搬过木匣。」',
  '如果苏月白把木匣搬到柜台，她会说：「刚才没有搬过木匣。」',
  '苏月白把木匣搬到柜台。她撒谎道：「我刚才没有搬过木匣。」',
  '苏月白把木匣搬到柜台。她说：「丹还在匣里，一样没变。」'
 ]) assert.deepEqual(inspectMovementDialogue(story,base()),[],story);
 const story='苏月白把木匣搬到柜台。她说：「我刚才没有搬过木匣。」';
 assert.deepEqual(inspectMovementDialogue(story,base(),'请她说谎骗过闻雪照。'),[]);
 const m=base();m.worldState.itemLedger.push({id:'letter',name:'白信',quantity:1,owner:'闻雪照',holder:'',container:'木匣',location:'药柜'});
 assert.deepEqual(inspectMovementDialogue(story,m),[]);
});
