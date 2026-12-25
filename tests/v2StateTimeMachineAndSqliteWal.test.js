import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { JsonStore } from '../server/lib/jsonStore.js';
import { SQLiteStateTimeMachine } from '../server/storage/sqliteStateTimeMachine.js';
import { SessionService } from '../server/services/sessionService.js';
import { AgentService } from '../server/services/agentService.js';
import { ConfigService } from '../server/config/configService.js';
import { BackupService } from '../server/services/backupService.js';
import { createStateTimeMachineController } from '../public/modules/stateTimeMachineUi.js';

function makeTempRoot(prefix = 'lingshu-tm-') {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

function createMockProvider(replies = []) {
  let index = 0;
  return {
    async complete() {
      const content = replies[Math.min(index, replies.length - 1)] || '故事继续推进。';
      index += 1;
      return { content, usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 } };
    },
    async stream({ onToken }) {
      const content = replies[Math.min(index, replies.length - 1)] || '故事继续推进。';
      index += 1;
      if (onToken) await onToken(content);
      return { content, usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 } };
    }
  };
}

function createFakeDom() {
  const listeners = new Map();
  const makeNode = (tag) => {
    const attrs = new Map();
    const classes = new Set();
    const nodeListeners = new Map();
    const node = {
      tagName: String(tag || 'div').toUpperCase(),
      className: '',
      textContent: '',
      hidden: false,
      disabled: false,
      type: '',
      children: [],
      classList: {
        add: (...names) => names.forEach((n) => classes.add(n)),
        remove: (...names) => names.forEach((n) => classes.delete(n)),
        contains: (name) => classes.has(name),
        toggle: (name, force) => {
          const on = force === undefined ? !classes.has(name) : Boolean(force);
          if (on) classes.add(name); else classes.delete(name);
          return on;
        }
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k),
      append: (...items) => {
        items.forEach((item) => {
          if (item) node.children.push(item);
        });
      },
      replaceChildren: (...items) => {
        node.children = items.filter(Boolean);
      },
      addEventListener: (event, fn) => {
        if (!nodeListeners.has(event)) nodeListeners.set(event, []);
        nodeListeners.get(event).push(fn);
      },
      dispatchEvent: (event) => {
        const list = nodeListeners.get(event?.type) || [];
        list.forEach((fn) => fn(event));
      },
      click: () => {
        const list = nodeListeners.get('click') || [];
        list.forEach((fn) => fn({ target: node, stopPropagation() {} }));
      },
      querySelector: (selector) => {
        const attrMatch = selector.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
        const walk = (curr) => {
          for (const child of curr.children || []) {
            if (attrMatch) {
              const val = child.getAttribute?.(attrMatch[1]);
              if (val !== undefined && (attrMatch[2] === undefined || val === attrMatch[2])) {
                return child;
              }
            }
            const found = walk(child);
            if (found) return found;
          }
          return null;
        };
        return walk(node);
      }
    };
    Object.defineProperty(node, 'innerText', { get: () => collectText(node) });
    return node;
  };
  const collectText = (n) => [n.textContent || '', ...(n.children || []).map(collectText)].join(' ');
  const body = makeNode('body');
  return {
    body,
    createElement: (tag) => makeNode(tag),
    addEventListener: (event, fn) => {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
    }
  };
}

