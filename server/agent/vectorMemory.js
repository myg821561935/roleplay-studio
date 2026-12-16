/**
 * 向量记忆服务：管理消息向量索引 + 检索相关历史片段
 * 单例，所有 session 共享一个内存索引（按 sessionId 隔离元数据）
 */

import { VectorStore } from './vectorStore.js';
import { embed, buildEmbeddingText } from './embeddingClient.js';

export class VectorMemoryService {
  constructor({ configService, fetchImpl, ragRepository = null }) {
    this.configService = configService;
    this.fetchImpl = fetchImpl || fetch;
    this.ragRepository = ragRepository;
    /** @type {Map<string, {messageIds: Set<string>, summaryIds: Set<string>, vectorStore: VectorStore}>} */
    this.sessionIndexes = new Map();
    this.hydratedSessions = new Set();
    this.lastError = '';
  }

  /**
   * 获取或创建 session 的索引，并在存在 SQLite RAG 仓储时自动水合历史向量
   * @param {string} sessionId
   */
  getIndex(sessionId) {
    let index = this.sessionIndexes.get(sessionId);
    if (!index) {
      index = { messageIds: new Set(), summaryIds: new Set(), vectorStore: new VectorStore() };
      this.sessionIndexes.set(sessionId, index);
    }
    if (this.ragRepository && !this.hydratedSessions.has(sessionId)) {
      this.hydratedSessions.add(sessionId);
      const rows = this.ragRepository.listRagVectors({ scopeId: sessionId }) || [];
      for (const row of rows) {
        if (!Array.isArray(row.vector) || !row.vector.length) continue;
        index.vectorStore.add(row.recordId, row.vector, row.metadata || {});
        if (row.kind === 'summary') {
          index.summaryIds.add(String(row.metadata?.summaryId || row.recordId.replace(/^sum-/, '')));
        } else {
          index.messageIds.add(String(row.metadata?.messageId || row.recordId.replace(/^msg-/, '')));
        }
      }
    }
    return index;
  }

  /**
   * 从 session.messages 重建向量索引（增量：只处理新消息）
   * @param {{sessionId: string, messages: any[]}} args
   */
  async indexMessages({ sessionId, messages }) {
    if (!Array.isArray(messages) || messages.length === 0) return { indexed: 0 };
    const index = this.getIndex(sessionId);
    const config = await this.configService.getAll();
    const provider = resolveEmbeddingProvider(config);
    if (!provider) {
      this.lastError = 'NO_EMBEDDING_PROVIDER';
      return { indexed: 0, error: this.lastError };
    }

    const newMessages = messages.filter((msg) => msg && msg.id && !index.messageIds.has(msg.id) && !msg.excluded);
    if (newMessages.length === 0) return { indexed: 0 };

    const texts = newMessages.map(buildEmbeddingText).filter(Boolean);
    if (texts.length === 0) return { indexed: 0 };

    try {
      const { vectors } = await embed({
        provider,
        input: texts,
        fetchImpl: this.fetchImpl
      });
      let vectorIdx = 0;
      let added = 0;
      const toPersist = [];
      for (const msg of newMessages) {
        const text = buildEmbeddingText(msg);
        if (!text) continue;
        const vector = vectors[vectorIdx++];
        if (!vector) continue;
        const recordId = `msg-${msg.id}`;
        const metadata = {
          sessionId,
          messageId: msg.id,
          role: msg.role,
          content: String(msg.content || '').slice(0, 500),
          createdAt: msg.createdAt
        };
        index.vectorStore.add(recordId, vector, metadata);
        index.messageIds.add(msg.id);
        toPersist.push({ kind: 'message', scopeId: sessionId, recordId, metadata, vector });
        added++;
      }
      if (toPersist.length && this.ragRepository) {
        this.ragRepository.upsertRagVectors(toPersist);
      }
      this.lastError = '';
      return { indexed: added };
    } catch (error) {
      this.lastError = error.message;
      return { indexed: 0, error: error.message };
    }
  }

