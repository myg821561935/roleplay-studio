import { after, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, mkdir, cp as copy, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { setImmediate as tick, setTimeout as sleep } from 'node:timers/promises';

import { JsonStore } from '../server/lib/jsonStore.js';
import { ConfigService } from '../server/config/configService.js';
import { BackupService } from '../server/services/backupService.js';
import { SessionService } from '../server/services/sessionService.js';
import { AgentService } from '../server/services/agentService.js';
import { SQLiteStateTimeMachine } from '../server/storage/sqliteStateTimeMachine.js';
import { createDefaultMemory } from '../server/agent/memoryUpdater.js';
import { groundedItemHistory } from '../server/agent/turnGrounding.js';
import { inspectAgreementReply } from '../server/agent/agreementGuard.js';
import { auditDraftContinuity, buildDeterministicStageGuardrails, settleTurnStateWithFastBrain } from '../server/agent/multiAgentNarrativePipeline.js';
import { BackgroundStreamRegistry, getBackgroundStreamRegistry } from '../server/services/backgroundStreamRegistry.js';
import { createBackgroundStreamReconnectController } from '../public/modules/backgroundStreamReconnect.js';
import { chatOperations } from '../server/routes/chatOperations.js';
import { buildSceneContinuity, renderSceneContinuity } from '../server/agent/sceneContinuity.js';
import { parseRoleplayResponse } from '../server/agent/roleplayResponse.js';
import { applyGroundedLedgerAction, groundTurnLedgerEnvelope, initialItemLedger } from '../server/simulation/groundedLedger.js';
import { assemblePrompt } from '../server/agent/promptAssembler.js';
import { actorScenePresence } from '../server/simulation/actorPresence.js';
import { ensureSimulationMemory } from '../server/simulation/npcSimulation.js';
import { prepareExtractedFacts, parseFactExtractionResult } from '../server/agent/factExtractor.js';

const root = process.cwd();
const workspace = await mkdtemp(path.join(os.tmpdir(), 'lingshu-checks-'));
const openDatabases = [];

const makeMvu = (coins = 0, global = {}) => ({
  enabled: true, revision: 0, values: { chat: { coins, variables: { turns: 0 } }, global }
});
const patch = (caption, n) => caption + '\n<mvu_patch>' +
  JSON.stringify({ operations: [{ op: 'increment', path: 'coins', value: n }] }) + '</mvu_patch>';
const wallet = (n = 0, global = {}) => ({
  lightFrontendState: makeMvu(n, global), lightFrontendBaseline: makeMvu(n, global)
});
const coins = s => s.memory.lightFrontendState.values.chat.coins;
const countEpisodes = s => s.memory.episodicMemory.episodes.filter(e => e.status === 'confirmed').length;
const defaults = () => [patch('第一笔入账。', 5), patch('第二笔入账。', 10)];
const sid = { sessionId: 'demo' };

function pill() {
  const worldState = {
    ...createDefaultMemory().worldState,
    location: { current: '青石镇茶楼' },
    protagonist: { name: '陈舟', inventory: ['凝露丹'] },
    characters: [{ name: '沈秋白', location: '北境关外', status: 'absent' }],
    itemLedger: [{ id: 'pill', name: '凝露丹', quantity: 1, owner: '陈舟', holder: '陈舟', location: '随身', container: '' }]
  };
  return { worldState, worldStateBaseline: structuredClone(worldState) };
}

async function setup({ replies = defaults(), settings = {}, config = {}, memory = wallet(), answer, sqlite = true, routes = {} } = {}) {
  const dir = await mkdtemp(path.join(workspace, 'case-'));
  const store = new JsonStore(path.join(dir, 'data'));
  const tm = sqlite ? new SQLiteStateTimeMachine({ filePath: path.join(dir, 'data', 'state-timemachine.sqlite') }) : null;
  if (tm) openDatabases.push(tm);
  const configService = new ConfigService(store);
  await store.write('config/providers.local.json', {
    activeProviderId: 'writer', taskProviders: routes, providers: ['writer','fast'].map(id => ({
      id, name: id, kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:9999/v1', model: id
    }))
  });
  const sessions = new SessionService(store, { stateTimeMachine: tm });
  const calls = [];
  const providerClient = {
    async complete(request) {
      const joined = request.messages.map(m => m.content).join('\n');
      const task = joined.startsWith('你是互动叙事剧场的后台状态结算员') ? 'settle'
        : joined.startsWith('你是互动叙事剧场的终审校对总编') ? 'heal'
        : joined.startsWith('你是互动叙事剧场的幕前副导演') ? 'preflight' : 'writer';
      calls.push({ task, provider: request.provider.id, joined });
      const content = answer ? await answer({ task, request }) : replies.shift();
      if (content === undefined) throw Error('Missing mock for ' + task);
      return { content, usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } };
    },
    async stream(request) {
      const res = await this.complete(request);
      await request.onToken(res.content);
      return res;
    }
  };
  const agent = new AgentService({ configService, sessionService: sessions, providerClient, stateTimeMachine: tm, agentRuntime: 'native' });
  const read = () => sessions.getSession('demo');
  const s = await read();
  s.config = { ...s.config, characterCard: { name: '林晚', description: '茶楼东家' }, worldBook: [], promptModules: [],
    persona: { name: '陈舟', enabled: true }, ...config };
  s.settings = { ...s.settings, maxPromptTokens: 48000, narrativePipelineMode: 'standard', fastTaskProviderId: 'fast',
    agentEnhancements: { memoryRecall: false }, ...settings };
  s.memory = { ...s.memory, ...memory };
  await sessions.saveSession(s);
  const turn = content => agent.sendMessage({ ...sid, content });
  const cp = (msg, swipeIndex = 0, branchId = 'root') => tm.findCheckpoint({ ...sid, branchId, messageId: msg.id, swipeIndex });
  const restore = (point, mode = 'rewind') => agent.restoreStateCheckpoint({ ...sid, checkpointId: point.checkpointId, mode });
  return { dir, store, tm, agent, sessions, calls, turn, read, cp, restore };
}

afterEach(() => {
  while (openDatabases.length) openDatabases.pop().close();
});
after(() => rm(workspace, { recursive: true, force: true }));

function check(id, title, expected, invoke) {
  test(`${id} · ${title}`, async () => {
    assert.deepStrictEqual(await invoke(), expected);
  });
}

async function editSecond(sqlite) {
  const { turn, agent, read } = await setup({ sqlite });
  await turn('第一笔入账。');
  const b = await turn('第二笔入账。');
  const before = coins(await read());
  await agent.editMessage({ ...sid, messageId: b.reply.id, content: '第二笔作废。' });
  const after = await read();
  return { before, coins: coins(after), events: after.memory.eventLedger.length, confirmed: countEpisodes(after) };
}

async function changeEarlierSwipe(sqlite) {
  const { turn, agent, read } = await setup({ sqlite, replies: [
    patch('第一笔入账。',5), patch('改为八枚。',8), patch('第二笔入账。',10)
  ] });
  const a = await turn('第一笔入账。');
  await agent.regenerateAssistantMessage({ ...sid, messageId: a.reply.id });
  await turn('第二笔入账。');
  const before = coins(await read());
  await agent.switchMessageSwipe({ ...sid, messageId: a.reply.id, swipeIndex: 0 });
  const after = await read();
  return { before, messages: after.messages.length, coins: coins(after), confirmed: countEpisodes(after) };
}

