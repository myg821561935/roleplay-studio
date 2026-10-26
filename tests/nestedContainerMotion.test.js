import test from 'node:test';
import assert from 'node:assert/strict';
import {ensureSimulationMemory} from '../server/simulation/npcSimulation.js';
import {groundTurnLedgerEnvelope,applyGroundedLedgerAction,initialItemLedger} from '../server/simulation/groundedLedger.js';
import {adjudicateActionEnvelope} from '../server/simulation/worldStateArbiter.js';
import {resolveItemReferences} from '../server/simulation/itemReferences.js';
const base=()=>ensureSimulationMemory({worldState:{protagonist:{name:'闻雪照',inventory:[]},location:'药铺',itemLedger:[{id:'pill',name:'养魂丹',unit:'枚',quantity:1,owner:'闻雪照',holder:'',location:'柜台',container:'',custodian:''}]},simulation:{actors:[{id:'su',name:'苏月白',location:'药铺',status:'在场'}]}});
function apply(memory,content,user='请苏月白保管养魂丹。',id='a'){
 const context={userMessage:{id:`u-${id}`,content:user},assistantMessage:{id,content}};
 const envelope=groundTurnLedgerEnvelope(memory,null,context);
 return envelope?adjudicateActionEnvelope({memory,envelope,evidenceContext:context}).memory:memory;
}
const item=(m,id='pill')=>initialItemLedger(m).find(x=>x.id===id);
const storage='苏月白将这一枚养魂丹放进柜台上那只黄铜包角的樟木木匣里，让它落在樟木屑正中。';
const move='苏月白将柜台上那只黄铜包角、内盛一枚养魂丹的樟木木匣搬到柜台靠外的一侧，牌面朝下压着匣盖，一路未启。';
test('nested placement on a counter records surface, box, owner and responsible custodian',()=>{
 const after=apply(base(),storage);
 assert.deepEqual([item(after).holder,item(after).location,item(after).container,item(after).custodian,item(after).owner],['','柜台','木匣','苏月白','闻雪照']);
});
test('a box already inside a cabinet is not held by its custodian',()=>{
 const after=apply(base(),'苏月白把一枚养魂丹放进窄柜中格那只空木匣里，仍旧以素布垫底，丹落在匣心。');
 assert.deepEqual([item(after).holder,item(after).location,item(after).container,item(after).custodian,item(after).owner],['','窄柜中格','木匣','苏月白','闻雪照']);
 const moved=apply(after,'苏月白把装有一枚养魂丹的木匣从窄柜中格搬到柜台上。','请把整只木匣搬到柜台。','cabinet-out');
 assert.deepEqual([item(moved).holder,item(moved).location,item(moved).container,item(moved).custodian],['','柜台','木匣','苏月白']);
 const different=apply(after,'苏月白把装有一枚养魂丹的木匣从药柜里搬到柜台上。','继续。','different-cabinet');
 assert.deepEqual(item(different),item(after),'a different explicit cabinet cannot borrow this box');
});
test('a container explicitly moved from the counter inside to its surface keeps its contents',()=>{
 const m=apply(base(),'苏月白把一枚养魂丹放进柜台上那只木匣里。');Object.assign(m.worldState.itemLedger[0],{location:'柜台内侧'});
 const after=apply(m,'苏月白将装有一枚养魂丹的整只木匣从柜台内侧搬到柜台上。','请苏月白把整只木匣搬到柜台。','b');
 assert.deepEqual([item(after).holder,item(after).location,item(after).container,item(after).custodian],['','柜台','木匣','苏月白']);
});
test('the immediately closed box, not its contents, is the antecedent of a surface placement',()=>{
 const content='苏月白取出木匣，打开匣盖，将柜台上的一枚养魂丹放进木匣。她合上匣子，把它留在柜台内侧，自己仍在柜台后。';
 const after=apply(base(),content,'请苏月白把养魂丹放进木匣。');
 assert.deepEqual([item(after).holder,item(after).location,item(after).container,item(after).custodian],['','柜台内侧','木匣','苏月白']);
});
test('a different object intervening after the box prevents a pronoun from moving its contents',()=>{
 const m=apply(base(),storage);const before=item(m);
 const after=apply(m,'苏月白合上匣子，拿起玉牌，把它留在桌面上。','继续。','intervening');
 assert.deepEqual(item(after),before);
});
test('a pronoun after closing a same-name box does not merge ambiguous box instances',()=>{
 const m=apply(base(),storage);m.worldState.itemLedger.push({id:'letter',name:'青信',quantity:1,owner:'闻雪照',holder:'',location:'柜台',container:'木匣',custodian:'苏月白'});
 const before=initialItemLedger(m);const after=apply(m,'苏月白合上匣子，把它留在柜台内侧。','继续。','ambiguous-pronoun');
 assert.deepEqual(initialItemLedger(after),before);
});
test('a fully described box can be moved to a surface while contents remain inside',()=>{
 let m=apply(base(),storage);
 m=apply(m,move,'请苏月白把整只木匣搬到柜台，不要取出丹。','b');
 assert.deepEqual([item(m).holder,item(m).location,item(m).container,item(m).custodian,item(m).owner],['','柜台靠外的一侧','木匣','苏月白','闻雪照']);
});
test('an already saved long location is compatible with a later explicit whole-box move',()=>{
 const m=base();Object.assign(m.worldState.itemLedger[0],{holder:'苏月白',location:'柜台上那只黄铜包角的樟木木匣',container:'',custodian:'苏月白'});
 const after=apply(m,move);assert.equal(item(after).holder,'');assert.equal(item(after).container,'木匣');assert.match(item(after).location,/柜台/);
});
for(const action of ['搬到','搬至','挪到','推到','端到'])test(`explicit box movement ${action} preserves its contents`,()=>{
 const m=apply(base(),storage),after=apply(m,`苏月白将柜台上那只装着养魂丹的木匣${action}柜台靠外一侧。`,'继续。','b');
 assert.equal(item(after).holder,'');assert.equal(item(after).container,'木匣');assert.match(item(after).location,/柜台/);
});
for(const content of [
 '苏月白没有将柜台上那只装着养魂丹的木匣搬到柜台靠外一侧。',
 '苏月白不把柜台上那只装着养魂丹的木匣搬到柜台靠外一侧。',
 '苏月白准备将柜台上那只装着养魂丹的木匣搬到柜台靠外一侧。',
 '苏月白不是要把柜台上那只装着养魂丹的木匣搬到柜台靠外一侧。'
])test(`a denied or planned movement does not move the box: ${content}`,()=>{
 const before=apply(base(),storage),after=apply(before,content);assert.deepEqual(initialItemLedger(after),initialItemLedger(before));
 const action={type:'item.move',itemId:'pill',quantity:1,actor:'苏月白',holder:'',location:'柜台靠外一侧',container:'木匣',evidence:{source:'assistant',quote:content.slice(0,-1)}};
 assert.throws(()=>applyGroundedLedgerAction(before,action,{userMessage:{id:'u-forged',content:'继续。'},assistantMessage:{id:'a-forged',content}}));
});
test('a source location and item can distinguish two wooden boxes in different places',()=>{
 const m=apply(base(),storage);
 m.worldState.itemLedger.push({id:'letter',name:'青信',quantity:1,owner:'闻雪照',holder:'',location:'后堂',container:'木匣'});
 const after=apply(m,'苏月白将柜台上那只装着养魂丹的木匣搬到柜台靠外一侧。','继续。','b');
 assert.equal(item(after).location,'柜台靠外一侧');assert.deepEqual(item(after,'letter'),item(m,'letter'));
 const ambiguous=apply(m,'苏月白把木匣搬到柜台靠外一侧。','继续。','c');
 assert.deepEqual(initialItemLedger(ambiguous),initialItemLedger(m));
});
test('same-name boxes at the same location do not imply their contents are in one instance',()=>{
 const m=apply(base(),storage);
 m.worldState.itemLedger.push({id:'letter',name:'青信',quantity:1,owner:'闻雪照',holder:'',location:'柜台',container:'木匣',custodian:'苏月白'});
 const content='苏月白把装着养魂丹的木匣搬到柜台靠外一侧。',after=apply(m,content,'继续。','b');
 assert.deepEqual(initialItemLedger(after),initialItemLedger(m));
});
test('two lots of the same item in same-label boxes remain ambiguous without joint evidence',()=>{
 const m=apply(base(),storage);
 m.worldState.itemLedger.push({id:'pill-2',name:'养魂丹',quantity:1,owner:'闻雪照',holder:'',location:'柜台',container:'木匣',custodian:'苏月白'});
 const content='苏月白把装着一枚养魂丹的木匣搬到柜台靠外一侧。',after=apply(m,content,'继续。','b');
 assert.deepEqual(initialItemLedger(after),initialItemLedger(m));
});
test('an explicit joint listing in the moved box grounds both distinct contents',()=>{
 const m=apply(base(),storage);
 m.worldState.itemLedger.push({id:'letter',name:'青信',unit:'封',quantity:1,owner:'闻雪照',holder:'',location:'柜台',container:'木匣',custodian:'苏月白'});
 const content='苏月白把装着一枚养魂丹和一封青信的木匣搬到柜台靠外一侧。',after=apply(m,content,'继续。','b');
 assert.equal(item(after).location,'柜台靠外一侧');assert.equal(item(after,'letter').location,'柜台靠外一侧');
 assert.equal(item(after).container,'木匣');assert.equal(item(after,'letter').container,'木匣');
});
for(const place of ['柜台上方','柜台上空','柜台旁边'])test(`a box still held at ${place} is not placed on the counter`,()=>{
 const m=base();Object.assign(m.worldState.itemLedger[0],{holder:'苏月白',location:'木匣',container:'木匣',custodian:'苏月白'});
 const before=initialItemLedger(m),after=apply(m,`苏月白把装着养魂丹的木匣搬到${place}，仍托在空中。`);
 assert.deepEqual(initialItemLedger(after),before);
});
test('a later completed landing after lifting a box above the counter is recorded',()=>{
 const m=base();Object.assign(m.worldState.itemLedger[0],{holder:'苏月白',location:'木匣',container:'木匣',custodian:'苏月白'});
 const after=apply(m,'苏月白把装着养魂丹的木匣搬到柜台上方，随后放在柜台。');
 assert.equal(item(after).holder,'');assert.equal(item(after).container,'木匣');assert.equal(item(after).location,'柜台');
});
test('consecutive whole-box moves retain the last actual drawer destination',()=>{
 const m=apply(base(),storage),content='苏月白把木匣搬到柜台，又把木匣放回柜台下的抽屉。';
 const after=apply(m,content,'继续。','b');
 assert.match(item(after).location,/抽屉/);assert.doesNotMatch(item(after).location,/^柜台$/u);assert.equal(item(after).container,'木匣');assert.equal(item(after).owner,'闻雪照');
});
test('putting a whole box into a numbered counter compartment releases the hand but preserves custody',()=>{
 const m=base();Object.assign(m.worldState.itemLedger[0],{holder:'苏月白',location:'木匣',container:'木匣',custodian:'苏月白'});
 const content='苏月白把木匣端起来，弯腰放进柜台底下的第三格，抽屉推进去，只留一条指宽的缝。';
 const after=apply(m,content,'请继续保管。','numbered-slot');
 assert.deepEqual([item(after).holder,item(after).location,item(after).container,item(after).custodian,item(after).owner],['','柜台底下的第三格','木匣','苏月白','闻雪照']);
});
test('numbered compartments require actual placement and do not erase explicit continued holding',()=>{
 for(const place of ['柜台底下的第三格','药柜里第二格','木柜下的第2格']){
  const m=base();Object.assign(m.worldState.itemLedger[0],{holder:'苏月白',location:'木匣',container:'木匣',custodian:'苏月白'});
  const placed=apply(m,`苏月白把木匣放进${place}。`,'继续。','placed');
  assert.equal(item(placed).holder,'',place);assert.equal(item(placed).location,place);assert.equal(item(placed).custodian,'苏月白');
  const held=apply(m,`苏月白把木匣放进${place}，手仍托着匣底，没有松手。`,'继续。','held');
  assert.equal(item(held).holder,'苏月白',place);
  const released=apply(m,`苏月白把木匣放进${place}，手仍托着匣底，随后松开手。`,'继续。','released');
  assert.equal(item(released).holder,'',place);
  const denied=apply(m,`苏月白没有把木匣放进${place}。`,'继续。','denied');
  assert.deepEqual(initialItemLedger(denied),initialItemLedger(m),place);
 }
});
test('a position beside a numbered compartment is not an insertion into it',()=>{
 const m=base();Object.assign(m.worldState.itemLedger[0],{holder:'苏月白',location:'木匣',container:'木匣',custodian:'苏月白'});
 const after=apply(m,'苏月白托着木匣走到柜台第三格旁边，仍未松手。','继续。','slot-nearby');
 assert.equal(item(after).holder,'苏月白');assert.notEqual(item(after).location,'柜台第三格');
});
test('the just-filled box pushed into an empty drawer keeps its contents and custodian',()=>{
 const content='苏月白把一枚养魂丹放进那只旧黄杨木匣，垫在艾绒上，再合上匣盖，榫头对得很正，然后把这匣推进柜台左侧的空屉里。';
 const after=apply(base(),content,'请苏月白把养魂丹收进木匣。');
 assert.deepEqual([item(after).holder,item(after).location,item(after).container,item(after).custodian,item(after).owner],['','柜台左侧的空屉','木匣','苏月白','闻雪照']);
});
test('the same demonstrative also tracks moving the filled box to a surface',()=>{
 const content='苏月白把一枚养魂丹放进木匣，合上匣盖，然后把这匣放到柜台上。';
 const after=apply(base(),content,'请苏月白把养魂丹收进木匣。');
 assert.deepEqual([item(after).holder,item(after).location,item(after).container,item(after).custodian],['','柜台','木匣','苏月白']);
});
test('pushing the box into a drawer with 推入 releases the holder',()=>{
 const content='苏月白把一枚养魂丹放进木匣，合上匣盖，然后把这匣推入空屉里。';
 const after=apply(base(),content,'请苏月白把养魂丹收进木匣。');
 assert.deepEqual([item(after).holder,item(after).location,item(after).container,item(after).custodian],['','空屉','木匣','苏月白']);
});
test('planned or denied drawer pushes do not change the filled box position',()=>{
 for(const action of ['打算把这匣推进柜台左侧的空屉里','没有把这匣推进柜台左侧的空屉里']){
  const content=`苏月白把一枚养魂丹放进木匣，合上匣盖，然后${action}。`;
  const after=apply(base(),content,'请苏月白把养魂丹收进木匣。');
  assert.doesNotMatch(item(after).location,/空屉/u,action);
 }
});
test('this box does not choose among multiple equally plausible boxes',()=>{
 const m=apply(base(),storage);m.worldState.itemLedger.push({id:'letter',name:'青信',quantity:1,owner:'闻雪照',holder:'',location:'柜台',container:'铁匣',custodian:'苏月白'});
 const before=initialItemLedger(m),after=apply(m,'苏月白看着木匣和铁匣，然后把这匣推进柜台左侧的空屉里。','继续。','ambiguous-drawer');
 assert.deepEqual(initialItemLedger(after),before);
});
test('an intervening untracked box prevents binding this box to the saved one',()=>{
 const m=apply(base(),storage),before=initialItemLedger(m);
 const content='苏月白看着木匣，又拿出一只新匣子，然后把这匣推进柜台左侧的空屉里。';
 assert.deepEqual(initialItemLedger(apply(m,content,'继续。','other-box')),before);
});
test('a box inside an empty drawer is not the box on the counter',()=>{
 const m=base();Object.assign(m.worldState.itemLedger[0],{location:'柜台左侧的空屉',container:'木匣',holder:'',custodian:'苏月白'});
 const after=apply(m,'苏月白将柜台上那只装着养魂丹的木匣搬到地上。','继续。','drawer-source');
 assert.deepEqual(initialItemLedger(after),initialItemLedger(m));
});
test('a different source location cannot borrow the known box identity',()=>{
 const m=apply(base(),storage),content='苏月白将后堂那只装着养魂丹的木匣搬到柜台靠外一侧。';
 const refs=resolveItemReferences({items:initialItemLedger(m),quote:content,content,actors:['苏月白'],player:'闻雪照',actor:'苏月白',source:'assistant'});
 assert.equal(refs.ambiguous,true);assert.equal(refs.basis,'container-source-conflict');
 assert.deepEqual(initialItemLedger(apply(m,content)),initialItemLedger(m));
});
test('placing an item in a box inside a drawer is not flattened to the counter surface',()=>{
 const after=apply(base(),'苏月白将养魂丹放进柜台抽屉里那只木匣。');
 assert.equal(item(after).location,'抽屉');assert.equal(item(after).container,'木匣');assert.equal(item(after).holder,'');assert.equal(item(after).custodian,'苏月白');
});
test('a second wooden box in a drawer under the counter is distinguished from one on top',()=>{
 const m=apply(base(),storage);
 m.worldState.itemLedger.push({id:'letter',name:'青信',quantity:1,owner:'闻雪照',holder:'',location:'柜台下的抽屉',container:'木匣',custodian:'苏月白'});
 const content='苏月白将柜台下的抽屉里那只装着青信的木匣搬到地上。',after=apply(m,content,'继续。','b');
 assert.deepEqual(item(after),item(m));assert.deepEqual([item(after,'letter').holder,item(after,'letter').location,item(after,'letter').container],['','地上','木匣']);
});
test('a box on the floor under the counter does not become a box on top',()=>{
 const m=apply(base(),storage),after=apply(m,'苏月白将柜台上那只装着养魂丹的木匣放在柜台下面的地上。','继续。','b');
 assert.deepEqual([item(after).holder,item(after).location,item(after).container,item(after).custodian],['','地上','木匣','苏月白']);
});
for(const location of ['柜台下面','地上','柜台下的抽屉'])test(`an item recorded at ${location} cannot be bound to the box on top`,()=>{
 const m=base();Object.assign(m.worldState.itemLedger[0],{location,container:'木匣',holder:'',custodian:'苏月白'});
 const after=apply(m,'苏月白将柜台上那只装着养魂丹的木匣搬到柜台靠外一侧。','继续。','b');
 assert.deepEqual(initialItemLedger(after),initialItemLedger(m));
});
test('taking an item out of a box and moving the item is not a whole-box move',()=>{
 const m=apply(base(),storage),content='苏月白把养魂丹从木匣取出，推到柜台正中。';
 const result=apply(m,content,'继续。','b');
 assert.equal(item(result).holder,'');assert.equal(item(result).location,'柜台正中');assert.equal(item(result).container||'','');
});

