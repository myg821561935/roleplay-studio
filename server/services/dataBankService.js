import crypto from 'node:crypto';
import { embed } from '../agent/embeddingClient.js';
import { resolveEmbeddingProvider } from '../agent/vectorMemory.js';
import { VectorStore } from '../agent/vectorStore.js';

const MAX_DOCUMENT_CHARS = 500_000;

export function tokenizeSearchText(text) {
  const normalized = String(text || '').toLowerCase();
  const tokens = [];
  for (const match of normalized.matchAll(/[a-z0-9_]+|[\p{Script=Han}]{1,}/gu)) {
    const seg = match[0];
    if (/^[a-z0-9_]+$/u.test(seg)) {
      if (seg.length >= 2) tokens.push(seg);
      continue;
    }
    const chars = [...seg];
    if (chars.length === 1) {
      tokens.push(chars[0]);
      continue;
    }
    for (let i = 0; i < chars.length - 1; i += 1) {
      tokens.push(chars[i] + chars[i + 1]);
    }
  }
  return tokens;
}

export function chunkDocumentText(rawText, { chunkSize = 480, overlap = 64 } = {}) {
  const source = String(rawText || '').replace(/\r\n/g, '\n').trim();
  if (!source) return [];
  if (source.length > MAX_DOCUMENT_CHARS) throw new Error('DOCUMENT_TOO_LARGE');

  const lines = source.split('\n');
  const sections = [];
  let heading = '';
  let buffer = [];
  const flushSection = () => {
    const body = buffer.join('\n').trim();
    if (body) sections.push({ heading, body });
    buffer = [];
  };
  for (const line of lines) {
    const headingMatch = line.match(/^\s{0,3}#{1,4}\s+(.+?)\s*$/);
    if (headingMatch) {
      flushSection();
      heading = headingMatch[1].trim().slice(0, 80);
    } else {
      buffer.push(line);
    }
  }
  flushSection();

  const chunks = [];
  for (const sec of sections) {
    const paragraphs = sec.body.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    let current = '';
    const emitChunk = (textBody) => {
      const body = textBody.trim();
      if (!body) return;
      const content = sec.heading ? `[${sec.heading}] ${body}` : body;
      chunks.push({
        chunkIndex: chunks.length,
        heading: sec.heading,
        content,
        tokens: tokenizeSearchText(content)
      });
    };

    for (const para of paragraphs) {
      if (para.length > chunkSize) {
        if (current) {
          emitChunk(current);
          current = '';
        }
        const step = Math.max(80, chunkSize - overlap);
        for (let pos = 0; pos < para.length; pos += step) {
          emitChunk(para.slice(pos, pos + chunkSize));
          if (pos + chunkSize >= para.length) break;
        }
        continue;
      }
      const next = current ? `${current}\n\n${para}` : para;
      if (next.length <= chunkSize) {
        current = next;
      } else {
        emitChunk(current);
        current = para;
      }
    }
    if (current) emitChunk(current);
  }
  return chunks;
}

export function rankChunksBm25(query, chunks = [], topK = 5) {
  const queryTokens = [...new Set(tokenizeSearchText(query))];
  if (!queryTokens.length || !chunks.length) return [];
  const docCount = chunks.length;
  const avgLen = chunks.reduce((s, c) => s + Math.max(1, c.tokens?.length || 1), 0) / docCount;
  const df = new Map();
  for (const chunk of chunks) {
    const uniq = new Set(chunk.tokens || []);
    for (const qt of queryTokens) {
      if (uniq.has(qt)) df.set(qt, (df.get(qt) || 0) + 1);
    }
  }
  const k1 = 1.5;
  const b = 0.75;
  const scored = [];
  for (const chunk of chunks) {
    const tokens = chunk.tokens || [];
    const docLen = Math.max(1, tokens.length);
    const tfMap = new Map();
    for (const t of tokens) tfMap.set(t, (tfMap.get(t) || 0) + 1);
    let score = 0;
    for (const qt of queryTokens) {
      const tf = tfMap.get(qt) || 0;
      if (!tf) continue;
      const n = df.get(qt) || 0;
      const idf = Math.log(1 + (docCount - n + 0.5) / (n + 0.5));
      score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (docLen / avgLen))));
    }
    if (score > 0) scored.push({ chunk, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, topK);
}

export class DataBankService {
  constructor({ repository, configService, fetchImpl = fetch } = {}) {
    this.repository = repository;
    this.configService = configService;
    this.fetchImpl = fetchImpl;
  }