const onlyCheck = '只确认一下凝露丹在哪里，不要推进剧情。';
async function movePill() {
  const sample = await setup({ memory: pill(), replies: [
    '林晚抬眸，给客人斟了一杯茶。', '凝露丹已放在柜台上。', '林晚说：“凝露丹还在陈舟手中。”'
  ] });
  const a = await sample.turn('我朝林晚点头。');
  await sample.turn('陈舟把凝露丹放在柜台上。');
  const first = sample.cp(a.reply);
  const current = await sample.read();
  assert.match(current.memory.worldState.itemLedger[0].location, /柜台/);
  assert.equal(groundedItemHistory(current.memory).events.length, 1);
  return { ...sample, first };
}

function settlementAnswer({ task }) {
  if (task === 'preflight') return '动机：收钱\n节拍：平静\n禁忌：不可抢话';
  if (task === 'settle') return '{"mvuOperations":[{"op":"increment","path":"coins","value":-5}]}';
  return '林晚收下五枚铜钱。';
}
async function dual(scripted) {
  const config = scripted ? { lightFrontend: { lifecycle: { events: {
    onUser: [{ op: 'increment', path: 'variables.turns', amount: 1 }]
  } } } } : {};
  const { turn, read, calls } = await setup({ config, memory: wallet(50), settings: { narrativePipelineMode: 'dual' }, answer: settlementAnswer });
  await turn('我付五枚铜钱。');
  const chat = (await read()).memory.lightFrontendState.values.chat;
  return { coins: chat.coins, turns: chat.variables.turns, calls: calls.map(c => c.task) };
}


check('C3', '对照 · 无脚本的双模型结算', { coins: 45, turns: 0, calls: ['preflight','writer','settle'] }, () => dual(false));


check('S1', '回溯后下一次请求不包含已撤销的交接', { holder: '陈舟', movements: 0, futureInPrompt: false }, async () => {
  const { restore, first, calls, turn } = await movePill();
  const { session } = await restore(first);
  const ix = calls.length;
  await turn(onlyCheck);
  return {
    holder: session.memory.worldState.itemLedger[0].holder,
    movements: groundedItemHistory(session.memory).events.length,
    futureInPrompt: /陈舟→柜台/.test(calls[ix].joined)
  };
});

check('S2', '分叉不能覆盖其他存档保存的全局变量', { before: 9, after: 9 }, async () => {
  const { turn, cp, sessions, restore } = await setup({ memory: wallet(0, { shared: 1 }) });
  const a = await turn('第一笔入账。');
  const b = await sessions.getSession('demo-b');
  b.memory.lightFrontendState = makeMvu(0, { shared: 9 });
  await sessions.saveSession(b);
  const shared = async () => (await sessions.getSession('demo-b')).memory.lightFrontendState.values.global.shared;
  const before = await shared();
  await restore(cp(a.reply), 'fork');
  return { before, after: await shared() };
});

check('S3', '编辑第二轮保留第一轮收入与记忆', { before: 15, coins: 5, events: 2, confirmed: 2 }, () => editSecond(true));

check('S4', '切换首轮回复时重放仍保留的第二轮', { before: 18, messages: 4, coins: 15, confirmed: 2 }, () => changeEarlierSwipe(true));

check('S5', '局部改写旧回复后回溯到这一幕', { messages: 2, coins: 5, confirmed: 1 }, async () => {
  const { turn, agent, cp, restore } = await setup({ replies: [...defaults(), '账簿添了一行'] });
  const a = await turn('第一笔入账。');
  await turn('第二笔入账。');
  const changed = await agent.rewriteMessageSelection({ ...sid, messageId: a.reply.id, selectedText: '第一笔入账', instruction: '改写' });
  const { session } = await restore(cp(changed.reply, changed.reply.activeSwipeIndex));
  return { messages: session.messages.length, coins: coins(session), confirmed: countEpisodes(session) };
});

check('S6', '续写后切换分支应保留续写的变量变化', { before: 15, after: 15, keptText: true }, async () => {
  const { turn, agent, read } = await setup();
  const a = await turn('第一笔入账。');
  await agent.continueMessage({ ...sid, onToken: () => {} });
  const before = coins(await read());
  await agent.forkTimelineAtMessage({ ...sid, messageId: a.reply.id, switchTo: true });
  const { session } = await agent.switchTimeline({ ...sid, branchId: 'root' });
  return { before, after: coins(session), keptText: session.messages.at(-1).content.includes('第二笔') };
});

check('S7', '切换回主线后拒绝旧分支的回溯请求', { rejected: true, messages: 4, coins: 15 }, async () => {
  const { turn, agent, cp, restore, read } = await setup();
  const a = await turn('第一笔入账。');
  await turn('第二笔入账。');
  const forked = await restore(cp(a.reply), 'fork');
  const changed = await agent.editMessage({ ...sid, messageId: a.reply.id, content: '没有进账。' });
  const foreign = cp(changed.reply, changed.reply.activeSwipeIndex, forked.branchId);
  await agent.switchTimeline({ ...sid, branchId: 'root' });
  let rejected = false;
  try { await restore(foreign); } catch { rejected = true; }
  const current = await read();
  return { rejected, messages: current.messages.length, coins: coins(current) };
});

check('S8', '回溯预览列出真实物品账本中的变动', ['凝露丹'], async () => {
  const { agent, first } = await movePill();
  const { diff } = await agent.diffStateCheckpoint({ ...sid, checkpointId: first.checkpointId });
  return diff.itemDiffs.map(item => item.name);
});

check('B1', '在线 CLI 备份包含最后一次提交的检查点', { messages: 4, integrity: 'ok', live: 3, saved: 3 }, async () => {
  const { turn, tm, dir } = await setup();
  // 将 CLI 放在临时应用根目录，只备份临时数据。不会执行真实仓库中的备份或恢复命令。
  for (const file of ['server', 'scripts', 'package.json']) {
    await copy(path.join(root, file), path.join(dir, file), { recursive: true });
  }
  await turn('第一笔入账。');
  tm.checkpointWal();
  await turn('第二笔入账。');
  const live = tm.listCheckpoints('demo').length;
  execFileSync(process.execPath, ['scripts/data-cli.mjs','backup'], { cwd: dir, encoding: 'utf8', timeout: 30000 });
  const names = (await readdir(path.join(dir,'backups'))).filter(f => f.endsWith('.json'));
  const backup = JSON.parse(await readFile(path.join(dir,'backups',names[0]), 'utf8'));
  const getFile = name => Buffer.from(backup.files.find(f => f.path === name).contentBase64, 'base64');
  const messages = JSON.parse(getFile('sessions/demo.json').toString()).messages.length;
  const restoredFile = path.join(dir,'check-copy.sqlite');
  await writeFile(restoredFile, getFile('state-timemachine.sqlite'));
  const db = new DatabaseSync(restoredFile, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').get().integrity_check;
    const saved = db.prepare('SELECT count(*) AS n FROM turn_checkpoints WHERE session_id = ?').get('demo').n;
    return { messages, integrity, live, saved };
  } finally { db.close(); }
});