test('a person remaining behind the counter does not overwrite a box moved onto it',()=>{
 const m=base();Object.assign(m.worldState.itemLedger[0],{location:'柜台内侧',container:'木匣',holder:'',custodian:'苏月白'});
 const content='苏月白听了闻雪照的请求，转身从柜台内侧托起木匣，匣盖始终合着。苏月白将装有一枚养魂丹的整只木匣从柜台内侧搬到柜台上，没有取出丹药。木匣落稳，她松开手，仍留在柜台后。丹药在匣中，尚未交还闻雪照，依旧由苏月白代为保管。';
 const after=apply(m,content,'请苏月白把装着丹的整只木匣搬到柜台上，不要取出里面的东西。','person-after-release');
 assert.deepEqual([item(after).location,item(after).container,item(after).holder,item(after).custodian,item(after).owner],['柜台','木匣','','苏月白','闻雪照']);
});
test('an explicitly relocated box remains movable after its custodian releases it',()=>{
 const m=base();Object.assign(m.worldState.itemLedger[0],{location:'柜台内侧',container:'木匣',holder:'',custodian:'苏月白'});
 const after=apply(m,'苏月白把装着养魂丹的木匣搬到柜台上。木匣落稳，她松开手，又把木匣留在柜台后。','继续。','explicit-box');
 assert.equal(item(after).location,'柜台后');assert.equal(item(after).container,'木匣');
});

