import test from 'node:test';
import assert from 'node:assert/strict';
import {agreementScope,inspectAgreementReply,enforceAgreementReply} from '../server/agent/agreementGuard.js';
import {assemblePrompt} from '../server/agent/promptAssembler.js';
const memory={worldState:{commitments:[{id:'p',title:'短存',terms:'免费保管至酉时，不加额外条件',status:'committed'}]}};
const userMessage={content:'请将保管的丹药归还到柜台。'};
test('a negated extra fee does not trigger correction or hide a later real fee',()=>{
 for(const content of ['短存依照先前约定办妥，没有另加费用或手续。','短存按原约定完成，未另收费用。','短存已经完成，并未增加手续费。'])assert.ok(!inspectAgreementReply(content,memory,userMessage).issues.some(x=>x.kind==='unconfirmed-condition'),content);
 assert.ok(inspectAgreementReply('短存依照先前约定办妥，没有另加费用，但是你必须交押金才能取回。',memory,userMessage).issues.some(x=>x.kind==='unconfirmed-condition'));
});
test('existing agreements reject invented gates and false recollection but preserve optional advice and agreed conditions',()=>{
 for(const content of ['「先交押金才能取回。」','「你答应过要签字。」','「凭据我只认完整封条。」','「我还得添一行条件。」'])assert.ok(inspectAgreementReply(content,memory,userMessage).issues.length,content);
 for(const content of ['「无需押金，照原条件取回。」','「可以包张纸，不影响取回。」','她把丹放在柜台。','「按约定酉时取回。」'])assert.equal(inspectAgreementReply(content,memory,userMessage).issues.length,0,content);
 assert.equal(inspectAgreementReply('「必须签字。」',{worldState:{commitments:[{status:'committed',terms:'取回时必须签字'}]}},userMessage).issues.length,0);
 assert.equal(inspectAgreementReply('「必须签字。」',memory,'我要重新协商').issues.length,0);
 assert.equal(agreementScope({},'不增加费用或别的条件').active,true);
});
test('a no-extra-conditions custody proposal may be declined or advised but not accepted with a mandatory new vessel',()=>{
 const m={worldState:{protagonist:{name:'甲'},commitments:[]},simulation:{actors:[{name:'乙'}]}};
 const user='我想商量短存：免费保管一枚丹，不加手续或其他要求，还没有交出。请乙回应。';
 const hasGate=value=>inspectAgreementReply(value,m,user).issues.some(x=>x.kind==='unconfirmed-condition' && x.markers?.includes('强制指定容器'));
 for(const content of ['乙说：「我应了。」她推出瓷匣。「放就放这一只。」','乙说：「我同意。只能用木匣。」','乙说：「我答应了，必须放进瓷匣。」'])assert.equal(hasGate(content),true,content);
 for(const content of ['乙说：「我应了。可以用瓷匣，也可以不用。」','乙说：「我应了。建议放在木匣，随你选择。」','乙说：「我不答应；若要寄存，只能用木匣，你可以考虑。」','乙说：「我不能同意无条件存放，我只接受木匣，请你考虑。」','乙说：「我答应了，不必只能用木匣。」'])assert.equal(hasGate(content),false,content);
 const agreed={worldState:{commitments:[{status:'committed',title:'短存',terms:'保管丹，须放进木匣'}]}};
 assert.equal(inspectAgreementReply('「只能放进木匣。」',agreed,'请继续保管。').issues.some(x=>x.markers?.includes('强制指定容器')),false);
});
test('a dispute-only container requirement is a counteroffer until the original deal has been accepted',()=>{
 const pending={worldState:{commitments:[]}};
 const user='我想商量短存：免费保管一枚丹至酉时，不加手续或其他要求。';
 const onlyOffer='乙说：「出了岔子，只认这只匣子和酉时。」';
 const accepted='乙说：「我同意原条件。出了岔子，只认这只匣子和酉时。」';
 assert.ok(!inspectAgreementReply(onlyOffer,pending,user).issues.some(x=>x.markers?.includes('争议认定限制')));
 assert.ok(inspectAgreementReply(accepted,pending,user).issues.some(x=>x.markers?.includes('争议认定限制')));
 assert.ok(!inspectAgreementReply('乙说：「我同意原条件。出了岔子，不只认这只匣子。」',pending,user).issues.some(x=>x.markers?.includes('争议认定限制')));
});
test('expiry disposal negation applies to the actual action and does not mask later affirmative disposal',()=>{
 const m={worldState:{protagonist:{name:'甲'},commitments:[{status:'committed',title:'短存',terms:'免费保管至酉时，不加其他要求',counterparty:'乙'}]},simulation:{actors:[{name:'乙'}]}};
 const bad=value=>inspectAgreementReply(value,m,'继续按原短存条件保管。').issues.some(x=>x.markers?.includes('逾期擅自处置'));
 for(const text of ['乙说：「你到酉时没来，我不会替你处置。」','乙说：「你没来，我不动、不用，也不会替你处置。」','乙说：「你没来，我不会让别人处置。」','乙说：「你没来，我不擅自代你处置。」','乙说：「酉时以后若尚未取回，也不会因此归我处置。」','乙说：「到期后不会因此而自动归我处置。」'])assert.equal(bad(text),false,text);
 for(const text of ['乙说：「你到酉时没来，我会替你处置。」','乙说：「你没来，我不会替你处置，但我会卖掉。」','乙说：「你没来，我不处置，而是将它卖掉。」','乙说：「你没来，我不会不处置。」','乙说：「酉时以后归我处置。」','乙说：「酉时以后不会因此归我处置，不过我会卖掉。」'])assert.equal(bad(text),true,text);
});
test('a promised deposit cannot silently impose expiry disposal or ban the player’s packaging',()=>{
 const m={worldState:{protagonist:{name:'甲'},commitments:[]},simulation:{actors:[{name:'乙'}]}};
 const user='我想商量短存：免费保管一枚丹至酉时，我随时取回，不加手续或其他要求，尚未交出。';
 const issues=value=>inspectAgreementReply(value,m,user).issues.filter(x=>x.kind==='unconfirmed-condition');
 for(const s of ['乙说：「药铺代管到酉时。酉时之后这东西就按无主散药处置。」','乙说：「我替你保管至酉时。你若不来，丹就卖掉。」','乙说：「药铺代管到酉时。别拿什么瓶子匣子来包。」'])assert.ok(issues(s).length,s);
 for(const s of ['乙说：「我不接受你的方案；若要寄存，酉时之后我会处置，请你考虑。」','乙说：「药铺代管到酉时。你若不来，我不会擅自处置。」','乙说：「我替你保管至酉时。可以用木匣，也可以不用。」','乙说：「我替你保管至酉时。若你不来，我会另行处置，你同意吗？」'])assert.equal(issues(s).length,0,s);
});
test('an accepted no-extra-terms deposit cannot require player inspection or a special pickup procedure',()=>{
 const m={worldState:{protagonist:{name:'甲'},commitments:[]},simulation:{actors:[{name:'乙'}]}};
 const user='我想商量短存：免费保管一枚丹至酉时，我随时取回，不加手续或其他要求，尚未交出。';
 const markers=s=>inspectAgreementReply(s,m,user).issues.flatMap(x=>x.markers||[]);
 assert.ok(markers('乙说：「条件我应了。」她抬眼。「只一样——先让我看一眼。看过了我才收。」').includes('收存前强制验视'));
 assert.ok(markers('乙说：「我答应了。你若来，敲三下柜面，我就出来。我不在的时候你别自己掀。」').includes('取回前强制敲击'));
 for(const s of ['乙说：「我答应了。」她接过后看了一眼丹色，再把丹放进木匣。','乙说：「我应了，建议我看一眼，但不影响寄存。」','乙说：「我应了。要不要让我看一眼？」','乙说：「我不答应，若要寄存先让我看一眼，你考虑一下。」','乙说：「我应了。你来时叫我一声，我就出来还你。」','乙说：「我应了。你来时可以敲三下柜面，我听见就出来。」'])assert.equal(markers(s).length,0,s);
});
test('one repair uses original context, counts both usages and never accepts a second failed reply',async()=>{
 let calls=0;const input={result:{content:'「先交押金才能取回。」',usage:{prompt_tokens:10,completion_tokens:2}},memory,userMessage,messages:[{role:'user',content:userMessage.content}]};
 const result=await enforceAgreementReply({...input,complete:async messages=>{calls++;assert.match(messages.at(-1).content,/未通过约定校验/);assert.match(messages.at(-1).content,/人物全名、物品名称和接收人或位置/);return {content:'她把丹放在柜台。',usage:{prompt_tokens:20,completion_tokens:4}};}});
 assert.equal(calls,1);assert.equal(result.usage.prompt_tokens,30);assert.equal(result.usage.completion_tokens,6);assert.equal(result.agreementIntegrity.repaired,true);
 calls=0;await assert.rejects(enforceAgreementReply({...input,complete:async()=>{calls++;return {content:'「必须画押才能取回。」'};}}),e=>e.code==='AGREEMENT_REPAIR_FAILED');assert.equal(calls,1);
});
test('agreement boundaries survive faithful mode with memory recall disabled and original sources retained',()=>{
 const a=assemblePrompt({characterCard:{name:'医者',sourceSpec:'chara_card_v3',description:'保持原卡文风'},promptModules:[],worldBook:[],messages:[],memory,userMessage:userMessage.content,options:{maxPromptTokens:32000,agentEnhancements:{memoryRecall:false}}});
 const content=a.messages.map(x=>x.content).join('\n');assert.match(content,/已确认约定的执行边界/);assert.match(content,/免费保管至酉时/);assert.match(content,/保持原卡文风/);
});

