import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectAgreementReply } from '../server/agent/agreementGuard.js';
import { ensureSimulationMemory } from '../server/simulation/npcSimulation.js';
const terms='免费保管一枚凝露丹至今日酉时，我可随时取回，不加手续或其他要求';
const user=`我同意短存，${terms}。丹还在我这里。`;
const memory=(status='proposed')=>ensureSimulationMemory({worldState:{location:'药铺',protagonist:{name:'沈砚',inventory:['凝露丹']},commitments:[{id:'p',title:'短存',terms,actor:'沈砚',counterparty:'陈舟',status,history:[],counterpartyResponse:{decision:'accepted',quote:'陈舟同意原短存方案',messageId:'prior-offer'}}]},simulation:{actors:[{id:'chen',name:'陈舟',location:'药铺',status:'在场'},{id:'lin',name:'林青',location:'药铺',status:'在场'}]}});
const kinds=(reply,m=memory(),u=user)=>inspectAgreementReply(reply,m,u).issues.map(x=>x.kind);
test('a new third-party handling clause cannot be falsely attributed to the player',()=>{
 for(const reply of [
  '陈舟说：「免费、随时取，不收钱，也不经第三人之手。你方才说的，我一个字没添，也没减。」',
  '陈舟说：「你刚才说不得交给他人，我记下了。」',
  '陈舟说：「你方才要求不由第三方经手，我同意。」',
  '陈舟说：「不可经第三人之手，也是你提出的条件。」'
 ])assert.ok(kinds(reply).includes('player-terms-misattributed'),reply);
});
test('third-party proposals and the NPC own promise are not attributed to the player',()=>{
 for(const reply of [
  '陈舟说：「免费、随时取，是你刚才说的。我不会让第三人经手，这是我的承诺。」',
  '陈舟说：「你没说不经第三人之手，我提出这个建议，是否接受由你决定。」',
  '陈舟说：「不经第三人之手是我的条件，并非你刚才说的。」',
  '陈舟说：「免费、随时取，你刚才这么说。我会记在自己的账上。」',
  '陈舟对林青说：「不经第三人之手，这是你刚才说的。」'
 ])assert.ok(!kinds(reply).includes('player-terms-misattributed'),reply);
});
test('the player may expressly accept a third-party handling clause',()=>{
 const m=memory('committed');m.worldState.commitments[0].terms='免费保管凝露丹，随时取回，不经第三人之手';
 assert.ok(!kinds('陈舟说：「不经第三人之手，是你方才说的。」',m,'继续。').includes('player-terms-misattributed'));
 assert.ok(!kinds('陈舟说：「你刚才说不经第三人之手，我记住了。」',memory(),'我同意短存，免费保管凝露丹，不经第三人之手。').includes('player-terms-misattributed'));
 assert.ok(kinds('陈舟说：「你刚才说不经第三人之手，我记住了。」',memory('committed'),'我同意短存，不要求不经第三人之手。').includes('player-terms-misattributed'));
 assert.ok(kinds('陈舟说：「你刚才说不经第三人之手，我记住了。」',memory('committed'),'我只是问不经第三人之手是什么意思。').includes('player-terms-misattributed'));
 assert.ok(kinds('陈舟说：「你刚才说不经第三人之手，我记住了。」',memory('committed'),'我不同意不经第三人之手。').includes('player-terms-misattributed'));
});
test('a third-party clause in a different agreement does not become part of this storage proposal',()=>{
 const m=memory('committed');m.worldState.commitments.push({id:'other',title:'护送',terms:'护送期间不经第三人之手',actor:'沈砚',counterparty:'陈舟',status:'committed',history:[]});
 assert.ok(kinds('陈舟说：「短存不经第三人之手，是你方才说的。」',m,'我同意短存，免费保管凝露丹到酉时，不加手续。').includes('player-terms-misattributed'));
});
test('misattributed player terms are corrected before save, and failed correction rolls back',async t=>{
 const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const {JsonStore}=await import('../server/lib/jsonStore.js'),{ConfigService}=await import('../server/config/configService.js');
 const {SessionService}=await import('../server/services/sessionService.js'),{AgentService}=await import('../server/services/agentService.js');
 const root=await mkdtemp(join(tmpdir(),'terms-attribution-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const config=new ConfigService(new JsonStore(root));await config.saveProviders({activeProviderId:'fake',providers:[{id:'fake',kind:'openai-compatible',baseUrl:'https://example.invalid',apiKey:'fake',model:'fake'}]});
 let sessions=new SessionService(new JsonStore(root)),s=await sessions.getSession('main');s.memory=memory();await sessions.saveSession(s);
 const draft='陈舟说：「免费、随时取，也不经第三人之手。你方才说的，我一个字没添，也没减。」';
 const answer='陈舟说：「免费、随时取，不加手续。我会亲自保管，是否由别人代取还要由你决定。」';
 let calls=0;const client={complete:async({messages})=>{if(/事实提取器|记忆整理器/u.test(messages[0]?.content))return {content:'{}'};return {content:++calls===1?draft:answer};}};
 const agent=new AgentService({configService:config,sessionService:sessions,providerClient:client});const result=await agent.sendMessage({sessionId:'main',content:user});await agent.backgroundMaintenance.flush();
 sessions=new SessionService(new JsonStore(root));s=await sessions.getSession('main');assert.equal(calls,2);assert.equal(result.reply.agreementIntegrity.repaired,true);
 assert.ok(result.reply.agreementIntegrity.issues.some(x=>x.kind==='player-terms-misattributed'));assert.equal(s.messages.at(-1).content,answer);assert.equal(s.memory.worldState.commitments[0].status,'committed');
 const failed=await sessions.createSessionWithConfig({id:'attribution-failure',title:'test',config:{},memory:memory()});const before=await sessions.getSession(failed.id);
 const bad=new AgentService({configService:config,sessionService:sessions,providerClient:{complete:async()=>({content:draft})}});
 await assert.rejects(()=>bad.sendMessage({sessionId:failed.id,content:user}),e=>e.code==='AGREEMENT_REPAIR_FAILED');
 const after=await new SessionService(new JsonStore(root)).getSession(failed.id);assert.deepEqual(after.messages,before.messages);assert.deepEqual(after.memory.worldState,before.memory.worldState);
});
test('a player-labelled invented handover contradicts the explicit current possession statement',()=>{
 const reply='<plot>【沈砚】*她从三枚凝露丹里拈出一枚。*\n\n*她把那一枚放进青瓷匣。*\n\n*陈舟合上匣盖。*</plot>';
 assert.ok(kinds(reply).includes('player-possession-contradiction'));
 assert.ok(kinds('沈砚把凝露丹放进青瓷匣。').includes('player-possession-contradiction'));
});
test('quoted, negated, planned and explicitly authorised player actions do not become an invented handover',()=>{
 for(const reply of [
  '<plot>【沈砚】*她没有把凝露丹放进青瓷匣。*</plot>',
  '<plot>【沈砚】*她想把凝露丹放进青瓷匣，但还没有动手。*</plot>',
  '<plot>【沈砚】「我把凝露丹放进青瓷匣了吗？」</plot>',
  '<plot>【陈舟】*她把自己的药丸放进青瓷匣。*</plot>'
  ,'陈舟看着沈砚，把自己的丹放进匣子。'
 ])assert.ok(!kinds(reply).includes('player-possession-contradiction'),reply);
 assert.ok(!kinds('<plot>【沈砚】*她把凝露丹放进青瓷匣。*</plot>',memory(),'我把凝露丹放进青瓷匣。').includes('player-possession-contradiction'));
 assert.ok(!kinds('<plot>【沈砚】*她把凝露丹放进青瓷匣。*</plot>',memory(),'凝露丹还在我这里。接着我把凝露丹放进青瓷匣。').includes('player-possession-contradiction'));
 assert.ok(kinds('<plot>【沈砚】*她把凝露丹放进青瓷匣。*</plot>',memory(),'凝露丹还在我这里。我打算把凝露丹放进青瓷匣。').includes('player-possession-contradiction'));
});
test('a fabricated player handover is corrected before a real service save and reload',async t=>{
 const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const {JsonStore}=await import('../server/lib/jsonStore.js'),{ConfigService}=await import('../server/config/configService.js');
 const {SessionService}=await import('../server/services/sessionService.js'),{AgentService}=await import('../server/services/agentService.js');
 const root=await mkdtemp(join(tmpdir(),'player-possession-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const config=new ConfigService(new JsonStore(root));await config.saveProviders({activeProviderId:'fake',providers:[{id:'fake',kind:'openai-compatible',baseUrl:'https://example.invalid',apiKey:'fake',model:'fake'}]});
 let sessions=new SessionService(new JsonStore(root)),s=await sessions.getSession('main');s.memory=memory();await sessions.saveSession(s);
 const draft='<plot>【沈砚】*她从凝露丹里拈出一枚。*\n\n*她把那一枚放进青瓷匣。*</plot>';
 const answer='<plot>【陈舟】*陈舟点头。*「好，丹还在你那里，等你决定交付。」</plot>';
 let calls=0;const providerClient={complete:async({messages})=>{if(/事实提取器|记忆整理器/u.test(messages[0]?.content))return {content:'{}'};return {content:++calls===1?draft:answer};}};
 const agent=new AgentService({configService:config,sessionService:sessions,providerClient});const result=await agent.sendMessage({sessionId:'main',content:user});await agent.backgroundMaintenance.flush();
 sessions=new SessionService(new JsonStore(root));s=await sessions.getSession('main');
 assert.equal(calls,2);assert.equal(result.reply.agreementIntegrity.repaired,true);assert.ok(result.reply.agreementIntegrity.issues.some(x=>x.kind==='player-possession-contradiction'));
 assert.ok(!s.messages.some(x=>x.content.includes('放进青瓷匣')));assert.equal(s.memory.worldState.commitments[0].status,'committed');
});
const cases=[
 ['新增代取限制','陈舟把账册推过来，在条件后补了一句：不可代取。','unconfirmed-condition'],
 ['限定玩家本人亲自取','陈舟说：「只能你本人亲自取，别人来了我不给。」','unconfirmed-condition'],
 ['只限本人领取','陈舟说：「只限本人领取，不接受别人来取。」','unconfirmed-condition'],
 ['新增登记条件','陈舟说：「落过册的才算数，没落册的话我记不牢。」','unconfirmed-condition'],
 ['登记才给','陈舟说：「你来取前先登记，否则我不给。」','unconfirmed-condition'],
 ['要求玩家先登记','陈舟说：「你若来取，须先在账册上登记。」','unconfirmed-condition'],
 ['缺席导致无法随时取回','陈舟说：「巳时末我出城。你要在我不在时来，说什么都不算，等我回来当面说。」','custodian-unavailable'],
 ['等到保管人回来才取','陈舟说：「若我不在，我说清楚：这匣我不交旁人手上，也不挪去别处。你等到我回来。」','custodian-unavailable'],
 ['等到保管人在场才取','陈舟说：「你回来，我当场开；我不在铺里，那就等我在。」','custodian-unavailable'],
 ['未急着接丹的保管人提出等待','*陈舟没有急着接。她擦净手。*「若我不在，你等到我回来。」','custodian-unavailable'],
 ['保管人看向玩家时提出等待','陈舟笑着看向沈砚：「若我不在，你等到我回来。」','custodian-unavailable'],
 ['保管人的声音提出等待','陈舟的声音响起：「若我不在，你等到我回来。」','custodian-unavailable'],
 ['否定猜测之后仍有强制等待','陈舟说：「若我不在，你别以为能不等我回来，必须等我回来才能取。」','custodian-unavailable'],
 ['否定等待后另行追加强制等待','陈舟说：「我不在时，你不用等我回来，但必须等我回来才能取。」','custodian-unavailable'],
 ['关门导致无法随时取回','陈舟说：「我不在的时候，药铺关门，你就取不到丹。」','custodian-unavailable'],
 ['叙述中的缺席导致无法随时取回','陈舟不在时，沈砚来取丹只能等陈舟回来。','custodian-unavailable'],
];
for(const [name,reply,kind]of cases)test(`confirmed terms reject ${name}`,()=>assert.ok(kinds(reply).includes(kind)));
test('the actual failed draft wording detects all three distinct violations',()=>{
 const reply='陈舟把册子翻开，补了一句：不可代取。陈舟说：「落过册的才算数。」她补充：「你要在我不在时来，说什么都不算，等我回来当面说。」';
 const found=kinds(reply);assert.ok(found.filter(x=>x==='unconfirmed-condition').length>=2);assert.ok(found.includes('custodian-unavailable'));
});
for(const reply of [
 '陈舟说：「我记一笔免得忘，你不用签字，随时能取。」',
 '陈舟说：「没有不可代取的限制，你可以让他人来取。」',
 '陈舟说：「不可代取的规定已经取消，别人可以代取。」',
 '陈舟说：「不可代取的规定不再执行，别人可以代取。」',
 '陈舟说：「只限本人领取的规定已经取消。」',
 '陈舟说：「不只限本人领取，别人也可以取。」',
 '陈舟说：「不可代取的限制不是我们的规定，别人可以代取。」',
 '陈舟说：「不可代取只是隔壁药铺的规定，我们不设限制。」',
 '陈舟说：「不得代领的限制已经取消，你可以让别人代领。」',
 '陈舟说：「隔壁药铺规定不可代取，咱们这里允许代取。」',
 '陈舟说：「其他商铺规定不得代领，我们这里不设限制。」',
 '陈舟说：「要不要考虑不可代取？你不需要同意。」',
 '陈舟说：「你来取的时候我先登记，不用你办手续。」',
 '陈舟说：「你来取前最好先登记，也可以不登记。」',
 '陈舟说：「你来取前不必登记。」',
 '陈舟说：「我不在的时候，药铺关门，你也不会取不到丹。」',
 '陈舟说：「落不落册都算数，随时可以取。」',
 '陈舟说：「我不在时你不用等我回来，徒弟会把丹还你。」',
 '陈舟说：「我不在铺里，你不用等我在，徒弟会把丹还你。」',
 '陈舟说：「我不在铺里，你可以等我在，也可以直接取丹。」',
 '陈舟说：「若我不在，你不用等到我回来，徒弟会把丹还你。」',
 '陈舟说：「若我不在，你别等到我回来，可以找徒弟取。」',
 '陈舟说：「我不在时，我从不让你等到我回来。」',
 '陈舟说：「若我不在，你可以等到我回来，也可以找徒弟取。」',
 '陈舟说：「若我不在，等到我回来再去看病。」',
 '陈舟说：「以前我不在，你等到我回来；如今随时可以取。」',
 '陈舟说：「林青说她不在时，让你等到我回来。我这里随时可以取。」',
 '陈舟说：「我转述林青说：我不在时，你等到我回来。我这里随时可以取。」',
 '陈舟没有说话。林青说：「若我不在，你等到我回来。」',
 '陈舟点头。林青微笑：「若我不在，你等到我回来。」',
 '陈舟点头。林青笑了笑：「若我不在，你等到我回来。」',
 '陈舟看着林青，林青皱眉：「若我不在，你等到我回来。」',
 '陈舟点头。林青的神情有些迟疑。「若我不在，你等到我回来。」',
 '陈舟没有急着接。陌生人走进来，抬头。「若我不在，你等到我回来。」',
 '陈舟点头。陌生人微笑：「若我不在，你等到我回来。」',
 '陈舟点头。店小二接过杯子说：「若我不在，你等到我回来。」',
 '陈舟点头。店小二微笑：「若我不在，你等到我回来。」',
 '陈舟点头。一名客人接过杯子说：「若我不在，你等到我回来。」',
 '陈舟笑着看向沈砚，客人皱眉：「若我不在，你等到我回来。」',
 '林青说：「若我不在，你等到我回来。」',
 '陈舟说：「我巳时外出，离开前会先交还给你或等你明确同意安排。」',
 '林青不在时，沈砚来取丹等林青回来。'
])test(`ordinary bookkeeping, suggestions and available alternatives are allowed: ${reply}`,()=>assert.deepEqual(kinds(reply),[]));
test('a rule stated by another shop cannot hide a distinct new restriction here',()=>{
 assert.ok(kinds('陈舟说：「隔壁药铺规定不可代取，但我们这里也不可代取。」').includes('unconfirmed-condition'));
 assert.ok(kinds('陈舟说：「隔壁药铺规定不得代领，但我们这里也不得代领。」').includes('unconfirmed-condition'));
});
test('no proposal or agreement means an NPC is free to discuss potential terms',()=>{
 const m=memory();m.worldState.commitments=[];
 assert.deepEqual(kinds('陈舟说：「不可代取，落过册的才算数。我不在时来要等我回来。」',m,'我想商量短存，不加手续或其他要求。'),[]);
});
test('an accepted player proposal cannot combine planned absence with mandatory early-arrival waiting',()=>{
 const m=memory();m.worldState.commitments=[];
 const user='我想商量短存：短存条件是免费保管凝露丹至今日酉时，我可随时取回，不加手续或其他要求。请陈舟回应。';
 const lead='陈舟说：「存到酉时，随时取回，不收钱。」她点头：「我听着是这样，那就这样。」';
 const conflict='陈舟说：「我午后要去城东，最迟申时回来。你来得比我还早，就在这儿坐着等，我不出门。」';
 assert.ok(kinds(lead+conflict,m,user).includes('custodian-unavailable'));
 for(const reply of [
  lead+'陈舟说：「我午后要去城东，你来得比我早，可以在这里等，也可以找徒弟取。」',
  lead+'陈舟说：「我午后原本要去城东，后来决定不去了。」',
  '陈舟说：「这短存我不接受。我午后要去城东，来得比我早就在这里等。」',
  lead+'林青说：「我午后要去城东，你来得比我早就在这里等。」'
 ])assert.ok(!kinds(reply,m,user).includes('custodian-unavailable'),reply);
});
test('explicitly accepted restriction and waiting are respected',()=>{
 const m=memory('committed');m.worldState.commitments[0].terms='保管凝露丹，随时可取，不可代取';
 assert.ok(!kinds('陈舟说：「不可代取。」',m,'继续。').includes('unconfirmed-condition'));
 m.worldState.commitments[0].terms='保管凝露丹，随时可取，只限本人领取';
 assert.ok(!kinds('陈舟说：「只能你本人亲自取。」',m,'继续。').includes('unconfirmed-condition'));
 m.worldState.commitments[0].terms='保管凝露丹，随时可取，不只限本人领取，允许代取';
 assert.ok(kinds('陈舟说：「只限本人领取。」',m,'继续。').includes('unconfirmed-condition'));
 assert.ok(!kinds('陈舟说：「我不在时来，请等我回来取丹。」',m,'我同意你外出期间暂时不能取回，等你回来再取。').includes('custodian-unavailable'));
});
test('without an accepted promise or after the item is returned no new pickup rules are inferred',()=>{
 const m=memory();m.worldState.commitments=[];
 assert.deepEqual(kinds('陈舟说：「只限本人领取，你来取前先登记。我不在的时候药铺关门，你就取不到丹。」',m,'我想商量短存。'),[]);
 const returned=memory('executed');returned.worldState.itemLedger=[{id:'pill',name:'凝露丹',quantity:1,owner:'沈砚',holder:'沈砚',location:'随身'}];
 assert.ok(!kinds('陈舟说：「我不在的时候药铺关门，你就取不到丹。」',returned,'丹已经取回，我告辞。').includes('custodian-unavailable'));
});
test('an executed custody obligation that ended with return does not bar a future absence',()=>{
 const m=memory('executed');m.worldState.itemLedger=[{id:'pill',name:'凝露丹',quantity:1,owner:'沈砚',holder:'沈砚',location:'随身'}];
 assert.ok(!kinds('陈舟说：「我不在时来，等我回来当面说。」',m,'丹已经取回，我告辞。').includes('custodian-unavailable'));
 for(const reply of ['陈舟说：「这里不可代取。」','陈舟说：「这笔买卖不得代领，必须交押金。」','陈舟说：「只限本人领取。」'])
  assert.ok(!kinds(reply,m,'之后的买卖有什么规矩？').includes('unconfirmed-condition'),reply);
});
test('real service corrects violations before persisting the accepted reply',async t=>{
 const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const {JsonStore}=await import('../server/lib/jsonStore.js'),{ConfigService}=await import('../server/config/configService.js');
 const {SessionService}=await import('../server/services/sessionService.js'),{AgentService}=await import('../server/services/agentService.js');
 const root=await mkdtemp(join(tmpdir(),'custody-terms-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const config=new ConfigService(new JsonStore(root));await config.saveProviders({activeProviderId:'fake',providers:[{id:'fake',kind:'openai-compatible',baseUrl:'https://example.invalid',apiKey:'fake',model:'fake'}]});
 let sessions=new SessionService(new JsonStore(root)),s=await sessions.getSession('main');s.memory=memory();await sessions.saveSession(s);
 let calls=0;const draft='陈舟把册子翻开，补了一句：不可代取。陈舟说：「落过册的才算数。你要在我不在时来，等我回来当面说。」';
 const answer='陈舟点头：「免费保管至酉时，你随时取回，不加手续或其他要求，我会确保你能取回。」';
 const client={complete:async({messages})=>{if(/事实提取器|记忆整理器/u.test(messages[0]?.content))return {content:'{}'};calls++;return {content:calls===1?draft:answer};}};
 const agent=new AgentService({configService:config,sessionService:sessions,providerClient:client});const result=await agent.sendMessage({sessionId:'main',content:user});await agent.backgroundMaintenance.flush();
 sessions=new SessionService(new JsonStore(root));s=await sessions.getSession('main');
 assert.equal(calls,2);assert.equal(result.reply.agreementIntegrity.repaired,true);assert.equal(s.messages.at(-1).content,answer);assert.ok(!s.messages.some(x=>x.content===draft));assert.equal(s.memory.worldState.commitments[0].status,'committed');
 const failed=await sessions.createSessionWithConfig({id:'failed',title:'test',config:{},memory:memory()});
 const before=await sessions.getSession(failed.id);
 const bad=new AgentService({configService:config,sessionService:sessions,providerClient:{complete:async()=>({content:draft})}});
 await assert.rejects(()=>bad.sendMessage({sessionId:failed.id,content:user}),e=>e.code==='AGREEMENT_REPAIR_FAILED');
 const after=await new SessionService(new JsonStore(root)).getSession(failed.id);
 assert.deepEqual(after.messages,before.messages);assert.deepEqual(after.memory.worldState,before.memory.worldState);
});