  async addDocument({ scopeType = 'story', scopeId = '', title = '未命名资料', content = '' } = {}) {
    const safeScopeType = ['global', 'story', 'session'].includes(scopeType) ? scopeType : 'story';
    const safeScopeId = safeScopeType === 'global' ? '' : String(scopeId || '').trim();
    const rawContent = String(content || '').trim();
    if (!rawContent) throw new Error('EMPTY_DOCUMENT_CONTENT');

    const rawChunks = chunkDocumentText(rawContent);
    if (!rawChunks.length) throw new Error('EMPTY_DOCUMENT_CONTENT');

    const docId = `doc-${crypto.randomUUID()}`;
    let embeddings = null;
    try {
      const config = await this.configService?.getAll?.();
      const provider = config?.vectorMemory?.enabled ? resolveEmbeddingProvider(config) : null;
      if (provider) {
        const res = await embed({
          provider,
          input: rawChunks.map((c) => c.content.slice(0, 1500)),
          fetchImpl: this.fetchImpl
        });
        if (Array.isArray(res?.vectors) && res.vectors.length === rawChunks.length) {
          embeddings = res.vectors;
        }
      }
    } catch {
      embeddings = null;
    }

    const chunks = rawChunks.map((chunk, idx) => ({
      ...chunk,
      id: `${docId}-c${idx}`,
      embedding: embeddings ? embeddings[idx] : null
    }));

    return this.repository.saveDocument({
      doc: {
        id: docId,
        scopeType: safeScopeType,
        scopeId: safeScopeId,
        title: String(title || '未命名资料').trim().slice(0, 120) || '未命名资料',
        contentHash: crypto.createHash('sha256').update(rawContent).digest('hex'),
        enabled: true,
        charCount: rawContent.length
      },
      chunks
    });
  }

  listDocuments({ sessionId = '', storyId = '' } = {}) {
    return this.repository.listDocuments({ sessionId, storyId });
  }

  updateDocument(id, patch) {
    return this.repository.updateDocument(id, patch);
  }

  deleteDocument(id) {
    return this.repository.deleteDocument(id);
  }

  async search({ query, sessionId = '', storyId = '', topK = 5 } = {}) {
    const cleanQuery = String(query || '').trim();
    if (!cleanQuery) return { mode: 'bm25', hits: [] };
    const chunks = this.repository.listActiveChunks({ sessionId, storyId });
    if (!chunks.length) return { mode: 'bm25', hits: [] };

    const limit = Math.max(1, Math.min(20, Number(topK || 5)));
    const bm25Ranked = rankChunksBm25(cleanQuery, chunks, Math.max(limit * 3, 12));

    let vectorRanked = [];
    const embeddedChunks = chunks.filter((c) => Array.isArray(c.embedding) && c.embedding.length);
    if (embeddedChunks.length) {
      try {
        const config = await this.configService?.getAll?.();
        const provider = config?.vectorMemory?.enabled ? resolveEmbeddingProvider(config) : null;
        if (provider) {
          const res = await embed({ provider, input: cleanQuery.slice(0, 1000), fetchImpl: this.fetchImpl });
          const qVec = res?.vectors?.[0];
          if (qVec) {
            const vectorStore = new VectorStore();
            embeddedChunks.forEach((chunk) => vectorStore.add(chunk.id, chunk.embedding, chunk));
            vectorRanked = vectorStore.search(qVec, Math.max(limit * 3, 12))
              .filter((r) => r.score > 0.15)
              .map((r) => ({ chunk: r.metadata, score: r.score }));
          }
        }
      } catch {
        vectorRanked = [];
      }
    }

    if (!vectorRanked.length) {
      return {
        mode: 'bm25',
        hits: bm25Ranked.slice(0, limit).map(({ chunk, score }) => formatHit(chunk, score, 'bm25'))
      };
    }

    // Reciprocal Rank Fusion (RRF, k = 60)
    const rrfScores = new Map();
    const byId = new Map();
    bm25Ranked.forEach(({ chunk }, rank) => {
      byId.set(chunk.id, chunk);
      rrfScores.set(chunk.id, (rrfScores.get(chunk.id) || 0) + 1 / (60 + rank + 1));
    });
    vectorRanked.forEach(({ chunk }, rank) => {
      byId.set(chunk.id, chunk);
      rrfScores.set(chunk.id, (rrfScores.get(chunk.id) || 0) + 1 / (60 + rank + 1));
    });
    const merged = [...rrfScores.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([id, score]) => formatHit(byId.get(id), Number(score.toFixed(6)), 'hybrid'));
    return { mode: 'hybrid', hits: merged };
  }
}

function formatHit(chunk, score, mode) {
  return {
    chunkId: chunk.id,
    docId: chunk.docId,
    title: chunk.title,
    heading: chunk.heading || '',
    content: chunk.content,
    scopeType: chunk.scopeType,
    scopeId: chunk.scopeId,
    score: Number(score.toFixed(6)),
    mode
  };
}