test('SQLiteStateTimeMachine runs in WAL mode and coordinates cleanly with BackupService', async () => {
  const rootDir = await makeTempRoot('lingshu-wal-backup-');
  let tm;
  try {
    const dbPath = path.join(rootDir, 'data', 'state-timemachine.sqlite');
    tm = new SQLiteStateTimeMachine({ filePath: dbPath });
    assert.equal(tm.getJournalMode(), 'wal');

    const store = new JsonStore(path.join(rootDir, 'data'));
    const sessionService = new SessionService(store, { stateTimeMachine: tm });
    const session = await sessionService.createSessionWithConfig({
      id: 'wal-demo',
      title: 'WAL 测试卷',
      config: {}
    });
    session.memory.lightFrontendState = { variables: { 银两: 500 } };
    session.messages.push({ id: 'm1', role: 'assistant', content: '青石镇雨夜初启。', activeSwipeIndex: 0 });
    await sessionService.saveSession(session);
    tm.recordCheckpoint({ session, message: session.messages[0], triggerKind: 'turn-commit' });

    let walCheckpointed = 0;
    let closedCount = 0;
    let reopenedCount = 0;
    const backupService = new BackupService({
      rootDir,
      onBeforeBackup: () => {
        walCheckpointed += 1;
        tm.checkpointWal();
      },
      onBeforeRestore: () => {
        closedCount += 1;
        tm.close();
      },
      onAfterRestore: () => {
        reopenedCount += 1;
        tm.reopen();
      }
    });

    const backup = await backupService.createBackup({ reason: 'wal-test' });
    assert.equal(walCheckpointed, 1);

    const backupRaw = JSON.parse(await readFile(path.join(rootDir, 'backups', `${backup.id}.json`), 'utf8'));
    const backedPaths = backupRaw.files.map((f) => f.path);
    assert.ok(backedPaths.includes('state-timemachine.sqlite'), 'main sqlite file should be backed up');
    assert.ok(!backedPaths.some((p) => p.endsWith('-wal') || p.endsWith('-shm')), 'transient wal/shm files must be excluded');

    await backupService.restoreBackup(backup.id);
    assert.equal(closedCount, 1);
    assert.equal(reopenedCount, 1);
    assert.equal(tm.getJournalMode(), 'wal');
    const cps = tm.listCheckpoints('wal-demo');
    assert.ok(cps.length >= 1);
  } finally {
    tm?.close();
    await rm(rootDir, { recursive: true, force: true });
  }
});