check('B2', '会话写入失败后无未提交的检查点', { writeFailed: true, messages: 2, orphans: 0 }, async () => {
  const { turn, agent, store, read } = await setup();
  await turn('第一笔入账。');
  const realWrite = store.write.bind(store);
  store.write = async (file, ...rest) => {
    if (file.includes('sessions') && file.includes('demo')) throw Error('SYNTHETIC_WRITE_FAILURE');
    return realWrite(file, ...rest);
  };
  let writeFailed = false;
  try { await turn('第二笔入账。'); } catch (e) { writeFailed = e.message === 'SYNTHETIC_WRITE_FAILURE'; }
  store.write = realWrite;
  const s = await read();
  const { checkpoints } = await agent.listStateCheckpoints(sid);
  const missing = checkpoints.filter(c => c.messageId !== '__baseline__' && !s.messages.some(m => m.id === c.messageId));
  return { writeFailed, messages: s.messages.length, orphans: missing.length };
});

check('M1', '无关的回合计数脚本不能跳过扣款', { coins: 45, turns: 1, calls: ['preflight','writer','settle'] }, () => dual(true));

check('M2', '自动修订后的终稿不得漏答确认请求', [], async () => {
  const memory = pill();
  const { turn, read } = await setup({
    memory, settings: { narrativePipelineMode: 'self-heal' },
    answer: ({ task }) => task === 'heal' ? '林晚抬起头，窗外雨声骤然大了起来。'
      : '沈秋白冷笑道：“凝露丹还在陈舟手中。”林晚抬起头。'
  });
  await turn(onlyCheck);
  const final = (await read()).messages.at(-1);
  assert.doesNotMatch(final.content, /沈秋白|窗外雨声/);
  assert.equal(final.agreementIntegrity.finalRechecked, true);
  return inspectAgreementReply(final.content, memory, { content: onlyCheck }).issues.map(x => x.kind);
});

check('M3', '提及离场者并未授权其返场发言', ['departed-actor-speech'], async () => {
  const audit = auditDraftContinuity({
    userMessage: '沈秋白已经走了。他留下什么？',
    rawContent: '沈秋白冷笑道：“你竟敢说我走了！”',
    departedActors: ['沈秋白']
  });
  return audit.violations.map(v => v.kind);
});

check('M4', '服务器确认停止结算后不得提交普通回合', { aborted: true, committed: false, events: 0 }, async () => {
  const registry = new BackgroundStreamRegistry();
  let abortResponse;
  const { agent, read } = await setup({
    memory: wallet(50), settings: { narrativePipelineMode: 'dual' },
    answer: ({ task, request }) => {
      if (task === 'settle') {
        abortResponse = registry.abort('demo');
        request.signal.throwIfAborted();
      }
      return settlementAnswer({ task });
    }
  });
  const job = registry.startRun({
    ...sid,
    runner: hooks => agent.sendMessageStream({ ...sid, content: '我付五枚铜钱。', ...hooks })
  });
  for (let i = 0; i < 500 && job.status === 'running'; i++) await sleep(10);
  assert.notEqual(job.status, 'running');
  await agent.backgroundMaintenance.flush();
  const s = await read();
  return {
    aborted: abortResponse?.aborted === true,
    committed: s.messages.some(m => m.role === 'assistant' && !m.aborted),
    events: s.memory.eventLedger.length
  };
});

check('C1', '对照 · 全量重放编辑第二轮', { before: 15, coins: 5, events: 2, confirmed: 2 }, () => editSecond(false));

check('C2', '对照 · 全量重放切换首轮回复', { before: 18, messages: 4, coins: 15, confirmed: 2 }, () => changeEarlierSwipe(false));