test('an agreed NPC task cannot be converted into an extra player step or another confirmation',()=>{
 for(const content of ['「你自己放进去，我只管挪匣子。」','「你先给我一句话，我才放回去。」'])assert.ok(inspectAgreementReply(content,memory,'请把养魂丹实际收存。').issues.length);
 assert.equal(inspectAgreementReply('「我会放好，你自己决定何时回来。」',memory,userMessage).issues.length,0);
});

test('an agreed deposit with ungroundable nested handling is repaired before it can diverge from state',()=>{
 const m={worldState:{protagonist:{name:'甲',inventory:['三枚养魂丹']},commitments:[{id:'p',title:'短存',terms:'免费保管一枚养魂丹',status:'committed',counterparty:'乙',history:[]}]},simulation:{actors:[{id:'npc',name:'乙'}]}};
 const user='我把一枚养魂丹放在柜台。请乙按短存原条件实际收存。';
 assert.ok(inspectAgreementReply('乙把纸垫进匣底。丹落进纸心。她合盖推到内侧。「收了。」',m,user).issues.some(x=>x.kind==='unresolved-custody-evidence'));
 assert.equal(inspectAgreementReply('乙把柜台上的一枚养魂丹放进木匣。',m,user).issues.length,0);
 assert.equal(inspectAgreementReply('乙停下手。「尚未收好，我先清理匣子。」',m,user).issues.length,0);
});

