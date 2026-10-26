import test from 'node:test';
import assert from 'node:assert/strict';
import { actorScenePresence, reconcileMessagePresence, sameSceneLocation } from '../server/simulation/actorPresence.js';
import { syncCharacterRegistry } from '../server/agent/characterRegistry.js';
import { buildSceneAffordanceSnapshot } from '../server/agent/sceneAffordancePlanner.js';
import { ensureSimulationMemory } from '../server/simulation/npcSimulation.js';
import { WorldSimulationService } from '../server/services/worldSimulationService.js';
import { resolveNarrativeTurnFrame } from '../server/agent/turnFrame.js';
import { adjudicateActionEnvelope } from '../server/simulation/worldStateArbiter.js';

const memory = () => ensureSimulationMemory({
  worldState: { protagonist: { name: '沈砚', inventory: [] }, location: { current: '望舒仙市·药铺' }, characters: [{ name: '陈舟', status: '在场' }] },
  simulation: { actors: [{ id: 'chen', name: '陈舟', location: '东街·往东巷途中', status: 'traveling' }] }
});
const frameMessage = (m, content = '陈舟的去向已经确认。') => ({
  id: 'a', role: 'assistant', speaker: '陈舟', content,
  turnFrame: resolveNarrativeTurnFrame({ scene: { location: '药铺', presentActors: ['沈砚', '陈舟'] } }, { memory: m, content }),
  roleplayPanels: { sceneStatus: '地点：药铺\n在场：沈砚、陈舟\n雨还在下。', characterStatus: '陈舟：在场' }
});

test('presence respects travel, qualified locations and co-travel without guessing unknown actors', () => {
  const m = memory();
  assert.equal(actorScenePresence(m, '陈舟'), 'absent');
  assert.equal(actorScenePresence(m, '沈砚'), 'present');
  assert.equal(actorScenePresence(m, '陌生人'), 'unknown');
  m.worldState.location.current = '东街·往东巷途中';
  assert.equal(actorScenePresence(m, '陈舟'), 'present', 'travel companions share a scene');
  m.simulation.actors[0].location = '药铺'; m.simulation.actors[0].status = '在场';
  m.worldState.location.current = '望舒仙市·药铺';
  assert.equal(actorScenePresence(m, '陈舟'), 'present');
  m.simulation.actors[0].location = '望舒仙市·药铺柜台后';
  assert.notEqual(actorScenePresence(m, '陈舟'), 'absent');
  for (const spot of ['药铺柜台', '药铺柜台后', '药柜旁']) {
    m.simulation.actors[0].location = spot;
    assert.notEqual(actorScenePresence(m, '陈舟'), 'absent', spot);
  }
  m.simulation.actors[0].location = '北城·药铺柜台后';
  assert.equal(actorScenePresence(m, '陈舟'), 'absent', 'same room name in a different city is not the same scene');
  m.simulation.actors[0].location = '北街';
  assert.equal(actorScenePresence(m, '陈舟'), 'absent', 'stale present status cannot defeat a different location');
  assert.equal(sameSceneLocation('东巷', '东巷口'), false);
});

test('a shop-floor counter refines the same venue without proving an unconfirmed actor is present',()=>{
 const m=memory();m.simulation.actors[0].location='药铺';m.simulation.actors[0].status='background-active';
 for(const scene of ['药铺铺面柜台','药铺铺面柜台后','药铺铺面内侧柜台','药铺铺面里侧的柜台','药铺店面柜台']) {
  m.worldState.location.current=scene;assert.equal(actorScenePresence(m,'陈舟'),'unknown',scene);
  const msg=frameMessage(m);msg.turnFrame.scene.location=scene;reconcileMessagePresence(msg,m);
  assert.ok(msg.turnFrame.scene.presentActors.includes('陈舟'),'an unknown venue-level location must not erase a model-present actor');
 }
 m.simulation.actors[0].status='在场';assert.equal(actorScenePresence(m,'陈舟'),'present');
 m.simulation.actors[0].status='已离场';assert.equal(actorScenePresence(m,'陈舟'),'absent');
});
for(const [scene,actor]of [
 ['药铺铺面柜台','药铺后堂'],['陈舟药铺铺面柜台','林青药铺'],
 ['北城·药铺铺面柜台','南城·药铺'],['药铺铺面柜台','药铺门外']
])test(`shop-floor alias does not merge different or departed places: ${scene} / ${actor}`,()=>{
 const m=memory();m.worldState.location.current=scene;m.simulation.actors[0].location=actor;m.simulation.actors[0].status='在场';assert.equal(actorScenePresence(m,'陈舟'),'absent');
});
test('venue hierarchy is symmetric for common room shapes and preserves explicit departures',()=>{
 for(const venue of ['药铺','客栈','茶馆'])for(const area of ['外堂','内堂','前厅','后厅','东厢','西厢','铺面','店面']) {
  const m=memory();m.worldState.location.current=`望舒仙市·${venue}${area}柜台`;m.simulation.actors[0].location=venue;m.simulation.actors[0].status='background-active';
  assert.equal(actorScenePresence(m,'陈舟'),'unknown',`${venue}/${area}`);
  m.simulation.actors[0].status='已离场';assert.equal(actorScenePresence(m,'陈舟'),'absent',`${venue}/${area}`);
  m.simulation.actors[0].status='background-active';m.simulation.actors[0].location=`望舒仙市·${venue}${area}柜台`;m.worldState.location.current=venue;
  assert.notEqual(actorScenePresence(m,'陈舟'),'absent',`reverse ${venue}/${area}`);
 }
});

