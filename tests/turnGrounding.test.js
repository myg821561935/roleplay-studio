import test from 'node:test';
import assert from 'node:assert/strict';
import { groundedItemHistory, renderTurnGrounding, inspectTurnGrounding, classifyGroundingRequest } from '../server/agent/turnGrounding.js';
import { assemblePrompt } from '../server/agent/promptAssembler.js';
import { WorldSimulationService } from '../server/services/worldSimulationService.js';
import { ensureSimulationMemory } from '../server/simulation/npcSimulation.js';

const item = (holder, extra = {}) => ({ id: 'letter', name: '青信', quantity: 1, owner: '沈砚', holder, location: holder ? '随身' : '柜台', ...extra });
function event(id, from, to, extra = {}) {
  return { id, sourceMessageId: id, status: 'accepted', actions: [{ id: 'move', status: 'accepted' }],
    effects: [{ actionId: 'move', type: 'item.move', visibility: 'public', path: 'worldState.itemLedger', before: [item(from)], after: [item(to)] }], ...extra };
}
const memory = () => ({ worldState: { protagonist: { name: '沈砚' }, itemLedger: [item('沈砚')] },
  simulation: { actors: [{ id: 'lin', name: '林青' }, { id: 'chen', name: '陈舟' }] },
  eventLedger: [event('a', '沈砚', '陈舟'), event('b', '陈舟', '林青'), event('c', '林青', '陈舟'), event('d', '陈舟', ''), event('e', '', '沈砚')] });

test('accepted public history counts receipts rather than mentions, placement or duplicate projections', () => {
  const m = memory();
  m.eventLedger.push(structuredClone(m.eventLedger[0]), event('rejected', '沈砚', '陈舟', { status: 'rejected' }));
  const privateEvent = event('private', '沈砚', '陈舟'); privateEvent.effects[0].visibility = 'private';
  const rejectedAction = event('rejected-action', '沈砚', '陈舟'); rejectedAction.actions[0].status = 'rejected';
  m.eventLedger.push(privateEvent, rejectedAction, { summary: '陈舟拿过青信十次。' });
  const h = groundedItemHistory(m, { limit: 3 });
  assert.equal(h.events.length, 3); assert.equal(h.omitted, 2);
  assert.deepEqual(h.receipts, [{ item: '青信', actor: '陈舟', count: 2 }, { item: '青信', actor: '林青', count: 1 }, { item: '青信', actor: '沈砚', count: 1 }]);
  assert.match(renderTurnGrounding(m, '陈舟接到青信几次？'), /陈舟接到青信2次/);
  assert.match(renderTurnGrounding(m, '陈舟接到青信几次？'), /没有记录不证明从未发生/);
});

test('multiple lots in one accepted handoff count as one receipt, and unchanged holding counts as none', () => {
  const e = event('lots', '沈砚', '陈舟');
  e.effects[0].before.push(item('沈砚', { id: 'letter2' }));
  e.effects[0].after.push(item('陈舟', { id: 'letter2' }));
  const pose = event('pose', '陈舟', '陈舟'); pose.effects[0].after[0].container = '纸包';
  const h = groundedItemHistory({ eventLedger: [e, pose] });
  assert.equal(h.receipts[0].count, 1);
  const split = event('split', '沈砚', '陈舟'); split.effects[0].after[0].id = 'letter:split';
  assert.equal(groundedItemHistory({ eventLedger: [split] }).receipts[0].count, 1);
});

test('legacy first receipts use the accepted public inventory before-snapshot, never the current holder', () => {
  const e = event('legacy', '沈砚', '陈舟');
  delete e.effects[0].before;
  // Legacy item IDs are derived from the inventory name by the ledger itself.
  const service = new WorldSimulationService({ sessionService: {} });
  const session = { config: {}, memory: ensureSimulationMemory({ worldState: { protagonist: { name: '沈砚', inventory: ['青信'] } }, simulation: { actors: [{ id: 'chen', name: '陈舟' }] } }) };
  service.applyTurn({ session, userMessage: { id: 'u', content: '沈砚把青信交给陈舟。' }, assistantMessage: { id: 'a', content: '陈舟接过青信。' } });
  const saved = session.memory.eventLedger.at(-1);
  delete saved.effects.find(x => x.path === 'worldState.itemLedger').before;
  assert.equal(groundedItemHistory(session.memory).receipts[0].count, 1);
  saved.effects.find(x => x.path === 'worldState.protagonist').visibility = 'private';
  assert.deepEqual(groundedItemHistory(session.memory).receipts, []);
});