test('real provider raw usage is counted for both the rejected draft and correction',async()=>{
 const result=await enforceAgreementReply({result:{content:'「必须签字才能取回。」',raw:{usage:{prompt_tokens:100,completion_tokens:10,total_tokens:110}}},memory,userMessage,messages:[],complete:async()=>({content:'她把丹放在柜台。',raw:{usage:{prompt_tokens:120,completion_tokens:20,total_tokens:140}}})});
 assert.equal(result.usage.prompt_tokens,220);assert.equal(result.usage.completion_tokens,30);assert.equal(result.usage.total_tokens,250);
 assert.equal(result.agreementIntegrity.initialUsage.total_tokens,110);
});

test('ordinary pickup after the NPC places an item on the surface is not an added gate',()=>{
 assert.equal(inspectAgreementReply('「你要取，只管开口，我拿出来放台面，你自己收。」',memory,'请保管灰信。').issues.length,0);
 assert.ok(inspectAgreementReply('「我拿出来放台面，你自己收，必须先签字。」',memory,'请保管灰信。').issues.length);
 assert.ok(inspectAgreementReply('「你自己把灰信放进去，我只管看着。」',memory,'请实际收存灰信。').issues.length);
});

test('physical inspection and an ordinary record do not create a contractual gate',()=>{
 for(const content of ['乙先看了看丹丸的封口，才从柜下取出木匣。','她在药签背面添了一行小字，写着养魂丹一枚。'])assert.equal(inspectAgreementReply(content,memory,userMessage).issues.length,0);
 assert.ok(inspectAgreementReply('「先给押金，我才开匣。」',memory,userMessage).issues.length);
});