test('venue-level actors are not removed for structured shop subareas',()=>{
 const m=memory();m.simulation.actors[0].location='药铺';m.simulation.actors[0].status='background-active';
 for(const scene of ['药铺外堂','药铺内堂','药铺大堂柜台','药铺前厅药柜旁','药铺后厅','药铺东厢','药铺候药区','望舒仙市·药铺外堂柜台']) {
  m.worldState.location.current=scene;assert.equal(actorScenePresence(m,'陈舟'),'unknown',scene);
  const msg=frameMessage(m);msg.turnFrame.scene.location=scene;reconcileMessagePresence(msg,m);assert.ok(msg.turnFrame.scene.presentActors.includes('陈舟'),scene);
 }
});
test('different specific subarea names in the same part of a venue remain uncertain',()=>{
 const m=memory();m.worldState.location.current='药铺外堂';m.simulation.actors[0].location='药铺前堂';m.simulation.actors[0].status='在场';
 assert.equal(actorScenePresence(m,'陈舟'),'unknown');
});
test('a local position with an activity stays uncertain instead of erasing the model scene',()=>{
 const m=memory();m.worldState.location.current='青云道宗药铺';m.simulation.actors[0].status='在场';
 for(const location of ['柜台后头碾一味青灰色的药','柜台旁边低头翻账本','药架前面整理药材','桌子后坐着等候','墙角那口半人高的榆木药柜前蹲下','屋角一只木药柜旁低头整理','铺内那只高大的货架前翻找']) {
  m.simulation.actors[0].location=location;assert.equal(actorScenePresence(m,'陈舟'),'unknown',location);
  const msg=frameMessage(m);msg.turnFrame.scene.location='青云道宗药铺';reconcileMessagePresence(msg,m);assert.ok(msg.turnFrame.scene.presentActors.includes('陈舟'),location);
  msg.turnFrame.scene.presentActors=['沈砚'];reconcileMessagePresence(msg,m);assert.deepEqual(msg.turnFrame.scene.presentActors,['沈砚'],'uncertain local text must not manufacture presence');
 }
 m.simulation.actors[0].location='柜台后头碾一味药';m.simulation.actors[0].status='已离场';assert.equal(actorScenePresence(m,'陈舟'),'absent');
 m.simulation.actors[0].status='在场';m.simulation.actors[0].location='柜台后头转身离开药铺';assert.equal(actorScenePresence(m,'陈舟'),'absent');
 m.simulation.actors[0].location='柜台后头没有离开药铺';assert.equal(actorScenePresence(m,'陈舟'),'unknown');
 m.simulation.actors[0].location='柜台后头进入沉思';assert.equal(actorScenePresence(m,'陈舟'),'unknown');
 m.simulation.actors[0].location='柜台后头转身离开药铺';m.worldState.location.current='东巷';assert.equal(actorScenePresence(m,'陈舟'),'unknown','leaving a different place does not prove absence from the current scene');
 m.worldState.location.current='青云道宗药铺';m.simulation.actors[0].location='墙角那口榆木药柜前转身离开药铺';assert.equal(actorScenePresence(m,'陈舟'),'absent');
 m.simulation.actors[0].location='墙角那口榆木药柜前没有离开药铺';assert.equal(actorScenePresence(m,'陈舟'),'unknown');
 m.simulation.actors[0].location='东巷药柜前蹲下';assert.equal(actorScenePresence(m,'陈舟'),'absent');
 m.simulation.actors[0].location='南城·药铺柜台后头碾药';m.worldState.location.current='北城·药铺';assert.equal(actorScenePresence(m,'陈舟'),'absent');
});
for(const [scene,actor]of [
 ['药铺外堂','药铺内堂'],['药铺前堂','药铺后堂'],['北城·药铺外堂','南城·药铺'],
 ['陈舟药铺外堂','林青药铺'],['药铺外堂','药铺门外'],['药铺外堂','药铺隔壁'],['药铺外堂','药铺外侧'],['药铺外堂','药铺附近']
])test(`structured venue comparison keeps truly separate locations distinct: ${scene} / ${actor}`,()=>{
 const m=memory();m.worldState.location.current=scene;m.simulation.actors[0].location=actor;m.simulation.actors[0].status='在场';assert.equal(actorScenePresence(m,'陈舟'),'absent');
});