test('a unique box stopped on the counter remains there after its custodian steps away',()=>{
 const m=base();Object.assign(m.worldState.itemLedger[0],{holder:'苏月白',location:'木匣',container:'木匣',custodian:'苏月白'});
 const after=apply(m,'苏月白把匣子停在柜台靠里那一侧，匣盖斜扣着，仍留一指宽的缝。她转回炉边。','继续。','box-stopped');
 assert.deepEqual([item(after).holder,item(after).location,item(after).container,item(after).custodian,item(after).owner],['','柜台靠里那一侧','木匣','苏月白','闻雪照']);
});
test('stopped boxes are not placed when planned, denied, airborne, held or ambiguous',()=>{
 for(const sentence of ['苏月白没有把匣子停在柜台靠里那一侧。','苏月白准备把匣子停在柜台靠里那一侧。','苏月白把匣子停在柜台上方，仍托在空中。','苏月白把匣子停在柜台靠里那一侧，手仍托着匣底。']){
  const m=base();Object.assign(m.worldState.itemLedger[0],{holder:'苏月白',location:'木匣',container:'木匣',custodian:'苏月白'});assert.deepEqual(item(apply(m,sentence)),item(m),sentence);
 }
 const m=base();Object.assign(m.worldState.itemLedger[0],{holder:'苏月白',location:'木匣',container:'木匣',custodian:'苏月白'});m.worldState.itemLedger.push({id:'letter',name:'青信',quantity:1,owner:'闻雪照',holder:'苏月白',location:'木匣',container:'木匣'});assert.deepEqual(initialItemLedger(apply(m,'苏月白把匣子停在柜台靠里那一侧。')),initialItemLedger(m));
});

test('the arbiter rejects forged denied or still-held stopped-box claims',()=>{
 for(const content of ['苏月白没有把匣子停在柜台靠里那一侧。','苏月白把匣子停在柜台靠里那一侧，手仍托着匣底。']){
  const m=base();Object.assign(m.worldState.itemLedger[0],{holder:'苏月白',location:'木匣',container:'木匣',custodian:'苏月白'});
  const action={type:'item.move',itemId:'pill',quantity:1,actor:'苏月白',holder:'',location:'柜台靠里那一侧',container:'木匣',evidence:{source:'assistant',quote:content.slice(0,-1)}};
  assert.throws(()=>applyGroundedLedgerAction(m,action,{userMessage:{id:'u-forged',content:'继续。'},assistantMessage:{id:'a-forged',content}}),content);
 }
});