test('verification intent freezes recollection but does not swallow requested actions or waiting', () => {
  for (const text of ['只核对青信在哪里。', '先确认：刚才等了半小时，是不是？', '青信依次经过哪些人的手？', '我问丹色有没有变化，包装是否干爽。']) assert.equal(classifyGroundingRequest(text).pausePlot, true, text);
  for (const text of ['我等半小时再确认青信。', '确认后出发。', '沈砚把青信交给陈舟，确认她已接过。', '请陈舟把青信交给林青，然后确认。', '先核对青信，然后继续推进剧情。']) assert.equal(classifyGroundingRequest(text).pausePlot, false, text);
});

test('known receipts reject explicit historical denial without inventing missing history or speaker attribution', () => {
  assert.ok(inspectTurnGrounding('陈舟从未拿过青信。', memory(), '核对青信历史。').issues.some(x => x.kind === 'history-denial-conflict'));
  assert.deepEqual(inspectTurnGrounding('陈舟现在没拿青信，已经放回了。', memory(), '核对青信历史。').issues, []);
  assert.deepEqual(inspectTurnGrounding('林青从未拿过白信。', memory(), '继续。').issues, []);
  assert.ok(inspectTurnGrounding('门外忽然着火，快决定怎么办！', memory(), '青信在哪里？').issues.some(x => x.kind === 'confirmation-unanswered'));
});

test('faithful prompt retains original card and a late factual anchor without mutating memory', () => {
  const m = memory(), before = structuredClone(m);
  const a = assemblePrompt({ characterCard: { name: '陈舟', sourceSpec: 'chara_card_v3', description: '保持原卡文风' }, promptModules: [], worldBook: [], messages: [], memory: m,
    userMessage: '只核对青信经手历史。', options: { maxPromptTokens: 32000, agentEnhancements: { memoryRecall: false } } });
  const prompt = a.messages.map(x => x.content).join('\n');
  assert.match(prompt, /保持原卡文风/); assert.match(prompt, /陈舟接到青信2次/);
  assert.ok(prompt.indexOf('本轮事实与响应顺序') > prompt.indexOf('保持原卡文风'));
  assert.deepEqual(m, before);
});

test('real committed item effects supply history and pending action examples never become facts', () => {
  const service = new WorldSimulationService({ sessionService: {} });
  const session = { id: 'grounding', config: {}, messages: [], memory: ensureSimulationMemory({ worldState: { protagonist: { name: '沈砚', inventory: ['青信'] }, location: '药铺' }, simulation: { actors: [{ id: 'chen', name: '陈舟', location: '药铺' }, { id: 'lin', name: '林青', location: '药铺' }] } }) };
  const u = { id: 'u1', role: 'user', content: '沈砚把青信交给陈舟。' };
  const a = { id: 'a1', role: 'assistant', content: '陈舟接过青信，拿在手里。' };
  service.applyTurn({ session, userMessage: u, assistantMessage: a });
  assert.equal(groundedItemHistory(session.memory).receipts.find(x => x.actor === '陈舟')?.count, 1);
  const before = structuredClone(session.memory);
  const prompt = renderTurnGrounding(session.memory, '请陈舟把青信交给林青。');
  assert.match(prompt, /尚未发生，不是完成证据/); assert.match(prompt, /陈舟把青信交给林青/);
  assert.deepEqual(session.memory, before);
  assert.equal(groundedItemHistory(session.memory).receipts.some(x => x.actor === '林青'), false);
});

test('action preambles and comma-separated destinations retain the requested container and return surface', () => {
  const m = { worldState: { protagonist: { name: '沈砚', inventory: ['三枚养魂丹'] } }, simulation: { actors: [{ id: 'chen', name: '陈舟' }] } };
  const prompt = renderTurnGrounding(m, '沈砚把一枚养魂丹放在柜台。暂存现在可以实际收存，请陈舟把这枚养魂丹放进木匣保管，所有权不变。');
  assert.match(prompt, /陈舟把养魂丹放进木匣/);
  const held = memory(); held.worldState.itemLedger = [item('陈舟', { container: '木匣' })];
  assert.match(renderTurnGrounding(held, '请陈舟把青信从木匣取出，放回柜台台面。'), /陈舟把青信放回柜台/);
});