check('R1', '后台重连期间停止应解除输入锁', { stopped: true, streaming: false }, async () => {
  const state = { chatStreaming: false };
  let markStarted;
  const started = new Promise(resolve => { markStarted = resolve; });
  const reconnect = createBackgroundStreamReconnectController({
    state,
    apiRequest: async url => url.includes('active') ? { active: true, runId: 'r1' } : { aborted: true },
    fetchImpl: (url, { signal }) => new Promise((resolve, reject) => {
      markStarted();
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
    setStreamingState: v => { state.chatStreaming = v; }
  });
  const p = reconnect.probeAndReconnect();
  await started;
  const stopped = (await reconnect.requestServerAbort()).aborted;
  await p;
  return { stopped, streaming: state.chatStreaming };
});

check('R2', '并发的新请求不能收到另一个任务的成功回复', false, async () => {
  const registry = new BackgroundStreamRegistry();
  let finish;
  const a = registry.startRun({ ...sid, kind: 'chat', runner: () => new Promise(resolve => { finish = resolve; }) });
  await tick();
  let b;
  try {
    b = registry.startRun({ ...sid, kind: 'continue', runner: () => 'replyB' });
  } catch (err) {
    if (!/BUSY|ACTIVE|CONFLICT|RUNNING|PROGRESS/i.test(String(err.code || err.message))) throw err;
  } finally { finish('replyA'); }
  await tick();
  return a === b && b?.status === 'done' && b?.result === 'replyA';
});

test('旧副导演仅走原有分镜路由，不擅自开启额外结算', async () => {
  const legacy = await setup({
    settings: { narrativePipelineMode: undefined, coDirectorPreflight: true, fastTaskProviderId: '' },
    routes: { suggest: 'fast' }, memory: wallet(50), answer: settlementAnswer
  });
  const { reply } = await legacy.turn('我付五枚铜钱。');
  assert.equal(reply.pipelineReport.mode, 'preflight');
  assert.equal(reply.pipelineReport.pureProseWriter, false);
  assert.deepEqual(legacy.calls.map(c => c.task + '/' + c.provider), ['preflight/fast', 'writer/writer']);
  assert.equal(coins(await legacy.read()), 50);
});

test('回溯预览后新增回合，旧修订号和未知模式均不可执行', async () => {
  const { turn, agent, cp, read } = await setup();
  const first = cp((await turn('第一笔入账。')).reply);
  const params = { ...sid, checkpointId: first.checkpointId };
  const { diff } = await agent.diffStateCheckpoint(params);
  await turn('第二笔入账。');
  await assert.rejects(agent.restoreStateCheckpoint({ ...params, expectedRevision: diff.storageRevision }), /CHECKPOINT_STALE_PREVIEW/);
  await assert.rejects(agent.restoreStateCheckpoint({ ...params, mode: 'invalid' }), /INVALID_CHECKPOINT_MODE/);
  assert.equal(coins(await read()), 15);
});

test('已更新的父子路径和别名不得被重复结算，未触及的变量仍可变更', async () => {
  const session = { memory: wallet(45) };
  const assistantMessage = { mvuPatches: [{ operations: [{ path: 'coins' }, { path: 'chat.variables.turns' }] }] };
  const result = await settleTurnStateWithFastBrain({
    session, assistantMessage, fastProvider: {},
    completeFn: async () => JSON.stringify({ mvuOperations: [
      { op: 'increment', path: 'chat:coins', value: -5 },
      { op: 'set', path: 'variables', value: 'bad' },
      { op: 'set', path: 'variables.turns.nested', value: 1 },
      { op: 'set', path: 'variables.day', value: 3 },
      { op: 'increment', path: 'chat.variables.day', value: 1 }
    ] })
  });
  assert.equal(result.mvuCount, 1);
  assert.deepEqual(session.memory.lightFrontendState.values.chat, { coins: 45, variables: { turns: 0, day: 3 } });
});

test('返场动作必须先于发言，提问和假设均不能触发返场', () => {
  const speech = '沈秋白说：“到了。”';
  const audit = rawContent => auditDraftContinuity({ rawContent, departedActors: ['沈秋白'] }).passed;
  for (const prefix of ['如果沈秋白赶到。', '她说：“沈秋白回来了。”', '沈秋白没有回来。', '沈秋白还没赶到。']) {
    assert.equal(audit(prefix + speech), false);
  }
  assert.equal(audit(speech + '沈秋白才赶到。'), false);
  assert.equal(audit('沈秋白冒雨赶到。' + speech), true);
});

test('自愈失败且无唯一账本答案时不提交草稿', async () => {
  const { turn, read, calls } = await setup({
    memory: pill(), settings: { narrativePipelineMode: 'self-heal' },
    answer: () => '沈秋白说道：“我有话说。”'
  });
  await assert.rejects(turn('林晚在做什么？'), /CONTINUITY_REPAIR_FAILED/);
  assert.deepEqual(calls.map(c => c.task), ['writer', 'heal']);
  assert.equal((await read()).messages.length, 0);
});

test('预审和自愈即使忽略取消信号并返回成功也不继续生成或提交', async () => {
  for (const stopAt of ['preflight', 'heal', 'settle']) {
    const controller = new AbortController();
    const { agent, read, calls } = await setup({
      memory: { ...wallet(), ...pill() }, settings: { narrativePipelineMode: 'dual' },
      answer: ({ task, request }) => {
        if (task === stopAt) {
          assert.ok(request.signal);
          controller.abort();
        }
        if (task === 'writer' && stopAt === 'heal') return '沈秋白说道：“你好。”';
        return settlementAnswer({ task });
      }
    });
    await assert.rejects(agent.sendMessageStream({ ...sid, content: '我望向门外。', signal: controller.signal, onToken: () => {} }), { name: 'AbortError' });
    assert.equal(calls.at(-1).task, stopAt);
    assert.equal((await read()).messages.length, 0);
  }
});

test('活跃会话第二次 POST 返回 409，过期的重连和停止请求不影响新任务', async () => {
  const agentService = {};
  const registry = getBackgroundStreamRegistry(agentService);
  let resolve;
  const job = registry.startRun({ ...sid, runner: () => new Promise(done => { resolve = done; }) });
  await tick();
  try {
    for (const send of [chatOperations.streamChat, chatOperations.streamContinue]) {
      await assert.rejects(send({ agentService, body: sid }), err => err.statusCode === 409 && err.code === 'CHAT_ALREADY_RUNNING');
    }
    await assert.rejects(chatOperations.attachActiveStream({ agentService, ...sid, runId: 'previous' }), /NO_ACTIVE_STREAM/);
    assert.equal(chatOperations.abortChat({ agentService, body: { ...sid, runId: 'previous' } }).aborted, false);
    assert.equal(job.abortController.signal.aborted, false);
  } finally {
    resolve('ok');
  }
});

test('图谱返回会话副本时，旧会话保存不会覆盖其他会话更新的 global 键', async () => {
  const { sessions, read } = await setup({ memory: wallet(5, { shared: 1, title: '旧称' }) });
  sessions.knowledgeGraphService = { synchronizeSession: s => structuredClone(s) };
  const first = await read();
  const other = await sessions.getSession('other');
  other.memory.lightFrontendState = makeMvu(0, { shared: 9 });
  await sessions.saveSession(other);
  first.memory.lightFrontendState.values.global.title = '新称';
  await sessions.saveSession(first);
  assert.deepEqual((await read()).memory.lightFrontendState.values.global, { shared: 9, title: '新称' });
});

test('JSON 已写入而 SQLite 提交失败，备份拒绝混合版本，重新打开时光机可按会话重建尾节点', async () => {
  const { turn, tm, agent, read, dir } = await setup();
  await turn('第一笔入账。');
  const sync = tm.syncSession.bind(tm);
  tm.syncSession = () => false;
  const second = await turn('第二笔入账。');
  assert.equal(second.session.checkpointError, 'CHECKPOINT_SYNC_FAILED');
  assert.equal(coins(await read()), 15);
  tm.syncSession = sync;
  const backups = new BackupService({ rootDir: dir });
  await assert.rejects(backups.createBackup(), /BACKUP_SESSION_REVISION_CHANGED/);
  const { checkpoints } = await agent.listStateCheckpoints(sid);
  assert.equal(checkpoints.find(c => c.messageId === second.reply.id).triggerKind, 'recovered');
  assert.equal(tm.needsReconciliation(await read()), false);
  await backups.createBackup();
});

test('旧孤立记录不可见，损坏的检查点不能截断历史', async () => {
  const { turn, agent, cp, tm, read, restore } = await setup();
  const first = cp((await turn('第一笔入账。')).reply);
  const last = cp((await turn('第二笔入账。')).reply);
  tm.database.prepare("UPDATE turn_checkpoints SET message_id = 'orphan' WHERE checkpoint_id = ?").run(last.checkpointId);
  tm.database.prepare("UPDATE turn_checkpoints SET state_json = 'broken' WHERE checkpoint_id = ?").run(first.checkpointId);
  assert.ok(!(await agent.listStateCheckpoints(sid)).checkpoints.some(c => c.messageId === 'orphan'));
  await assert.rejects(restore(first), /CHECKPOINT_MESSAGE_NOT_IN_BRANCH/);
  assert.equal((await read()).messages.length, 4);
});

test('生成进入不可撤回的写盘阶段后不再确认停止成功', async () => {
  const registry = new BackgroundStreamRegistry();
  let finish;
  const job = registry.startRun({ ...sid, runner: ({ onCommitStart }) => {
    onCommitStart();
    return new Promise(done => { finish = done; });
  } });
  await tick();
  try {
    assert.equal(registry.abort('demo', job.runId).aborted, false);
    assert.equal(job.abortController.signal.aborted, false);
  } finally {
    finish('committed');
  }
});

test('改用户输入和重新生成同一回合时，用户脚本与结算各生效一次', async () => {
  const { turn, agent, read } = await setup({
    config: { lightFrontend: { lifecycle: { events: { onUser: [{ op: 'increment', path: 'variables.turns', amount: 1 }] } } } },
    memory: wallet(50), settings: { narrativePipelineMode: 'dual' }, answer: settlementAnswer
  });
  const first = await turn('我付五枚铜钱。');
  await agent.regenerateAssistantMessage({ ...sid, messageId: first.reply.id });
  const walletAtTurn = { coins: 45, variables: { turns: 1 } };
  assert.deepEqual((await read()).memory.lightFrontendState.values.chat, walletAtTurn);
  await agent.editMessage({ ...sid, messageId: first.session.messages[0].id, content: '我递出五枚铜钱。' });
  assert.deepEqual((await read()).memory.lightFrontendState.values.chat, walletAtTurn);
});

test('玩家卡和场景卡均不指定卡名作答，独立 NPC 和导演模式仍可指定', () => {
  const prompt = (name, roleplayMode = 'dm', contentMode = 'character') => assemblePrompt({
    characterCard: { name, extensions: { local_roleplay_agent: { contentMode } } },
    persona: { enabled: true, name: '陈舟' }, targetSpeaker: name, messages: [],
    userMessage: '请核对物品。', memory: createDefaultMemory(), worldBook: [], promptModules: [],
    options: { roleplayMode, promptExecutionMode: 'enhanced' }
  }).messages.map(m => m.content).join('\n');
  assert.doesNotMatch(prompt('陈舟'), /本轮请由「陈舟」发言/);
  assert.match(prompt('陈舟'), /玩家是提问人/);
  assert.doesNotMatch(prompt('万里山河', 'dm', 'scenario-container'), /本轮请由「万里山河」发言/);
  assert.match(prompt('林晚'), /本轮请由「林晚」发言/);
  assert.match(prompt('陈舟', 'director'), /本轮请由「陈舟」发言/);
});

test('核对时不允许主角替自己回答，保留玩家亲口提出的问题和明确的导演授权', async () => {
  const answer = '<plot>【陈舟】「凝露丹还在我手中。」</plot>';
  const { turn, calls } = await setup({ memory: pill(), replies: [answer, '凝露丹仍由陈舟持有。'] });
  const { reply } = await turn(onlyCheck);
  assert.equal(calls.length, 2);
  assert.equal(reply.agreementIntegrity.issues[0].kind, 'player-answered-own-question');
  assert.equal(reply.content, '凝露丹仍由陈舟持有。');
  assert.ok(inspectAgreementReply('[陈舟]「物品是我的。」', pill(), '我问林晚，这是谁的东西？').issues.length);
  assert.deepEqual(inspectAgreementReply('【陈舟】「凝露丹还在我手里吗？」', pill(), onlyCheck).issues, []);
  assert.deepEqual(inspectAgreementReply(answer, pill(), onlyCheck, { roleplayMode: 'director' }).issues, []);
  const restated = '【陈舟】陈舟问了句：「这和上回见过的魂火，哪里不同。」林晚说：「颜色更暗。」';
  assert.deepEqual(inspectAgreementReply(restated, pill(), '我问林晚，这和上回见过的魂火哪里不同？').issues, []);
});

test('同笔酬劳如实归入收款方，计划收款与实际到账分开', () => {
  const user = '掌柜将十枚铜钱付给陈舟，我已收到。';
  const wrong = '十枚铜钱排在桌上，掌柜一枚枚点回袖里。';
  assert.equal(inspectAgreementReply(wrong, pill(), user).issues[0]?.kind, 'payment-direction-reversed');
  assert.equal(inspectAgreementReply(wrong, pill(), '掌柜将十枚铜钱付给陈舟，我已收妥这十枚。').issues[0]?.kind, 'payment-direction-reversed');
  assert.deepEqual(inspectAgreementReply('十枚铜钱从掌柜手中交到陈舟掌心。', pill(), user).issues, []);
  assert.deepEqual(inspectAgreementReply(wrong, pill(), '掌柜打算付十枚铜钱，还没给我。').issues, []);
});

test('付款推到手边与已收妥有别，修订后才结算同笔报酬一次', async () => {
  const user = '掌柜将十枚铜钱工钱付给陈舟，我已收妥这十枚铜钱。';
  const waiting = '掌柜取出十枚铜钱，推到陈舟手边。钱在案上停着。';
  const done = waiting + '陈舟把铜钱收进了衣袋。';
  assert.equal(inspectAgreementReply(waiting, pill(), user).issues[0]?.kind, 'payment-left-pending');
  assert.deepEqual(inspectAgreementReply(done, pill(), user).issues, []);
  for (const request of ['若掌柜将十枚铜钱付给陈舟，我已收到。', '掌柜将十枚铜钱付给陈舟，我已收到吗？',
    '掌柜将十枚铜钱付给陈舟，我已收到五枚。', '掌柜将十枚铜钱付给旁人，我已收到。']) {
    assert.deepEqual(inspectAgreementReply(waiting, pill(), request).issues, []);
  }
  const drafts = [waiting, done];
  const { turn, calls, read, cp } = await setup({
    memory: { ...wallet(20), ...pill() }, settings: { narrativePipelineMode: 'dual' },
    answer: ({ task }) => task === 'writer' ? drafts.shift() : task === 'preflight'
      ? settlementAnswer({ task }) : '{"mvuOperations":[{"op":"increment","path":"coins","value":10}]}'
  });
  const { reply } = await turn(user);
  assert.deepEqual(calls.map(c => c.task), ['preflight', 'writer', 'writer', 'settle']);
  assert.match(calls[1].joined, /陈舟已收下掌柜支付的十枚铜钱/);
  assert.match(calls[2].joined, /payment-left-pending/);
  assert.match(calls[3].joined, /陈舟把铜钱收进了衣袋/);
  assert.equal(reply.agreementIntegrity.repaired, true);
  assert.equal(coins(await read()), 30);
  assert.equal(cp(reply).state.memory.lightFrontendState.values.chat.coins, 30);
});

test('离场者被选作发言人仍须有返场证据，解析前发言人标签不能漏检', () => {
  const { departedActors } = buildDeterministicStageGuardrails({ session: { memory: pill() }, resolvedSpeaker: '沈秋白' });
  assert.ok(departedActors.includes('沈秋白'));
  assert.equal(auditDraftContinuity({ rawContent: '<plot>【沈秋白】「我在这里。」</plot>', departedActors }).passed, false);
  assert.equal(auditDraftContinuity({ rawContent: '<plot>【沈秋白】沈秋白推门而入。「我在这里。」</plot>', departedActors }).passed, true);
});

test('角色引用口信不重置已经响过的报时信号。对白和旁白都核对，另一天或另一种信号不误拦', () => {
  const prior = { id: 'one', role: 'assistant', content: '檐下更鼓刚刚敲过四声。' };
  const memory = { sceneContinuity: buildSceneContinuity({ messages: [prior] }) };
  assert.match(renderSceneContinuity(memory.sceneContinuity), /更鼓刚刚敲过四声/);
  const check = reply => inspectAgreementReply(reply, memory, '更鼓已经响过，如何理解他说的“等第四响”？').issues;
  assert.equal(check('更鼓却还没到第三响。')[0]?.kind, 'completed-signal-reversed');
  assert.equal(check('「第四响大约还有半个时辰。」')[0]?.kind, 'completed-signal-reversed');
  assert.equal(check('「四响大约在辰时前后，只剩小半个时辰。」')[0]?.kind, 'completed-signal-reversed');
  assert.equal(check('「四响不远了。」')[0]?.kind, 'completed-signal-reversed');
  assert.deepEqual(check('「第四响已经过去了。」'), []);
  assert.deepEqual(check('「第四响之后还剩半个时辰。」'), []);
  assert.deepEqual(check('铜钟还没到第二响。'), []);
  assert.deepEqual(check('第五响还没到。'), []);
  assert.deepEqual(check('下一轮更鼓还没到第三响。'), []);
  for (const content of ['等更鼓响过四声再走。', '她说：“更鼓响过四声。”', '如果更鼓响了四声，便出发。']) {
    assert.deepEqual(buildSceneContinuity({ messages: [{ ...prior, content }] }).signals, []);
  }
  for (const next of [{ ...prior, id: 'two', content: '翌日，客栈又开张了。' }, { ...prior, excluded: true }]) {
    const messages = next.excluded ? [next] : [prior, next];
    assert.deepEqual(buildSceneContinuity({ messages }).signals, []);
  }
});

test('回到报时之前的检查点后，已撤销的倒计时不再进下一轮请求', async () => {
  const { turn, calls, cp, restore, read } = await setup({ replies: ['风平浪静。', '巷外梆子响过三下。', '更夫还没来。'] });
  const first = cp((await turn('先坐一会儿。')).reply);
  await turn('听听街上的声音。');
  assert.equal((await read()).memory.sceneContinuity.signals[0].count, 3);
  await restore(first);
  await turn('什么时辰了？');
  assert.doesNotMatch(calls.at(-1).joined, /梆子响过三下/);
});

test('核对允许唯一短称，不混淆另一件同类物品或共享后缀的两件物品', async () => {
  const memory = pill();
  const item = { id: 'jade', name: '燕纹玉扣', owner: '陈舟', quantity: 1, location: '柜台上', holder: '' };
  memory.worldState.itemLedger.push(item);
  const question = '只核对燕纹玉扣在什么地方，归谁？';
  const reply = '「玉扣在柜台上，归你所有。」';
  const check = answer => inspectAgreementReply(answer, memory, question).issues.map(row => row.kind);
  assert.deepEqual(check(reply), []);
  assert.ok(check('「另一枚云纹玉扣在柜台。」').includes('confirmation-unanswered'));
  assert.ok(check('「玉扣匣很贵。」').includes('confirmation-unanswered'));
  const { turn, calls } = await setup({ memory, replies: [reply] });
  assert.equal((await turn(question)).reply.agreementIntegrity.repaired, false);
  assert.equal(calls.length, 1);
  memory.worldState.itemLedger.push({ ...item, id: 'other', name: '云纹玉扣' });
  assert.ok(check(reply).includes('confirmation-unanswered'));
  assert.deepEqual(check('「燕纹玉扣在柜台上。」'), []);
  const fan = { ...item, name: '水墨折扇', id: 'fan' };
  memory.worldState.itemLedger.push(fan);
  const fanReply = () => inspectAgreementReply('「扇子此刻搁在木桌上。」', memory, '只核对水墨折扇放在哪里。');
  assert.deepEqual(fanReply().issues, []);
  memory.worldState.itemLedger.push({ ...fan, name: '团扇', id: 'other-fan' });
  assert.equal(fanReply().issues[0]?.kind, 'confirmation-unanswered');
});

function indoorScene() {
  const memory = pill();
  const location = '北市药铺';
  memory.worldState.location.current = location;
  memory.worldState.characters.push({ name: '林晚', location, status: '在场' });
  memory.worldStateBaseline = structuredClone(memory.worldState);
  memory.simulation = { actors: [
    { id: 'local', name: '林晚', location, status: 'background-active' },
    { id: 'away', name: '沈秋白', location: '城外渡口', status: '已离场' }
  ] };
  return ensureSimulationMemory(memory);
}

test('从临街的门边到药柜前仍在同一场景，核对离场者时不能让剩下的同伴消失', async () => {
  const { turn, read, calls, cp } = await setup({
    memory: indoorScene(),
    replies: ['林晚转身绕过药案，走到铺子临街的那扇半掩门边，侧耳听了听。', '林晚走到靠墙那格药柜前，抽开了匣子。',
      '沈秋白已经走了，铺中只剩陈舟一个。', '沈秋白已经离开，屋里只有陈舟和林晚。']
  });
  for (const text of ['听听外头。', '找找药材。']) {
    const { reply } = await turn(text);
    const committed = (await read()).memory;
    assert.equal(actorScenePresence(committed, '林晚'), 'present');
    assert.equal(actorScenePresence(cp(reply).state.memory, '林晚'), 'present');
    assert.equal(actorScenePresence(committed, '沈秋白'), 'absent');
    assert.ok(reply.turnFrame.scene.presentActors.includes('林晚'));
  }
  const { reply } = await turn('只核对沈秋白还在不在屋里。');
  assert.equal(calls.length, 4);
  assert.match(calls[2].joined, /当前仍在场：林晚/);
  assert.equal(reply.agreementIntegrity.issues[0].kind, 'unexpected-solitude');
  assert.match(reply.content, /陈舟和林晚/);
});

test('门外、城门及明确跨出店门仍是离场，未知位置不推断同伴', async () => {
  for (const text of ['林晚走到街对面的店门边。', '林晚走到城门边。', '林晚走到临街门边，林晚随即跨出店门。']) {
    const { turn, read } = await setup({ memory: indoorScene(), replies: [text] });
    await turn('然后呢？');
    assert.equal(actorScenePresence((await read()).memory, '林晚'), 'absent', text);
  }
  const scene = indoorScene();
  const who = '只核对沈秋白还在不在。';
  assert.deepEqual(inspectAgreementReply('那时铺中只剩陈舟一个。', scene, who).issues, []);
  assert.deepEqual(inspectAgreementReply('「屋里只剩陈舟一人。」', scene, who).issues, []);
  scene.simulation.actors.find(a => a.name === '林晚').location = '未知';
  assert.deepEqual(inspectAgreementReply('铺中只剩陈舟一个。', scene, who).issues, []);
});

test('门窗定语顺序及破折号后的否定不制造离场，同句真正走出仍离场', async () => {
  for (const [content, expected] of [
    ['林晚先把手擦了擦。她绕过药柜，走到那扇半掩的临街门边——不是出门，只是侧身贴着门框。', 'present'],
    ['林晚走到那扇半开的临巷窗边，并非外出，只是看了看。', 'present'],
    ['林晚走到窗边望了一眼街面，风吹过石阶。', 'present'],
    ['林晚走到门边侧耳听了一下巷里的脚步声。', 'present'],
    ['林晚走到门边——林晚跨出店门。', 'absent'],
    ['林晚走到另一家店的临街门边。', 'absent']
  ]) {
    const { turn, cp, read } = await setup({ memory: indoorScene(), replies: [content] });
    const { reply } = await turn('我想知道门外发生了什么。');
    assert.equal(actorScenePresence((await read()).memory, '林晚'), expected, content);
    assert.equal(actorScenePresence(cp(reply).state.memory, '林晚'), expected, content);
  }
});

test('时空栏细化同一场所不让同伴消失，另一地区、不同具体方位及明确离开不合并', async () => {
  const memory = indoorScene();
  memory.worldState.location.current = '青云宗茶棚';
  memory.worldStateBaseline = structuredClone(memory.worldState);
  const actor = memory.simulation.actors.find(a => a.name === '林晚');
  actor.location = '青云宗茶棚';
  const next = ['青云宗 - 山门茶棚', '青云宗山门外 — 茶棚柜台前', '青云宗·山门石阶茶棚',
    '青云宗 - 山门茶棚柜侧', '青云宗·山门茶棚内靠窗木桌旁', '青云宗山门茶棚·炉边', '青云宗山门茶棚里的矮柜前',
    '青云宗山门茶棚，门板前', '青云宗山门茶棚（门框旁）', '青云宗山门茶棚：柜台一侧'];
  const { turn, read, cp } = await setup({ memory, replies: next.map(place => '<time>\n地界方位：' + place + '\n</time>\n林晚端起茶盏。') });
  for (const place of next) {
    const { reply } = await turn('看看她在做什么。');
    assert.equal((await read()).memory.worldState.location.current, place);
    assert.equal(actorScenePresence(cp(reply).state.memory, '林晚'), 'present');
    assert.ok(reply.turnFrame.scene.presentActors.includes('林晚'));
  }
  for (const place of ['清风宗 - 山门茶棚', '青云宗 - 山门药铺', '青云宗 - 茶棚门外', '青云宗山门茶棚对面', '青云宗山门茶棚后院', '青云宗山门茶棚外侧', '青云宗山门茶棚隔壁茶馆']) {
    assert.equal(actorScenePresence(memory, '林晚', place), 'absent');
  }
  assert.equal(actorScenePresence(memory, '林晚', '青云宗山门茶棚，青铜水漏旁'), 'unknown');
  for (const elsewhere of ['门外路旁', '对面药铺旁', '后院石灯旁', '隔壁店内', '门板前走出门外']) {
    assert.equal(actorScenePresence(memory, '林晚', '青云宗山门茶棚，' + elsewhere), 'absent');
  }
  actor.location = '青云宗山门外茶棚';
  assert.equal(actorScenePresence(memory, '林晚', '青云宗山门内茶棚'), 'absent');
  actor.status = '已离场';
  assert.equal(actorScenePresence(memory, '林晚', '青云宗茶棚'), 'absent');
});

test('辅助事实仅恢复可完整解析且字段不冲突的两段，原始 JSON 严格校验仍然拒绝原文', async () => {
  const raw = '{"worldState":{"flags":{"door":"开"}},"resourceLedger":[{"title":"茶钱"}]},"memoryCards":[{"title":"茶钱","content":"掌柜收下茶钱。"}],"worldBook":[]}';
  assert.throws(() => parseFactExtractionResult(raw, { strict: true }), /INVALID_JSON/);
  const clean = prepareExtractedFacts(raw);
  assert.equal(clean.repaired, true);
  const recovered = parseFactExtractionResult(clean.content, { strict: true });
  assert.equal(recovered.worldState.resourceLedger[0].title, '茶钱');
  assert.equal(recovered.memoryCards[0].title, '茶钱');
  assert.equal(prepareExtractedFacts(clean.content).repaired, false);
  for (const text of ['{"worldState":', '{"worldState":{}} {"memoryCards":[]}', '{"worldState":{}},"worldBook":{}}',
    '{"worldState":{},"untrusted":[] },"worldBook":[]}', '{"worldState":{"resourceLedger":[]},"resourceLedger":[]},"memoryCards":[]}',
    '{"worldState":{}},"memoryCards":[', raw + ' 后记']) {
    assert.throws(() => prepareExtractedFacts(text), /FACT_OUTPUT_INVALID/);
  }
  const { agent, read } = await setup({ replies: [raw] });
  const session = await read();
  session.messages = [{ id: 'u', role: 'user', content: '交付茶钱。' }, { id: 'a', role: 'assistant', content: '掌柜收下茶钱。' }];
  const before = structuredClone(session.memory.worldState);
  await agent.tryExtractFacts({ session, provider: { id: 'test', model: 'fixture' } });
  assert.equal(session.memory.lastFactExtractionError, '');
  assert.equal(session.memory.lastFactExtractionRepaired, true);
  assert.equal(session.memory.pendingWorldStateExtraction.patch.resourceLedger[0].title, '茶钱');
  assert.deepEqual(session.memory.worldState, before);
});

test('时辰栏和本幕景物冲突时重审，允许转场、引语、过去和自定义历法', async () => {
  const header = '<time>\n时辰节令：春·巳时将尽\n</time>\n';
  const problem = '窗纸上映着午后的光。';
  const check = (content, memory = {}) => inspectAgreementReply(header + content, memory, '我打量四周。').issues;
  assert.equal(check(problem)[0]?.kind, 'inconsistent-scene-time');
  for (const line of ['「午后的光从这窗子进来。」', '昨日午后的阳光很好。', '她想起午后的光。', '一直等到午后。' + problem,
    '<time>\n时辰节令：申时\n</time>' + problem, '光线仿佛午后的阳光。', '<npc_thought>' + problem + '</npc_thought>']) {
    assert.deepEqual(check(line), []);
  }
  assert.deepEqual(check(problem, { simulation: { systems: { calendar: { profile: { periods: [{}] } } } } }), []);
  const ok = header + '上午的日光透过窗纸。';
  const { turn, read, calls } = await setup({ replies: [header + problem, ok] });
  await turn('我打量四周。');
  assert.equal(calls.length, 2);
  assert.match(calls[1].joined, /inconsistent-scene-time/);
  const reply = (await read()).messages.at(-1);
  assert.match(reply.content, /上午的日光/);
  assert.doesNotMatch(reply.content, /午后的光/);
  assert.equal(reply.turnFrame.scene.time, '春·巳时将尽');
});

test('柜台是同一商铺的内部位置，不能合并两间店或让已离场者重新出现', () => {
  const memory = indoorScene();
  assert.equal(actorScenePresence(memory, '林晚', '北市药铺柜台'), 'present');
  assert.equal(actorScenePresence(memory, '林晚', '南市药铺柜台'), 'absent');
  memory.simulation.actors.find(a => a.name === '林晚').status = 'departed';
  assert.equal(actorScenePresence(memory, '林晚', '北市药铺柜台'), 'absent');
});

const datedScene = (year, place = '青云宗山门茶棚', plane = '九州') =>
  '<time>\n历法纪年：道元历' + year + '\n时辰节令：辰时初\n当前位面：' + plane + '\n地界方位：' + place + '\n</time>\n茶香漫开。';

test('时空栏按上一条有效正文核对纪年，旁评可在前，跳时或不同位面不拦', () => {
  const previous = { role: 'assistant', content: '<ri_tucao>题外话</ri_tucao>\n' + datedScene('三千一百二十七年·春') };
  const other = { role: 'assistant', content: datedScene('两千七百四十一载', '青云宗 - 山门茶棚') };
  const memory = { sceneContinuity: buildSceneContinuity({ messages: [previous, { ...other, excluded: true }, { ...other, aborted: true }] }) };
  const check = (content, user = '听她说话。') => inspectAgreementReply(content, memory, user).issues;
  assert.match(renderSceneContinuity(memory.sceneContinuity), /上一幕纪年为道元历三千一百二十七年/);
  assert.equal(check(other.content)[0]?.kind, 'inconsistent-scene-year');
  assert.deepEqual(check(other.content, '穿越回过去。'), []);
  assert.deepEqual(check(other.content, '一百年后再来。'), []);
  assert.deepEqual(check(other.content + '数年过去了。'), []);
  assert.deepEqual(check(datedScene('二千年', '青云宗山门茶棚', '仙界')), []);
  assert.deepEqual(check(datedScene('二千年', '清风镇茶棚')), []);
  assert.deepEqual(check(datedScene('三千一百二十七载')), []);
  assert.deepEqual(check('她读起旧书。' + other.content), []);
  assert.deepEqual(check(datedScene('二千年') + previous.content), []);
  memory.sceneContinuity = buildSceneContinuity({ messages: [{ ...previous, content: datedScene('二〇二六年') }] });
  assert.deepEqual(check(datedScene('2026年')), []);
  assert.equal(check(datedScene('2027年'))[0]?.kind, 'inconsistent-scene-year');
  memory.sceneContinuity = buildSceneContinuity({ messages: [previous, { role: 'assistant', content: '换了一幕。' }] });
  assert.deepEqual(check(other.content), []);
});

test('同时细化到柜侧也不漏检无依据的纪年变化', () => {
  const messages = [{ role: 'assistant', content: datedScene('三千零六年', '青云宗茶棚') }];
  const memory = { sceneContinuity: buildSceneContinuity({ messages }) };
  const next = datedScene('四千年', '青云宗 - 山门茶棚柜侧');
  assert.equal(inspectAgreementReply(next, memory, '看看纸包上的印。').issues[0]?.kind, 'inconsistent-scene-year');
});

test('真正的纪年变动可随回溯撤销，错误的新年份只纠正一次再入库', async () => {
  const first = datedScene('三千一百二十七年'), changed = datedScene('两千七百四十一载');
  const { turn, read, calls, cp, restore } = await setup({ replies: [first, changed, changed, first] });
  const point = cp((await turn('我在茶棚里坐下。')).reply);
  await turn('时光倒流，回到过去。');
  assert.equal((await read()).memory.sceneContinuity.date.label, '道元历两千七百四十一载');
  await restore(point);
  const { reply } = await turn('我闻了闻茶香。');
  assert.equal(calls.length, 4);
  assert.match(calls[2].joined, /上一幕纪年为道元历三千一百二十七年/);
  assert.doesNotMatch(calls[2].joined, /两千七百四十一/);
  assert.match(calls[3].joined, /inconsistent-scene-year/);
  assert.equal(reply.agreementIntegrity.repaired, true);
  assert.match(reply.content, /三千一百二十七年/);
  assert.equal((await read()).memory.sceneContinuity.date.label, '道元历三千一百二十七年');
});

test('完整时空栏是正文标签的同级节点时保留，不能提取草稿和引语内的示例', () => {
  const header = datedScene('三百年').split('\n茶香')[0];
  const scene = '<content>【林晚】茶凉了。</content>';
  const raw = '<thinking>示例</thinking><ri_tucao>日</ri_tucao><yue_tucao>月</yue_tucao>' + header + '\n' + scene;
  const parsed = parseRoleplayResponse(raw);
  assert.equal(parsed.content, header + '\n\n茶凉了。');
  assert.equal(parsed.speaker, '林晚');
  for (const s of ['<thinking>' + header + '</thinking>' + scene, '例子：' + header + scene, scene + header,
    '<thinking>' + header + scene, '<time>历法纪年：道元历七年<analysis>不可见</analysis></time>' + scene]) {
    assert.doesNotMatch(parseRoleplayResponse(s).content, /道元历|不可见/);
  }
  const nested = parseRoleplayResponse(header + '<content>' + header + '\n正文。</content>');
  assert.equal(nested.content.match(/<time>/gu)?.length, 1);
});

test('同级时空栏进入历史，山门茶棚细化为山门石阶茶棚时仍核对纪年', async () => {
  const scene = (year, place, plane) => '<thinking>略</thinking>\n' +
    datedScene(year, place, plane).replace('茶香漫开。', '<content>林晚端起茶盏。</content>');
  const first = scene('三千七百载', '青云宗山门-茶棚', '修真界·青云宗山门');
  const other = scene('两千零三十七载', '青云宗 - 山门石阶茶棚', '九州');
  const { turn, read, calls } = await setup({ replies: [first, other, other.replace('两千零三十七载', '三千七百载')] });
  await turn('看看林晚。');
  await turn('我请她谈一谈茶香。');
  assert.equal(calls.length, 3);
  assert.match(calls[2].joined, /inconsistent-scene-year/);
  assert.equal((await read()).memory.sceneContinuity.date.label, '道元历三千七百载');
});

test('末尾不动玉牌不应把铜镜的落点算给玉牌，模型显式动作仍须通过同一证据检查', () => {
  const memory = indoorScene();
  const item = { id: 'jade', name: '青玉牌', quantity: 1, owner: '陈舟', holder: '', location: '木桌上' };
  memory.worldState.itemLedger = [item];
  const context = line => ({ userMessage: { id: 'u', content: '我在旁边看着。' }, assistantMessage: { id: 'a', content: line + '。' } });
  for (const quote of ['林晚只在玉牌上留下一道亮光，然后拈出一面旧铜镜，镜面朝上斜搁在桌沿，不动玉牌分毫',
    '林晚把铜镜搁在桌沿，不动青玉牌', '林晚看了看玉牌，取出一支笔，轻轻放在桌沿']) {
    const scene = context(quote);
    const forged = { type: 'item.move', itemId: item.id, quantity: 1, actor: '林晚', holder: '', location: '桌沿', evidence: { source: 'assistant', quote } };
    assert.throws(() => applyGroundedLedgerAction(memory, forged, scene), /LEDGER_ITEM_NOT_GROUNDED/);
    assert.ok(!groundTurnLedgerEnvelope(memory, null, scene)?.actions.some(a => a.type === 'item.move'), quote);
    assert.equal(initialItemLedger(memory)[0].location, '木桌上');
  }
  const actual = groundTurnLedgerEnvelope(memory, null, context('林晚拿起玉牌，轻轻搁在柜台上，不碰铜镜'));
  assert.equal(actual.actions.find(a => a.type === 'item.move')?.location, '柜台');
});

test('先放玉牌再用另一件道具观察，物品历史只增加玩家实际完成的一次放置', async () => {
  const memory = indoorScene();
  memory.worldState.protagonist.inventory = ['青玉牌'];
  memory.worldState.itemLedger = [{ id: 'jade', name: '青玉牌', quantity: 1, owner: '陈舟', holder: '陈舟', location: '随身' }];
  memory.worldStateBaseline = structuredClone(memory.worldState);
  const { turn, read, cp } = await setup({ memory, replies: [
    '玉牌落在木桌上。林晚看着玉牌，拈出一面铜镜，斜搁在桌沿，不动玉牌分毫。',
    '「青玉牌就搁在木桌上，归陈舟。」'
  ] });
  const { reply } = await turn('陈舟把青玉牌放在木桌上，请林晚只看。');
  const saved = cp(reply).state.memory;
  assert.deepEqual(groundedItemHistory(saved).events.map(e => e.to), ['木桌上']);
  await turn('核对青玉牌在哪里。');
  assert.equal(initialItemLedger((await read()).memory)[0].location, '木桌上');
});