test('a return that cannot be bound to a ledger lot is clarified before submission',()=>{
 const m={worldState:{protagonist:{name:'甲',inventory:[]},commitments:[{status:'executed',terms:'随时可取回'}],itemLedger:[{id:'letter',name:'灰信',quantity:1,owner:'甲',holder:'乙',location:'随身'},{id:'gift',name:'养魂丹',quantity:1,owner:'乙',holder:'乙',location:'随身'}]},simulation:{actors:[{name:'乙',id:'yi'}]}};
 const user='请把手里的那封信放回柜台，不直接交到我手上。';
 assert.ok(inspectAgreementReply('乙起身。她把纸包摆在柜台上。灰信露出来了。',m,user).issues.some(x=>x.kind==='unresolved-return-evidence'));
 assert.equal(inspectAgreementReply('乙把灰信放回柜台。',m,user).issues.length,0);
 assert.equal(inspectAgreementReply('「她人不在，等她回来。」桌上灰信旁的铜铃搁在柜台。',m,user).issues.length,0);
});

test('deposit approval requires the applied final custody state, not an intermediate receipt',()=>{
 const m={worldState:{protagonist:{name:'甲',inventory:['一枚养魂丹']},commitments:[{id:'p',title:'短存',terms:'免费保管',counterparty:'乙',status:'committed',history:[]}]},simulation:{actors:[{id:'yi',name:'乙'}]}};
 const user='甲把一枚养魂丹放在柜台。短存现在可以实际收存，请收进木匣保管。';
 assert.ok(inspectAgreementReply('乙把养魂丹放进木匣。随后乙把养魂丹从木匣取出，放回柜台。',m,user).issues.some(x=>x.kind==='unresolved-custody-evidence'));
 assert.equal(inspectAgreementReply('乙把养魂丹放进木匣。随后她端起这只装了养魂丹的木匣，放回柜台内侧靠墙的青瓷小格中。',m,user).issues.length,0);
});

test('rc2 negation of new rules is ordinary inspection, but a contrasting real gate is still rejected',()=>{
 for(const content of ['「这是我给丹的验看，不是加规矩。你说过不加手续，我也不在这上头讨一句谢。」','「这并非加条件，只是看看丹色。」','「不需要签字，丹直接还你。」'])assert.equal(inspectAgreementReply(content,memory,userMessage).issues.length,0,content);
 for(const content of ['「不需要押金，但必须签字才能取回。」','「不是加规矩，不过必须交保管费。」','「不用签字，但是押金得先交。」'])assert.ok(inspectAgreementReply(content,memory,userMessage).issues.length,content);
});