test('a third party invitation is not the player instruction to depart',()=>{
 assert.doesNotMatch(renderTurnGrounding(memory(),'门口有人请陈舟去东巷送药。我还没有结束保管，请她自行回应邀请。'),/本轮请求人物离场/);
 assert.match(renderTurnGrounding(memory(),'我说：「可以去忙了，请现在去东巷送药。」'),/本轮请求人物离场/);
});

test('an unambiguous item kind answers a question without mandatory repeated full names',()=>{
 const m={worldState:{protagonist:{name:'沈砚'},itemLedger:[{id:'pill',name:'养魂丹',quantity:1,owner:'沈砚',holder:'陈舟'},{id:'letter',name:'灰信',quantity:1,owner:'沈砚',holder:'沈砚'}]}};
 const user='养魂丹的丹色有没有变化，包装是否干爽？';
 assert.deepEqual(inspectTurnGrounding('「丹色没变。包装也是干的，没有返潮。」',m,user).issues,[]);
 assert.ok(inspectTurnGrounding('「灰信没有变。」门外来了客人。',m,user).issues.some(x=>x.kind==='confirmation-unanswered'));
 m.worldState.itemLedger.push({id:'other',name:'凝气丹',quantity:1,owner:'沈砚',holder:'陈舟'});
 assert.ok(inspectTurnGrounding('「丹色没变。」',m,user).issues.some(x=>x.kind==='confirmation-unanswered'));
});

test('confirmation assembly preserves preset text while suspending application plot and length mandates', () => {
  const preset = '预设独特文风：对白短促；每轮至少写两千字，最后安排新来客推进剧情。';
  for (const promptExecutionMode of ['agent', 'faithful']) {
    const input = { characterCard: { name: '陈舟', description: '寡言，答话直接。', sourceSpec: 'chara_card_v3' },
      promptModules: [{ id: 'style', name: '文风', enabled: true, content: preset, position: 'after-user', role: 'system' }],
      worldBook: [], messages: [], memory: memory(), userMessage: '只核对青信经手历史。',
      options: { promptExecutionMode, maxPromptTokens: 32000, agentEnhancements: { plotGuidance: true, actionSuggestions: true } } };
    const before = structuredClone(input);
    const assembled = assemblePrompt(input);
    const prompt = assembled.messages.map(x => x.content).join('\n');
    assert.ok(prompt.includes(preset));
    assert.ok(prompt.indexOf('# 本轮确认回答范围') > prompt.indexOf(preset));
    assert.match(prompt, /本轮不适用通用的最低篇幅/);
    assert.doesNotMatch(prompt, /正文目标：1200-2000|完成 2-4 个相互承接的场景节拍|正文结尾必须留下用户可行动的局面/);
    assert.deepEqual(input, before, 'source card, preset and state are unchanged');
    input.userMessage = '请陈舟把青信递给林青，然后继续推进剧情。';
    const actionPrompt = assemblePrompt(input).messages.map(x => x.content).join('\n');
    assert.doesNotMatch(actionPrompt, /# 本轮确认回答范围/);
    assert.match(actionPrompt, /正文目标：1200-2000/);
  }
});

test('history supplies distinct handler totals separately from repeated receipts and surface placement', () => {
  const m = memory();
  m.eventLedger.splice(2, 0, event('via-su', '林青', '苏月白'), event('back-to-lin', '苏月白', '林青'));
  const history = groundedItemHistory(m, { limit: 2 });
  assert.deepEqual(history.handlers, [{ item: '青信', actors: ['沈砚', '陈舟', '林青', '苏月白'], count: 4 }]);
  assert.equal(history.receipts.find(x => x.actor === '陈舟').count, 2);
  assert.match(renderTurnGrounding(m, '核对青信经手历史'), /青信共4人：沈砚、陈舟、林青、苏月白/);
  assert.equal(history.events.length, 2, 'handler count covers retained effects, not only the rendered event window');
});