test('AgentService rewind, edit truncate, regenerate and swipe restore exact MVU/promises/worldState/clock', async () => {
  const rootDir = await makeTempRoot('lingshu-tm-agent-');
  const tm = new SQLiteStateTimeMachine({ filePath: path.join(rootDir, 'data', 'state-timemachine.sqlite') });
  try {
    const store = new JsonStore(path.join(rootDir, 'data'));
    const configService = new ConfigService(store);
    await writeFile(
      path.join(rootDir, 'data', 'config', 'providers.local.json'),
      JSON.stringify({
        activeProviderId: 'mock',
        providers: [{ id: 'mock', name: 'Mock', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:9999/v1', model: 'mock-1' }]
      }),
      'utf8'
    ).catch(async () => {
      await store.write('config/providers.local.json', {
        activeProviderId: 'mock',
        providers: [{ id: 'mock', name: 'Mock', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:9999/v1', model: 'mock-1' }]
      });
    });

    const sessionService = new SessionService(store, { stateTimeMachine: tm });
    const providerClient = createMockProvider([
      '新分支一：在青石镇茶馆里按兵不动，银两分文未少。',
      '编辑重推：你转身踏入东市暗巷，仍怀揣五百两银票。'
    ]);
    const agentService = new AgentService({
      configService,
      sessionService,
      providerClient,
      stateTimeMachine: tm
    });

    const session = await sessionService.createSessionWithConfig({
      id: 'tm-session',
      title: '时光回溯测试',
      config: { characterCard: { name: '林晚' } }
    });

    // Turn 1: 银两 500, 地点 青石镇, 伏笔 open, 时钟 第1日 08:00
    session.messages.push(
      { id: 'u1', role: 'user', content: '走进青石镇早市' },
      { id: 'a1', role: 'assistant', content: '晨雾缭绕青石镇，你怀揣五百两银票。', swipes: ['晨雾缭绕青石镇，你怀揣五百两银票。'], activeSwipeIndex: 0 }
    );
    session.memory.lightFrontendState = { variables: { 银两: 500, 好感度: 30 } };
    session.memory.worldState = {
      currentLocation: '青石镇',
      items: [{ name: '粗布包袱', holder: '主角' }],
      characters: [{ name: '林晚', location: '青石镇', status: '平静' }]
    };
    session.memory.simulation = { clock: { day: 1, hour: 8, minute: 0, label: '第1日 08:00' } };
    session.authoring = { promises: [{ id: 'p-sword', title: '青铜古剑之约', status: 'open' }], decisions: [] };
    await sessionService.saveSession(session);
    tm.recordCheckpoint({ session, message: session.messages[1], triggerKind: 'turn-commit' });

    // Turn 2: 银两 120, 地点 葬仙坡, 伏笔 fulfilled, 时钟 第2日 21:30, 新增残破玉符
    session.messages.push(
      { id: 'u2', role: 'user', content: '买下残图并赶往葬仙坡' },
      { id: 'a2', role: 'assistant', content: '你耗费三百八十两购得残图，夜抵葬仙坡兑现古剑之约。', swipes: ['你耗费三百八十两购得残图，夜抵葬仙坡兑现古剑之约。'], activeSwipeIndex: 0 }
    );
    session.memory.lightFrontendState = { variables: { 银两: 120, 好感度: 75 } };
    session.memory.worldState = {
      currentLocation: '葬仙坡',
      items: [
        { name: '粗布包袱', holder: '主角' },
        { name: '残破玉符', holder: '主角' }
      ],
      characters: [{ name: '林晚', location: '葬仙坡', status: '戒备' }]
    };
    session.memory.simulation = { clock: { day: 2, hour: 21, minute: 30, label: '第2日 21:30' } };
    session.authoring = { promises: [{ id: 'p-sword', title: '青铜古剑之约', status: 'fulfilled' }], decisions: [] };
    await sessionService.saveSession(session);
    tm.recordCheckpoint({ session, message: session.messages[3], triggerKind: 'turn-commit' });

    // Diff at a1 should report every state rollback accurately
    const { checkpoints } = await agentService.listStateCheckpoints({ sessionId: 'tm-session' });
    const cpA1 = checkpoints.find((c) => c.messageId === 'a1');
    assert.ok(cpA1);
    const { diff } = await agentService.diffStateCheckpoint({ sessionId: 'tm-session', checkpointId: cpA1.checkpointId });
    assert.equal(diff.droppedFloors, 2);
    assert.equal(diff.locationDiff.changed, true);
    assert.equal(diff.locationDiff.target, '青石镇');
    assert.equal(diff.clockDiff.target, '第1日 08:00');
    assert.ok(diff.mvuDiffs.some((d) => d.key === '银两' && d.currentValue === '120' && d.targetValue === '500'));
    assert.ok(diff.promiseDiffs.some((d) => d.title === '青铜古剑之约' && d.currentStatus === 'fulfilled' && d.targetStatus === 'open'));
    assert.ok(diff.itemDiffs.some((d) => d.name === '残破玉符' && d.kind === 'removed'));

    // Rewind to a1 must restore ALL state cleanly
    const rewound = await agentService.restoreStateCheckpoint({
      sessionId: 'tm-session',
      checkpointId: cpA1.checkpointId,
      mode: 'rewind'
    });
    assert.equal(rewound.session.messages.length, 2);
    assert.equal(rewound.session.memory.lightFrontendState.variables.银两, 500);
    assert.equal(rewound.session.memory.worldState.currentLocation, '青石镇');
    assert.equal(rewound.session.memory.simulation.clock.label, '第1日 08:00');
    assert.equal(rewound.session.authoring.promises[0].status, 'open');
    assert.equal(rewound.session.memory.worldState.items.length, 1);

    // Independent swipe states on a1: swipe 0 = 500, swipe 1 = 250
    const sAfterRewind = await sessionService.getSession('tm-session');
    const a1 = sAfterRewind.messages[1];
    a1.swipes.push('分支二：你顺手施舍了乞丐二百五十两。');
    a1.activeSwipeIndex = 1;
    a1.content = a1.swipes[1];
    sAfterRewind.memory.lightFrontendState = { variables: { 银两: 250, 好感度: 55 } };
    await sessionService.saveSession(sAfterRewind);
    tm.recordCheckpoint({ session: sAfterRewind, message: a1, swipeIndex: 1, triggerKind: 'regenerate-swipe' });

    const backToSwipe0 = await agentService.switchMessageSwipe({ sessionId: 'tm-session', messageId: 'a1', swipeIndex: 0 });
    assert.equal(backToSwipe0.session.memory.lightFrontendState.variables.银两, 500);
    const backToSwipe1 = await agentService.switchMessageSwipe({ sessionId: 'tm-session', messageId: 'a1', swipeIndex: 1 });
    assert.equal(backToSwipe1.session.memory.lightFrontendState.variables.银两, 250);

    // Fork mode leaves current branch intact and switches to isolated branch
    const forked = await agentService.restoreStateCheckpoint({
      sessionId: 'tm-session',
      checkpointId: cpA1.checkpointId,
      mode: 'fork',
      branchLabel: '平行线·早市'
    });
    assert.equal(forked.mode, 'fork');
    assert.ok(forked.branchId && forked.branchId !== 'root');
    assert.equal(forked.session.memory.lightFrontendState.variables.银两, 500);
  } finally {
    tm.close();
    await rm(rootDir, { recursive: true, force: true });
  }
});

test('HTTP checkpoint routes serve list, diff and restore end-to-end', async () => {
  const rootDir = await makeTempRoot('lingshu-tm-http-');
  const app = createApp({ rootDir, providerClient: createMockProvider(['OK']) });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const reqJson = async (pathname, { method = 'GET', body } = {}) => {
    const res = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: {
        'content-type': 'application/json',
        origin: baseUrl,
        host: `127.0.0.1:${port}`
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    return { status: res.status, data: await res.json() };
  };

  try {
    const created = await reqJson('/api/sessions', { method: 'POST', body: { title: 'API 时光机测试' } });
    assert.equal(created.status, 200);
    const sid = created.data.session.id;

    const listRes = await reqJson(`/api/sessions/${encodeURIComponent(sid)}/checkpoints`);
    assert.equal(listRes.status, 200);
    assert.equal(listRes.data.journalMode, 'wal');
    assert.ok(Array.isArray(listRes.data.checkpoints));
    assert.ok(listRes.data.checkpoints.length >= 1, 'initial baseline checkpoint should be auto-recorded');

    const cpId = listRes.data.checkpoints[0].checkpointId;
    const diffRes = await reqJson(`/api/sessions/${encodeURIComponent(sid)}/checkpoints/${encodeURIComponent(cpId)}/diff`);
    assert.equal(diffRes.status, 200);
    assert.equal(diffRes.data.diff.droppedFloors, 0);

    const restoreRes = await reqJson(`/api/sessions/${encodeURIComponent(sid)}/checkpoints/${encodeURIComponent(cpId)}/restore`, {
      method: 'POST',
      body: { mode: 'rewind' }
    });
    assert.equal(restoreRes.status, 200);
    assert.equal(restoreRes.data.mode, 'rewind');

    const missingRes = await reqJson(`/api/sessions/${encodeURIComponent(sid)}/checkpoints/cp_missing/diff`);
    assert.equal(missingRes.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    app.close();
    await rm(rootDir, { recursive: true, force: true });
  }
});

test('StateTimeMachine UI controller opens modal, shows diffs and requires two-step confirm for rewind', async () => {
  const doc = createFakeDom();
  const requests = [];
  let replaced = null;
  let rendered = 0;
  const controller = createStateTimeMachineController({
    state: { session: { id: 's1', messages: [{ id: 'a1' }, { id: 'u2' }, { id: 'a2' }] } },
    els: { sessionStatus: {} },
    documentObject: doc,
    getCurrentSessionId: () => 's1',
    replaceSession: (next) => { replaced = next; return next; },
    renderMessages: () => { rendered += 1; },
    apiRequest: async (url, options = {}) => {
      requests.push({ url, method: options.method || 'GET', body: options.body });
      if (url.endsWith('/checkpoints')) {
        return {
          activeBranchId: 'root',
          journalMode: 'wal',
          checkpoints: [
            {
              checkpointId: 'cp-1',
              messageId: 'a1',
              floorNumber: 1,
              swipeIndex: 0,
              triggerKind: 'turn-commit',
              location: '青石镇',
              messagePreview: '青石镇第一幕',
              metrics: { mvuKeyCount: 2, openPromiseCount: 1, fulfilledPromiseCount: 0 }
            }
          ]
        };
      }
      if (url.endsWith('/diff')) {
        return {
          diff: {
            targetMessageInBranch: true,
            droppedFloors: 2,
            totalChanges: 2,
            locationDiff: { current: '葬仙坡', target: '青石镇', changed: true },
            clockDiff: { current: '第2日', target: '第1日', changed: true },
            mvuDiffs: [{ key: '银两', currentValue: '120', targetValue: '500', kind: 'changed' }],
            promiseDiffs: [{ id: 'p1', title: '古剑之约', currentStatus: 'fulfilled', targetStatus: 'open' }],
            itemDiffs: [],
            characterDiffs: []
          }
        };
      }
      if (url.endsWith('/restore')) {
        return { mode: 'rewind', session: { id: 's1', messages: [{ id: 'a1' }] } };
      }
      return {};
    }
  });

  await controller.open({ focusMessageId: 'a1' });
  assert.equal(controller.isOpen(), true);
  const modal = doc.body.querySelector('[data-time-machine-modal]');
  assert.ok(modal);
  assert.match(modal.innerText, /银两/);
  assert.match(modal.innerText, /120 → 500/);

  // First click arms confirmation instead of mutating immediately
  const rewindBtn = modal.querySelector('[data-time-machine-rewind]');
  rewindBtn.click();
  assert.equal(requests.filter((r) => r.method === 'POST').length, 0);
  const confirmBtn = modal.querySelector('[data-time-machine-rewind]');
  assert.match(confirmBtn.textContent, /再次点击确认/);

  // Second click executes rewind
  confirmBtn.click();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(requests.filter((r) => r.method === 'POST').length, 1);
  assert.equal(replaced.messages.length, 1);
  assert.equal(rendered, 1);
  assert.equal(controller.isOpen(), false);
});

test('listStateCheckpoints auto-anchors legacy session tail message without mutating session JSON', async () => {
  const rootDir = await makeTempRoot('lingshu-tm-legacy-');
  const tm = new SQLiteStateTimeMachine({ filePath: path.join(rootDir, 'data', 'state-timemachine.sqlite') });
  try {
    const store = new JsonStore(path.join(rootDir, 'data'));
    const configService = new ConfigService(store);
    // Simulate a legacy session written directly without stateTimeMachine
    const legacySession = {
      id: 'legacy-1x',
      title: '存量老存档',
      messages: [
        { id: 'u-old', role: 'user', content: '入城' },
        { id: 'a-old', role: 'assistant', content: '京城夜色沉沉。', activeSwipeIndex: 0 }
      ],
      memory: {
        worldState: { currentLocation: '京城内廷' },
        lightFrontendState: { variables: { 声望: 80 } }
      },
      authoring: { promises: [{ id: 'p-old', title: '密函去向', status: 'open' }], decisions: [] }
    };
    await store.write('sessions/legacy-1x.json', legacySession);
    const beforeRaw = await readFile(store.resolve('sessions/legacy-1x.json'), 'utf8');

    const sessionService = new SessionService(store, { stateTimeMachine: tm });
    const agentService = new AgentService({
      configService,
      sessionService,
      providerClient: createMockProvider(['OK']),
      stateTimeMachine: tm
    });

    const listed = await agentService.listStateCheckpoints({ sessionId: 'legacy-1x' });
    assert.equal(listed.checkpoints.length, 1);
    assert.equal(listed.checkpoints[0].messageId, 'a-old');
    assert.equal(listed.checkpoints[0].location, '京城内廷');

    const diffRes = await agentService.diffStateCheckpoint({
      sessionId: 'legacy-1x',
      checkpointId: listed.checkpoints[0].checkpointId
    });
    assert.equal(diffRes.diff.targetMessageInBranch, true);
    assert.equal(diffRes.diff.droppedFloors, 0);

    const afterRaw = await readFile(store.resolve('sessions/legacy-1x.json'), 'utf8');
    assert.equal(afterRaw, beforeRaw, 'auto-anchoring must not touch the original session JSON file');
  } finally {
    tm.close();
    await rm(rootDir, { recursive: true, force: true });
  }
});