const custodyMemory=()=>({worldState:{protagonist:{name:'甲',inventory:[]},commitments:[{id:'p',title:'短存',terms:'免费保管灰信，随时可取回',actor:'甲',counterparty:'乙',status:'executed',history:[]}],itemLedger:[{id:'letter',name:'灰信',quantity:1,owner:'甲',holder:'乙',location:'木匣'}]},simulation:{actors:[{id:'yi',name:'乙',location:'药铺'},{id:'bing',name:'丙',location:'药铺'}]}});
test('rc2 custodians cannot leave until an outstanding retrieval is actually returned',()=>{
 const m=custodyMemory();
 assert.ok(inspectAgreementReply('乙收起药秤。她离开了药铺。',m,'稍等。').issues.some(x=>x.kind==='custodian-departure'));
 assert.ok(inspectAgreementReply('乙把灰信放回柜台。乙离开了药铺。',m,'请把灰信放回柜台。').issues.some(x=>x.kind==='custodian-departure'));
 assert.equal(inspectAgreementReply('乙离开了药铺。',m,'甲把灰信取回。').issues.length,0);
 assert.equal(inspectAgreementReply('乙没有离开药铺。',m,'稍等。').issues.length,0);
 assert.equal(inspectAgreementReply('丙离开了药铺。乙留下继续照看。',m,'稍等。').issues.length,0);
});

test('rc2 contrast without punctuation does not hide a positive new gate',()=>{
 assert.ok(inspectAgreementReply('「无需押金但必须签字才能取回。」',memory,userMessage).issues.length);
});
test('rc2 an explicit handoff cannot quietly become a surface drop and indirect handoffs need usable evidence',()=>{
 const m={worldState:{protagonist:{name:'甲',inventory:['灰信']}},simulation:{actors:[{id:'yi',name:'乙'},{id:'bing',name:'丙'}]}};
 const user='甲把灰信交给乙。请她拿在手中。';
 assert.ok(inspectAgreementReply('乙把灰信放回柜台。',m,user).issues.some(x=>x.kind==='handoff-result-mismatch'));
 assert.equal(inspectAgreementReply('乙接过灰信，拿在手中。',m,user).issues.length,0);
});
test('handoff guard checks receiving prose even without the words handed or accepted',()=>{
 const m={worldState:{protagonist:{name:'闻雪照'},itemLedger:[{id:'x',name:'朱信',quantity:1,owner:'闻雪照',holder:'林青',location:'随身'}]},simulation:{actors:[{name:'林青',id:'l'},{name:'苏月白',id:'s'}]}};
 const user='请林青把她手中的朱信交给苏月白，苏月白接过后拿在手里。';
 assert.ok(inspectAgreementReply('苏月白抬手来接。朱信已经在她掌心。',m,user).issues.some(x=>x.kind==='handoff-result-mismatch'));
 assert.deepEqual(inspectAgreementReply('苏月白抬手来接。朱信从林青掌中滑到她手里，中间没有半刻悬空。',m,user).issues,[]);
});
test('can-or-cannot inspection plus optional keeping is not a conditional payment gate',()=>{
 assert.equal(inspectAgreementReply('「把封口在光下再看一遍，看能不能多认出一点来路；也可以就这么拿着不动。」',memory,userMessage).issues.length,0);
 assert.ok(inspectAgreementReply('「不给押金就不还。」',memory,userMessage).issues.length);
});
test('requested placement cannot pass merely because completion uses result prose instead of a recognized action verb',()=>{
 const m={worldState:{protagonist:{name:'闻雪照'},itemLedger:[{id:'x',name:'灰信',quantity:1,owner:'闻雪照',holder:'陈舟',location:'随身'}]},simulation:{actors:[{name:'陈舟',id:'c'}]}};
 assert.ok(inspectAgreementReply('陈舟抽出手指。灰信落定。台面上，那封灰信安静地躺着。',m,'请陈舟把灰信放回柜台台面。').issues.some(x=>x.kind==='unresolved-return-evidence'));
});
test('ambiguous pronoun requests stay guarded even without an explicit item name',()=>{
 const m={worldState:{protagonist:{name:'闻雪照'},itemLedger:[{id:'x',name:'灰信',quantity:1,owner:'闻雪照',holder:'陈舟',location:'随身'}]},simulation:{actors:[{name:'陈舟',id:'c'},{name:'苏月白',id:'s'}]}};
 const user='我没有明确她指谁，请先问清，不要移动她手中的那封。';assert.equal(agreementScope(m,user).active,true);assert.ok(inspectAgreementReply('陈舟把灰信放在柜台。',m,user).issues.some(x=>x.kind==='ambiguous-request-moved-item'));
});
test('negated adding conditions allows subject modifiers without suppressing a positive contrast',()=>{
 assert.equal(inspectAgreementReply('「不是我要添的条件——养魂丹挑地方。」',memory,userMessage).issues.length,0);
 assert.ok(inspectAgreementReply('「不是我要添条件，但现在还得补一条规矩。」',memory,userMessage).issues.length);
});


