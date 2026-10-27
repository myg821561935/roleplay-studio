import test from 'node:test';
import assert from 'node:assert/strict';
import {ensureSimulationMemory} from '../server/simulation/npcSimulation.js';
import {groundTurnLedgerEnvelope,initialItemLedger} from '../server/simulation/groundedLedger.js';
import {adjudicateActionEnvelope} from '../server/simulation/worldStateArbiter.js';
import {containersEquivalent,woodenContainerIn} from '../server/simulation/itemReferences.js';
const make=()=>ensureSimulationMemory({worldState:{protagonist:{name:'闻雪照',inventory:[]},location:'药铺',itemLedger:[{id:'pill',name:'养魂丹',unit:'枚',quantity:3,owner:'闻雪照',holder:'闻雪照',location:'随身',container:''}],commitments:[{id:'promise',title:'短存',terms:'免费保管一枚养魂丹至酉时，随时可取回',actor:'闻雪照',counterparty:'苏月白',status:'committed',history:[]}]},simulation:{actors:[{id:'su',name:'苏月白',location:'药铺',status:'在场'}]}});
const user='闻雪照把一枚养魂丹放在柜台。短存现在可以实际收存，请苏月白把这枚丹放进木匣，仍归我所有。';
function apply(content){const m=make(),ctx={userMessage:{id:'u',content:user},assistantMessage:{id:'a',content}},e=groundTurnLedgerEnvelope(m,null,ctx);return adjudicateActionEnvelope({memory:m,envelope:e,evidenceContext:ctx}).memory;}
const deposited=m=>initialItemLedger(m).find(x=>x.name==='养魂丹'&&x.holder!=='闻雪照');
test('plain wooden box remains the item container and a later release moves the whole box',()=>{
 const m=apply('苏月白把一枚养魂丹放进木匣，合上匣盖，将木匣留在柜台后。她的手离开匣盖。');
 const item=deposited(m);assert.ok(item);assert.equal(item.container,'木匣');assert.equal(item.holder,'');assert.equal(item.custodian,'苏月白');assert.equal(item.location,'柜台后');
});
test('a box pushed onto a medicine-table corner after an unrelated negation releases its contents there',()=>{
 const m=apply('苏月白拿起养魂丹，放进素木小匣里。她合上盖，没有系绳，只把匣子推到案角靠墙的一侧，和那只木时辰牌并排放着。');
 const item=deposited(m);assert.ok(item);assert.equal(item.container,'木小匣');assert.equal(item.holder,'');assert.equal(item.custodian,'苏月白');assert.equal(item.owner,'闻雪照');assert.equal(item.location,'案角靠墙的一侧');
});
test('a planned, negated or ambiguous box movement does not invent an on-table release',()=>{
 for(const tail of ['没有把匣子推到案角靠墙的一侧','打算把匣子推到案角靠墙的一侧','只看着匣子，并未把匣子推到案角靠墙的一侧']){
  const m=apply(`苏月白拿起养魂丹，放进素木小匣里。她合上盖，${tail}。`),item=deposited(m);assert.ok(item,tail);assert.notEqual(item.location,'案角靠墙的一侧',tail);
 }
});
test('a box on the table is still held if the same actor explicitly keeps holding it',()=>{
 const m=apply('苏月白拿起养魂丹，放进素木小匣里。她合上盖，没有系绳，只把匣子推到案角靠墙的一侧，仍用手扶着匣子，没有松手。');
 const item=deposited(m);assert.ok(item);assert.equal(item.holder,'苏月白');assert.equal(item.location,'案角靠墙的一侧');assert.equal(item.container,'木小匣');assert.equal(item.owner,'闻雪照');
});
test('a later explicit release supersedes holding the box at the table corner',()=>{
 const m=apply('苏月白拿起养魂丹，放进素木小匣里。她合上盖，没有系绳，只把匣子推到案角靠墙的一侧，仍用手扶着匣子，随后松手。');
 const item=deposited(m);assert.ok(item);assert.equal(item.holder,'');assert.equal(item.location,'案角靠墙的一侧');assert.equal(item.container,'木小匣');
});
test('a box left on the abbreviated counter keeps its already established physical location',()=>{
 const m=apply('苏月白把一枚养魂丹放进药铺柜台上的木匣。她合上匣盖，将木匣留在柜上，没有上锁。她收回手。');
 const item=deposited(m);assert.ok(item);assert.equal(item.holder,'');assert.equal(item.container,'木匣');assert.equal(item.location,'柜台');assert.equal(item.custodian,'苏月白');
});
test('a unique deposited box moved inward across the counter keeps its contents on the counter',()=>{
 const m=apply('苏月白把一枚养魂丹放进素木匣底的软棉上，随后合上盖。苏月白听着，眉头动了一下，只把匣子往柜台里侧挪了两寸，挪到不会被衣袖扫落的位置。');
 const item=deposited(m);assert.ok(item);assert.equal(item.holder,'');assert.equal(item.container,'木匣');assert.equal(item.location,'柜台里侧');assert.equal(item.custodian,'苏月白');
});
for(const later of ['没有把匣子往柜台里侧挪了两寸','打算把匣子往柜台里侧挪两寸','把匣子往柜台上方举了两寸','托着匣子悬空，把匣子往柜台里侧挪了两寸','托着匣子悬空，把匣子往柜台里侧挪了两寸，挪到柜台里侧'])test(`unexecuted or airborne motion does not place a box on the counter: ${later}`,()=>{
 const m=apply(`苏月白把一枚养魂丹放进木匣。苏月白${later}。`),item=deposited(m);
 assert.ok(item);assert.equal(item.container,'木匣');assert.notEqual(item.location,'柜台里侧');
});
for(const later of ['没有将木匣留在柜台后','打算将木匣留在柜台后','尚未将木匣留在柜台后'])test(`a denied or planned release does not move the box: ${later}`,()=>{
 const m=apply(`苏月白把一枚养魂丹放进木匣，合上匣盖，${later}。`),item=deposited(m);
 assert.ok(item);assert.equal(item.container,'木匣');assert.notEqual(item.location,'柜台后');
});
test('wooden boxes match by explicit material but do not equate incompatible materials',()=>{
 for(const label of ['杉木小匣','杉木盒','木盒','木匣','樟木木匣'])assert.equal(containersEquivalent('木匣',label),true,label);
 for(const label of ['匣','小匣','方匣','瓷匣','铁匣','竹匣','杉木桌','杉木盒旁'])assert.equal(containersEquivalent('木匣',label),false,label);
 assert.equal(containersEquivalent('杉木小匣','樟木木匣'),false);assert.equal(woodenContainerIn('放进那只杉木小匣的棉纸'), '杉木小匣');
});
test('the real first-draft clause commits deposit to a wooden box inside the drawer',()=>{
 const m=apply('苏月白把一枚养魂丹从柜台上取起，放进那只杉木小匣的棉纸层中间，随即合上匣盖，翻身把匣推进柜台下层木屉里艾草包与石灰包之间的那一格。');
 const i=deposited(m);assert.deepEqual([i.quantity,i.owner,i.holder,i.custodian,i.location,i.container],[1,'闻雪照','','苏月白','柜台下层木屉','杉木小匣']);assert.equal(m.worldState.commitments[0].status,'executed');assert.equal(initialItemLedger(m).find(x=>x.holder==='闻雪照').quantity,2);
});
for(const [label,expected] of [['木盒','executed'],['杉木盒','executed'],['瓷匣','committed'],['铁匣','committed'],['方匣','committed']])test(`deposit in ${label} does not fabricate the requested wooden container`,()=>{
 const m=apply(`苏月白把一枚养魂丹放进${label}。`);assert.equal(m.worldState.commitments[0].status,expected);
});
for(const phrase of ['没有把匣推进柜台下层木屉里','没把匣推进柜台下层木屉里','未把匣推进柜台下层木屉里','打算把匣推进柜台下层木屉里','拿起另一只铁匣，把匣推进柜台下层木屉里'])test(`the unproven later drawer move does not claim drawer placement: ${phrase}`,()=>{
 const m=apply(`苏月白把一枚养魂丹放进杉木小匣，${phrase}。`),i=deposited(m);assert.ok(i);assert.equal(i.container,'杉木小匣');assert.notEqual(i.location,'柜台下层木屉');
});
test('a wooden box suspended above the counter is not projected to the surface',()=>{
 const m=apply('苏月白把一枚养魂丹放进杉木小匣，托着匣子悬在柜台上方。'),i=deposited(m);assert.ok(i);assert.equal(i.container,'杉木小匣');assert.notEqual(i.location,'柜台');
});
test('a saved specifically named wood box can later move under its generic wooden-box name',()=>{
 const m=make();m.worldState.itemLedger=[{id:'pill',name:'养魂丹',quantity:1,owner:'闻雪照',holder:'',custodian:'苏月白',location:'柜台',container:'杉木小匣'}];
 const content='苏月白把木匣搬到柜台靠外一侧。',ctx={userMessage:{id:'u2',content:'请把木匣搬到柜台靠外一侧。'},assistantMessage:{id:'a2',content}},env=groundTurnLedgerEnvelope(m,null,ctx);
 const after=adjudicateActionEnvelope({memory:m,envelope:env,evidenceContext:ctx}).memory,found=initialItemLedger(after)[0];assert.equal(found.container,'杉木小匣');assert.equal(found.location,'柜台靠外一侧');
});
test('generic wooden-box reference does not select one of several differently named wooden boxes',()=>{
 const m=make();m.worldState.itemLedger=[{id:'pill',name:'养魂丹',quantity:1,owner:'闻雪照',holder:'',custodian:'苏月白',location:'柜台',container:'杉木小匣'},{id:'letter',name:'青信',quantity:1,owner:'闻雪照',holder:'',custodian:'苏月白',location:'柜台',container:'樟木小匣'}];
 const content='苏月白把木匣搬到柜台靠外一侧。',ctx={userMessage:{id:'u2',content:'请把木匣搬到柜台靠外一侧。'},assistantMessage:{id:'a2',content}},env=groundTurnLedgerEnvelope(m,null,ctx);
 const after=env?adjudicateActionEnvelope({memory:m,envelope:env,evidenceContext:ctx}).memory:m;assert.deepEqual(initialItemLedger(after),initialItemLedger(m));
});
test('an unnamed relative movement cannot choose between multiple known boxes',()=>{
 const m=make();m.worldState.itemLedger=[{id:'pill',name:'养魂丹',quantity:1,owner:'闻雪照',holder:'苏月白',location:'木匣',container:'木匣'},{id:'letter',name:'青信',quantity:1,owner:'闻雪照',holder:'苏月白',location:'铁匣',container:'铁匣'}];
 const content='苏月白把匣子往柜台里侧挪了两寸。',ctx={userMessage:{id:'u2',content:'继续。'},assistantMessage:{id:'a2',content}},env=groundTurnLedgerEnvelope(m,null,ctx),after=env?adjudicateActionEnvelope({memory:m,envelope:env,evidenceContext:ctx}).memory:m;
 assert.deepEqual(initialItemLedger(after),initialItemLedger(m));
});
test('an unqualified cabinet top does not invent a counter as its location',()=>{
 const m=make();m.worldState.itemLedger=[{id:'pill',name:'养魂丹',quantity:1,owner:'闻雪照',holder:'苏月白',location:'木匣',container:'木匣'}];
 const content='苏月白将木匣留在柜上。',ctx={userMessage:{id:'u2',content:'继续。'},assistantMessage:{id:'a2',content}},env=groundTurnLedgerEnvelope(m,null,ctx),after=env?adjudicateActionEnvelope({memory:m,envelope:env,evidenceContext:ctx}).memory:m;
 assert.notEqual(initialItemLedger(after)[0].location,'柜台');
});
for(const phrase of ['苏月白把杉木小匣搬到柜台靠外一侧。','苏月白把柜台上的木匣搬到柜台靠外一侧。'])test(`an explicitly distinguished box moves while the other stays: ${phrase}`,()=>{
 const m=make();m.worldState.itemLedger=[{id:'pill',name:'养魂丹',quantity:1,owner:'闻雪照',holder:'',custodian:'苏月白',location:'柜台',container:'杉木小匣'},{id:'letter',name:'青信',quantity:1,owner:'闻雪照',holder:'',custodian:'苏月白',location:'桌面',container:'木匣'}];
 const ctx={userMessage:{id:'u3',content:'请移动柜台上的木匣。'},assistantMessage:{id:'a3',content:phrase}},env=groundTurnLedgerEnvelope(m,null,ctx);
 const after=env?adjudicateActionEnvelope({memory:m,envelope:env,evidenceContext:ctx}).memory:m;
 assert.equal(initialItemLedger(after).find(x=>x.id==='pill').location,'柜台靠外一侧');assert.deepEqual(initialItemLedger(after).find(x=>x.id==='letter'),initialItemLedger(m).find(x=>x.id==='letter'));
});
test('a specific name does not disambiguate a generic box at the same location',()=>{
 const m=make();m.worldState.itemLedger=[{id:'pill',name:'养魂丹',quantity:1,owner:'闻雪照',holder:'',custodian:'苏月白',location:'柜台',container:'杉木小匣'},{id:'letter',name:'青信',quantity:1,owner:'闻雪照',holder:'',custodian:'苏月白',location:'柜台',container:'木匣'}];
 const content='苏月白把杉木小匣搬到柜台靠外一侧。',ctx={userMessage:{id:'u3',content:'继续。'},assistantMessage:{id:'a3',content}},env=groundTurnLedgerEnvelope(m,null,ctx),after=env?adjudicateActionEnvelope({memory:m,envelope:env,evidenceContext:ctx}).memory:m;assert.deepEqual(initialItemLedger(after),initialItemLedger(m));
});
test('unknown location cannot prove a generic box differs from the specifically named box',()=>{
 const m=make();m.worldState.itemLedger=[{id:'pill',name:'养魂丹',quantity:1,owner:'闻雪照',holder:'',custodian:'苏月白',location:'柜台',container:'杉木小匣'},{id:'letter',name:'青信',quantity:1,owner:'闻雪照',holder:'',custodian:'苏月白',location:'未知',container:'木匣'}];
 const content='苏月白把杉木小匣搬到柜台靠外一侧。',ctx={userMessage:{id:'u3',content:'继续。'},assistantMessage:{id:'a3',content}},env=groundTurnLedgerEnvelope(m,null,ctx),after=env?adjudicateActionEnvelope({memory:m,envelope:env,evidenceContext:ctx}).memory:m;assert.deepEqual(initialItemLedger(after),initialItemLedger(m));
});
test('a source surface narrows same-label containers without moving contents on the other surface',()=>{
 const m=make();m.worldState.itemLedger=[{id:'pill',name:'养魂丹',quantity:1,owner:'闻雪照',holder:'',custodian:'苏月白',location:'柜台',container:'木匣'},{id:'letter',name:'青信',quantity:1,owner:'闻雪照',holder:'',custodian:'苏月白',location:'桌面',container:'木匣'}];
 const content='苏月白把柜台上的木匣搬到柜台靠外一侧。',ctx={userMessage:{id:'u3',content:'继续。'},assistantMessage:{id:'a3',content}},env=groundTurnLedgerEnvelope(m,null,ctx),after=env?adjudicateActionEnvelope({memory:m,envelope:env,evidenceContext:ctx}).memory:m;assert.equal(initialItemLedger(after).find(x=>x.id==='pill').location,'柜台靠外一侧');assert.deepEqual(initialItemLedger(after).find(x=>x.id==='letter'),initialItemLedger(m).find(x=>x.id==='letter'));
});
