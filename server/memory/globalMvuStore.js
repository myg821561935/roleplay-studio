import { normalizeMvuSnapshot } from '../compat/mvuProtocol.js';

const GLOBAL_MVU_PATH = 'config/global-mvu.json';
const MAX_GLOBAL_STATE_BYTES = 32_000;

/**
 * 跨会话 global 根 MVU 持久化。
 *
 * 设计约束：
 * - global 根与 chat 根同存于 session.memory.lightFrontendState.values，本模块只搬运 global 子树
 * - 写传播：saveSession 只合并自上次读写后修改过的 global 顶层键
 * - 读同步：getSession 时把落盘 global 合并进会话（落盘值优先，保证跨会话最新值可见）
 * - 合并方向相反是刻意的：保存方拥有本会话刚写入的权威值，加载方需要接受其他会话的更新
 */
export class GlobalMvuStore {
  constructor(store) {
    this.store = store;
    this.pendingWrite = null;
    this.observed = new WeakMap();
  }

  async readGlobalValues() {
    const snapshot = await this.store.read(GLOBAL_MVU_PATH, { values: {} });
    const values = snapshot?.values;
    if (!values || typeof values !== 'object' || Array.isArray(values)) return {};
    return sanitizeGlobalValues(values);
  }

  // 读同步：把落盘 global 合并进会话 MVU 状态（落盘优先）
  async mergeIntoSession(session) {
    const memory = session?.memory;
    const state = memory?.lightFrontendState;
    if (!state || typeof state !== 'object') return session;
    const diskGlobal = await this.readGlobalValues();
    if (!Object.keys(diskGlobal).length) {
      this.observed.set(session, {});
      return session;
    }

    const normalized = normalizeMvuSnapshot(state);
    const nextGlobal = { ...sanitizeGlobalValues(normalized.values?.global), ...diskGlobal };
    this.observed.set(session, structuredClone(nextGlobal));
    memory.lightFrontendState = {
      ...state,
      values: { ...normalized.values, global: nextGlobal }
    };
    return session;
  }

  // 写传播：保存本会话修改过的键，其他键沿用磁盘最新值。
  async persistFromSession(session) {
    const state = session?.memory?.lightFrontendState;
    if (!state || typeof state !== 'object') return null;
    const normalized = normalizeMvuSnapshot(state);
    const sessionGlobal = normalized.values?.global;
    if (!sessionGlobal || !Object.keys(sessionGlobal).length) return null;

    // 只传播从读入到保存期间实际变化的键。恢复分支时不能用旧值覆盖其他会话的更新。
    const observed = this.observed.get(session) || {};
    const changed = Object.fromEntries(Object.entries(sessionGlobal)
      .filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(observed[key])));
    if (!Object.keys(changed).length) return null;

    // 串行化落盘，防止并发 saveSession 的读-改-写交错
    const previous = this.pendingWrite || Promise.resolve();
    const task = previous.catch(() => {}).then(async () => {
      const diskGlobal = await this.readGlobalValues();
      const merged = { ...diskGlobal, ...changed };
      if (Buffer.byteLength(JSON.stringify(merged), 'utf8') > MAX_GLOBAL_STATE_BYTES) {
        throw new Error('GLOBAL_MVU_STATE_TOO_LARGE');
      }
      await this.store.write(GLOBAL_MVU_PATH, {
        version: 1,
        values: merged,
        updatedAt: new Date().toISOString()
      });
      this.observed.set(session, structuredClone(sessionGlobal));
      return merged;
    });
    this.pendingWrite = task.catch(() => null);
    return task;
  }
}

// 去掉原型污染键与不可序列化值（与 lightFrontendRuntime 的 BLOCKED_KEYS 约束保持一致）
function sanitizeGlobalValues(values) {
  const clean = {};
  for (const [key, value] of Object.entries(values || {})) {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) continue;
    try {
      clean[key] = JSON.parse(JSON.stringify(value ?? null));
    } catch {
      // 跳过不可序列化值
    }
  }
  return clean;
}