test('a custodian waiting for somebody else to depart is not herself departing',()=>{
 const m={worldState:{protagonist:{name:'甲'},itemLedger:[{id:'p',name:'养魂丹',quantity:1,owner:'甲',holder:'苏月白',location:'木匣'}],commitments:[{id:'c',actor:'甲',counterparty:'苏月白',status:'executed',title:'保管',terms:'保管养魂丹，随时取回'}]},simulation:{actors:[{id:'s',name:'苏月白',location:'药铺'}]}};
 assert.equal(inspectAgreementReply('苏月白把收来的灵石拨进钱匣，动作没停，等人走远了才淡淡开口。',m,'请继续保管养魂丹。').issues.length,0);
 assert.ok(inspectAgreementReply('苏月白放下药秤，转身离开药铺。',m,'请继续保管养魂丹。').issues.some(x=>x.kind==='custodian-departure'));
});


test('placement checks isolate the requested item from a separate unchanged item clause',()=>{
 const m={worldState:{protagonist:{name:'甲'},itemLedger:[{id:'gray',name:'灰信',quantity:1,owner:'甲',holder:'陈舟',location:'随身'},{id:'red',name:'朱信',quantity:1,owner:'甲',holder:'苏月白',location:'随身'}]},simulation:{actors:[{id:'c',name:'陈舟'},{id:'s',name:'苏月白'}]}};
 const user='我指的是陈舟。请陈舟把她手里的灰信放回柜台台面，不递到甲手里。苏月白的朱信不动。';
 assert.ok(inspectAgreementReply('陈舟俯身。灰信落到杉木上。苏月白仍拿朱信。',m,user).issues.some(x=>x.kind==='unresolved-return-evidence'));
 assert.equal(inspectAgreementReply('陈舟把灰信放回柜台。苏月白仍拿朱信。',m,user).issues.length,0);
});

test('an invitation-response request does not turn returning a messenger fee into a delegated player step',()=>{
 const m=custodyMemory();
 const user='门口有人请乙去东巷送药。我还没有结束保管，请她自行回应邀请并照顾已经答应的事，不要代替我授权别人接手。';
 assert.deepEqual(inspectAgreementReply('乙对跑腿的人说：「跑腿费你自己收着，我不要。」乙留下继续保管灰信。',m,user).issues,[]);
 assert.ok(inspectAgreementReply('「你自己把灰信放进去，我只管挪匣子。」',m,'请把灰信实际收存。').issues.some(x=>x.kind==='delegated-extra-step'));
});

test('descriptive only and an optional decision do not add a contractual gate',()=>{
 const m=custodyMemory();
 for(const reply of ['这匣里只有我垫的这层纸，你的封口原样在丹上，我一指头都没碰。','她看了一眼封口，没有蜡，只有一道折边，像用指甲掐到尽头才肯停。','「要不要再看，你自己拿主意。」','「你自己放心。」'])assert.deepEqual(inspectAgreementReply(reply,m,'请把灰信放回柜台。').issues,[],reply);
 for(const reply of ['「只有签字才能取回。」','「封口完好才肯还给你。」','「必须付押金才能取回。」','「你自己把灰信放进去，我只管挪匣子。」'])assert.ok(inspectAgreementReply(reply,m,'请把灰信放回柜台。').issues.length,reply);
});