test('settled presence filters stale frame, speaker, panel and current-act affordances without changing facts', () => {
  const m = memory(), before = structuredClone(m), message = frameMessage(m);
  reconcileMessagePresence(message, m);
  assert.deepEqual(message.turnFrame.scene.presentActors, ['沈砚']);
  assert.equal(message.roleplayPanels.sceneStatus, '地点：药铺\n在场：沈砚\n雨还在下。');
  assert.deepEqual(m, before);
  const registry = syncCharacterRegistry(m, { assistantMessage: message });
  assert.deepEqual(registry.characterRegistry.currentAct.members.map(x => x.name), ['沈砚']);
  // Even an unreconciled input must not restore an absent actor as a physical target.
  const snapshot = buildSceneAffordanceSnapshot({ memory: registry, turnFrame: frameMessage(m).turnFrame, actor: '陈舟' });
  assert.deepEqual(snapshot.actors, []);
});

test('decision projection and commit reconcile the same accepted movement before swipe metadata is saved', () => {
  const service = new WorldSimulationService({ sessionService: {} });
  const m = memory(); m.simulation.actors[0].location = '药铺'; m.simulation.actors[0].status = '在场';
  const session = { id: 'presence', config: {}, settings: {}, messages: [], memory: m };
  const userMessage = { id: 'u', role: 'user', content: '请陈舟出发。' };
  const assistantMessage = frameMessage(m, '陈舟的脚步声逐渐远了。');
  const actionEnvelope = { actions: [
    { type: 'actor.move', actorId: 'chen', location: '东街·往东巷途中' },
    { type: 'actor.status', actorId: 'chen', status: 'traveling' }
  ] };
  service.prepareInteraction({ session, userMessage });
  const projectedMessage = structuredClone(assistantMessage);
  const projected = service.projectDecisionMemory({ session, userMessage, assistantMessage: projectedMessage, actionEnvelope });
  assert.deepEqual(projectedMessage.turnFrame.scene.presentActors, ['沈砚']);
  assert.equal(session.memory.simulation.actors[0].location, '药铺', 'preview never commits the actor move');
  service.applyTurn({ session, userMessage, assistantMessage, actionEnvelope });
  assert.deepEqual(assistantMessage.turnFrame.scene.presentActors, ['沈砚']);
  assert.deepEqual(assistantMessage.swipeMetadata[0].turnFrame.scene.presentActors, ['沈砚']);
  assert.deepEqual(session.memory.characterRegistry.currentAct.members.map(x => x.name), projected.characterRegistry.currentAct.members.map(x => x.name));
  const returned = frameMessage(session.memory, '陈舟回到药铺，收起了伞。');
  service.applyTurn({ session, userMessage: { id: 'u2', content: '我等她回来。' }, assistantMessage: returned });
  assert.equal(session.memory.simulation.actors[0].location, '药铺');
  assert.ok(returned.turnFrame.scene.presentActors.includes('陈舟'), 'a completed return restores presence');
});

test('travel status cannot bypass a continuing retrieval commitment', () => {
  const m = memory(); m.simulation.actors[0].status = '在场'; m.simulation.actors[0].location = '药铺';
  m.worldState.itemLedger = [{ id: 'letter', name: '青信', owner: '沈砚', holder: '陈舟', quantity: 1, location: '随身' }];
  m.worldState.commitments = [{ id: 'custody', title: '寄存', terms: '保管青信，随时可取回', actor: '沈砚', counterparty: '陈舟', status: 'executed' }];
  for (const status of ['traveling', 'travelling', 'in-transit', 'en route']) {
    const result = adjudicateActionEnvelope({ memory: m, envelope: { actions: [{ type: 'actor.status', actorId: 'chen', status }] } });
    assert.equal(result.result.status, 'rejected');
    assert.equal(result.result.rejected[0].code, 'COMMITMENT_CUSTODIAN_REQUIRED');
  }
});