  /**
   * 增量索引分层阶段剧情摘要块（对标 HypaMemory chunked summary RAG）
   */
  async indexSummaries({ sessionId, summaries = [] }) {
    if (!Array.isArray(summaries) || !summaries.length) return { indexed: 0 };
    const index = this.getIndex(sessionId);
    const config = await this.configService.getAll();
    const provider = resolveEmbeddingProvider(config);
    if (!provider) return { indexed: 0 };

    const targets = summaries.filter((item) => (
      item && item.id && item.status !== 'superseded' && String(item.summary || '').trim() && !index.summaryIds.has(item.id)
    ));
    if (!targets.length) return { indexed: 0 };

    const texts = targets.map((item) => `[剧情摘要 · ${item.title || item.level || '阶段'}] ${String(item.summary).trim()}`.slice(0, 1200));
    try {
      const { vectors } = await embed({ provider, input: texts, fetchImpl: this.fetchImpl });
      const toPersist = [];
      let added = 0;
      targets.forEach((item, idx) => {
        const vector = vectors[idx];
        if (!vector) return;
        const recordId = `sum-${item.id}`;
        const metadata = {
          sessionId,
          summaryId: item.id,
          messageId: recordId,
          role: 'summary',
          content: texts[idx].slice(0, 500),
          createdAt: item.createdAt || new Date().toISOString()
        };
        index.vectorStore.add(recordId, vector, metadata);
        index.summaryIds.add(item.id);
        toPersist.push({ kind: 'summary', scopeId: sessionId, recordId, metadata, vector });
        added++;
      });
      if (toPersist.length && this.ragRepository) {
        this.ragRepository.upsertRagVectors(toPersist);
      }
      return { indexed: added };
    } catch {
      return { indexed: 0 };
    }
  }

  /**
   * 检索相关历史片段
   * @param {{sessionId: string, query: string, topK?: number, excludeMessageIds?: string[]}} args
   * @returns {Promise<Array<{messageId: string, role: string, content: string, score: number}>>}
   */
  async search({ sessionId, query, topK = 5, excludeMessageIds = [] }) {
    if (!query || !String(query).trim()) return [];
    const index = this.sessionIndexes.get(sessionId);
    if (!index || index.vectorStore.size === 0) return [];

    const config = await this.configService.getAll();
    const provider = resolveEmbeddingProvider(config);
    if (!provider) return [];

    try {
      const { vectors } = await embed({
        provider,
        input: String(query).slice(0, 1000),
        fetchImpl: this.fetchImpl
      });
      const queryVector = vectors[0];
      if (!queryVector) return [];

      const excludeSet = new Set(excludeMessageIds);
      const results = index.vectorStore.search(queryVector, topK, (metadata) => {
        if (excludeSet.has(metadata.messageId)) return false;
        return true;
      });
      return results.map((r) => ({
        messageId: r.metadata.messageId,
        role: r.metadata.role,
        content: r.metadata.content,
        score: r.score
      }));
    } catch (error) {
      this.lastError = error.message;
      return [];
    }
  }

  /**
   * 删除 session 索引（消息被 edit/regenerate/delete 时）
   * @param {string} sessionId
   */
  dropIndex(sessionId) {
    this.sessionIndexes.delete(sessionId);
    this.hydratedSessions.delete(sessionId);
    this.ragRepository?.deleteRagVectorsByScope?.(sessionId);
  }

  /**
   * 删除某条消息的向量
   */
  removeMessage(sessionId, messageId) {
    const index = this.sessionIndexes.get(sessionId);
    if (index) {
      index.vectorStore.remove(`msg-${messageId}`);
      index.messageIds.delete(messageId);
    }
    this.ragRepository?.deleteRagVector?.('message', sessionId, `msg-${messageId}`);
  }

  /**
   * 获取索引统计
   */
  getStats(sessionId) {
    const index = this.sessionIndexes.get(sessionId);
    if (!index) return { indexed: 0, enabled: false };
    return { indexed: index.vectorStore.size, enabled: true };
  }

  /**
   * 是否启用（基于配置）
   */
  async isEnabled(session) {
    const config = await this.configService.getAll();
    const sessionOverride = session?.settings?.vectorMemoryEnabled;
    const enabled = sessionOverride !== undefined ? sessionOverride : (config.vectorMemory?.enabled ?? false);
    return Boolean(enabled) && Boolean(resolveEmbeddingProvider(config));
  }

  async getTopK(session) {
    const config = await this.configService.getAll();
    return Number(session?.settings?.vectorTopK ?? config.vectorMemory?.topK ?? 5);
  }
}

/**
 * 从配置中解析 embedding provider
 * 优先级：vectorMemory.providerId > providers 中第一个支持 embedding 的 > activeProvider
 */
export function resolveEmbeddingProvider(config) {
  const providersConfig = config?.providers || {};
  const providers = Array.isArray(providersConfig.providers) ? providersConfig.providers : [];

  // 1. 显式配置的 embedding providerId
  const embeddingProviderId = String(config?.vectorMemory?.providerId || '').trim();
  if (embeddingProviderId) {
    const found = providers.find((p) => p.id === embeddingProviderId);
    if (found) return found;
  }

  // 2. 默认 activeProvider
  const activeProviderId = String(providersConfig.activeProviderId || '').trim();
  if (activeProviderId) {
    const found = providers.find((p) => p.id === activeProviderId);
    if (found) return found;
  }

  // 3. 第一个 provider
  return providers[0] || null;
}