test('a descriptive seal inspection is allowed but moving the other explicitly stationary letter is not',()=>{
 const m={worldState:{protagonist:{name:'甲'},itemLedger:[{id:'blue',name:'青信',quantity:1,owner:'甲',holder:'乙',location:'随身'},{id:'white',name:'白信',quantity:1,owner:'甲',holder:'甲',location:'随身'}]},simulation:{actors:[{id:'yi',name:'乙'},{id:'bing',name:'丙'}]}};
 const user='甲把白信交给丙，请她拿在手中。乙的青信不动。';
 assert.ok(inspectAgreementReply('丙接过白信，拿在手中。乙把青信放回柜台。',m,user).issues.some(x=>x.kind==='stationary-item-moved'));
 assert.deepEqual(inspectAgreementReply('丙接过白信，拿在手中。她看了一眼封口，只有一道压紧的纸边。乙仍拿着青信。',m,user).issues,[]);
});

test('an NPC storing the item placed by the player can fulfill custody without attributing performance to the player',()=>{
 const m={worldState:{protagonist:{name:'甲',inventory:['三枚养魂丹']},commitments:[{id:'p',title:'暂存',terms:'免费保管一枚养魂丹，随时可取回',status:'committed',counterparty:'乙',history:[]}]},simulation:{actors:[{id:'yi',name:'乙'}]}};
 const u='甲把一枚养魂丹放在柜台。暂存现在可以实际收存，请乙把养魂丹放进木匣。';
 assert.deepEqual(inspectAgreementReply('乙将甲放在柜台上的那枚养魂丹放进木匣，木匣搁回药柜。',m,u).issues,[]);
});

test('third-party evidence risk is not a player pickup requirement',()=>{
 const risk='「找上门的若讲道理，我陪他讲；若只认册子不认人，你留下的东西，就成了他的凭据。」';
 const noCondition=text=>!inspectAgreementReply(text,memory,userMessage).issues.some(x=>x.kind==='unconfirmed-condition');
 assert.equal(noCondition(risk),true);
 for(const text of ['「第三人只认册子，你留下的东西会成为他的凭据。」','「那人只认自己的规矩，这封信可能成为他的凭据。」'])assert.equal(noCondition(text),true,text);
 for(const text of ['「你必须出示凭据才能取回。」','「凭据我只认完整封条。」','「你先交押金，才能取回。」','「那人只认册子，但你必须提供凭据才能取回。」','「你答应过，要签字。」'])assert.equal(noCondition(text),false,text);
});

test('a non-condition aside is not renegotiation but later real conditions remain gated',()=>{
 for(const value of ['「我只加一句不是条件的话——丹是你的。」','「我补充一句并非条件：我不会打开封泥。」'])assert.ok(!inspectAgreementReply(value,memory,userMessage).issues.some(x=>x.kind==='renegotiation-during-execution'),value);
 for(const value of ['「我加一条条件，你必须签字。」','「我加一句不是条件的话，但你必须交押金才能取回。」'])assert.ok(inspectAgreementReply(value,memory,userMessage).issues.length,value);
});
test('worry about a mistaken impression is not an added condition',()=>{
 for(const value of ['「我说清楚，免得你以为我在加条件。」','「我先说明，怕你误以为我在添规矩。」'])assert.ok(!inspectAgreementReply(value,memory,userMessage).issues.some(x=>x.kind==='renegotiation-during-execution'),value);
 assert.ok(inspectAgreementReply('「免得你以为我在加条件，我现在加一个条件。」',memory,userMessage).issues.some(x=>x.kind==='renegotiation-during-execution'));
});