test('saved multi-turn checks and a continuation keep absence until an actual return', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { JsonStore } = await import('../server/lib/jsonStore.js');
  const { ConfigService } = await import('../server/config/configService.js');
  const { SessionService } = await import('../server/services/sessionService.js');
  const { AgentService } = await import('../server/services/agentService.js');
  const root = await mkdtemp(join(tmpdir(), 'presence-sync-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new JsonStore(root), config = new ConfigService(store);
  let sessions = new SessionService(store);
  await config.saveProviders({ activeProviderId: 'fake', providers: [{ id: 'fake', kind: 'openai-compatible', baseUrl: 'https://example.invalid/v1', apiKey: 'test', model: 'fake', maxTokens: 2000 }] });
  const session = await sessions.getSession('main');
  session.memory = memory(); session.memory.simulation.actors[0].location = '药铺'; session.memory.simulation.actors[0].status = '在场';
  await sessions.saveSession(session);
  const output = (prose, actions = []) => `${prose}\n<turn_frame>${JSON.stringify({ scene: { location: '望舒仙市·药铺', presentActors: ['沈砚', '陈舟'] } })}</turn_frame>`
    + (actions.length ? `\n\`\`\`lra-actions\n${JSON.stringify({ actions })}\n\`\`\`` : '');
  const replies = [
    output('陈舟的脚步声逐渐远了。', [{ type: 'actor.move', actorId: 'chen', location: '东街·往东巷途中' }, { type: 'actor.status', actorId: 'chen', status: 'traveling' }]),
    output('陈舟此刻尚在路上。你仍留在药铺。'),
    output('药铺里只留下雨声。陈舟没有回来。'),
    output('陈舟回到药铺，收起了伞。')
  ];
  let calls = 0;
  const complete = async ({ messages }) => ({ content: /记忆整理器|事实提取器/.test(messages[0]?.content) ? '{}' : replies[calls++], raw: { fake: true } });
  const client = { complete, stream: async options => { const result = await complete(options); await options.onToken?.(result.content); return result; } };
  const agent = () => new AgentService({ configService: config, sessionService: sessions, providerClient: client });
  const assertAbsent = (saved, reply) => {
    assert.equal(saved.memory.simulation.actors[0].status, 'traveling');
    assert.ok(!reply.turnFrame.scene.presentActors.includes('陈舟'));
    assert.ok(!saved.memory.characterRegistry.currentAct.members.some(x => x.name === '陈舟'));
    assert.ok(!reply.swipeMetadata[reply.activeSwipeIndex || 0].turnFrame.scene.presentActors.includes('陈舟'));
  };
  const streamed = agent(); let published = false;
  await streamed.sendMessageStream({ sessionId: 'main', content: '请陈舟出发。', onToken() {}, onTurnReady: ({ session, reply }) => {
    assertAbsent(session, reply); published = true;
  } });
  await streamed.backgroundMaintenance.flush();
  assert.equal(published, true);
  sessions = new SessionService(new JsonStore(root));
  const first = await sessions.getSession('main'); assertAbsent(first, first.messages.at(-1));
  const second = await agent().sendMessage({ sessionId: 'main', content: '只确认陈舟在哪里。' });
  assertAbsent(second.session, second.reply);
  const continued = await agent().continueMessage({ sessionId: 'main' });
  assertAbsent(continued.session, continued.reply);
  const returned = await agent().sendMessage({ sessionId: 'main', content: '我在药铺等陈舟回来。' });
  sessions = new SessionService(new JsonStore(root));
  const saved = await sessions.getSession('main');
  assert.equal(saved.memory.simulation.actors[0].location, '药铺');
  assert.ok(saved.messages.at(-1).turnFrame.scene.presentActors.includes('陈舟'));
  assert.ok(saved.memory.characterRegistry.currentAct.members.some(x => x.name === '陈舟'));
  assert.equal(saved.messages.at(-1).id, returned.reply.id);
  assert.equal(calls, 4, 'deterministic client does not contact an external API');
});
