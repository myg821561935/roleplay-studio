import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export class SQLiteRagRepository {
  constructor({ filePath, now = () => new Date() } = {}) {
    if (!filePath) throw new TypeError('SQLite RAG filePath is required');
    this.filePath = path.resolve(filePath);
    this.now = now;
    this.closed = false;
    mkdirSync(path.dirname(this.filePath), { recursive: true });
    this.database = new DatabaseSync(this.filePath);
    this.database.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL;');
    this.ensureSchema();
  }

  ensureSchema() {
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS rag_vectors (
        kind TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        record_id TEXT NOT NULL,
        metadata_json TEXT NOT NULL,
        vector_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (kind, scope_id, record_id)
      );
      CREATE INDEX IF NOT EXISTS rag_vectors_scope_idx
        ON rag_vectors(scope_id, kind);

      CREATE TABLE IF NOT EXISTS databank_documents (
        id TEXT PRIMARY KEY,
        scope_type TEXT NOT NULL,
        scope_id TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        chunk_count INTEGER NOT NULL DEFAULT 0,
        char_count INTEGER NOT NULL DEFAULT 0,
        has_embeddings INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS databank_docs_scope_idx
        ON databank_documents(scope_type, scope_id, enabled);

      CREATE TABLE IF NOT EXISTS databank_chunks (
        id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        heading TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL,
        tokens_json TEXT NOT NULL,
        embedding_json TEXT,
        FOREIGN KEY (doc_id) REFERENCES databank_documents(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS databank_chunks_doc_idx
        ON databank_chunks(doc_id, chunk_index);
    `);
  }

  upsertRagVectors(items = []) {
    if (!Array.isArray(items) || !items.length) return 0;
    const stmt = this.database.prepare(`
      INSERT INTO rag_vectors (kind, scope_id, record_id, metadata_json, vector_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(kind, scope_id, record_id) DO UPDATE SET
        metadata_json = excluded.metadata_json,
        vector_json = excluded.vector_json,
        updated_at = excluded.updated_at
    `);
    const ts = this.now().toISOString();
    this.database.exec('BEGIN IMMEDIATE');
    try {
      for (const item of items) {
        stmt.run(
          String(item.kind || 'message'),
          String(item.scopeId || 'main'),
          String(item.recordId),
          JSON.stringify(item.metadata || {}),
          JSON.stringify(item.vector || []),
          ts
        );
      }
      this.database.exec('COMMIT');
      return items.length;
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }

  listRagVectors({ scopeId, kind = null } = {}) {
    const rows = kind
      ? this.database.prepare('SELECT kind, scope_id, record_id, metadata_json, vector_json FROM rag_vectors WHERE scope_id = ? AND kind = ?').all(String(scopeId || 'main'), String(kind))
      : this.database.prepare('SELECT kind, scope_id, record_id, metadata_json, vector_json FROM rag_vectors WHERE scope_id = ?').all(String(scopeId || 'main'));
    return rows.map((row) => ({
      kind: row.kind,
      scopeId: row.scope_id,
      recordId: row.record_id,
      metadata: safeJsonParse(row.metadata_json, {}),
      vector: safeJsonParse(row.vector_json, [])
    }));
  }

  deleteRagVectorsByScope(scopeId, kind = null) {
    if (kind) {
      this.database.prepare('DELETE FROM rag_vectors WHERE scope_id = ? AND kind = ?').run(String(scopeId || 'main'), String(kind));
    } else {
      this.database.prepare('DELETE FROM rag_vectors WHERE scope_id = ?').run(String(scopeId || 'main'));
    }
  }

  deleteRagVector(kind, scopeId, recordId) {
    this.database.prepare('DELETE FROM rag_vectors WHERE kind = ? AND scope_id = ? AND record_id = ?')
      .run(String(kind), String(scopeId || 'main'), String(recordId));
  }

  saveDocument({ doc, chunks = [] }) {
    const ts = this.now().toISOString();
    const docStmt = this.database.prepare(`
      INSERT INTO databank_documents (
        id, scope_type, scope_id, title, content_hash, enabled, chunk_count, char_count, has_embeddings, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        scope_type = excluded.scope_type,
        scope_id = excluded.scope_id,
        title = excluded.title,
        content_hash = excluded.content_hash,
        enabled = excluded.enabled,
        chunk_count = excluded.chunk_count,
        char_count = excluded.char_count,
        has_embeddings = excluded.has_embeddings,
        updated_at = excluded.updated_at
    `);
    const deleteChunksStmt = this.database.prepare('DELETE FROM databank_chunks WHERE doc_id = ?');
    const insertChunkStmt = this.database.prepare(`
      INSERT INTO databank_chunks (id, doc_id, chunk_index, heading, content, tokens_json, embedding_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    this.database.exec('BEGIN IMMEDIATE');
    try {
      docStmt.run(
        doc.id,
        doc.scopeType,
        doc.scopeId || '',
        doc.title,
        doc.contentHash,
        doc.enabled ? 1 : 0,
        chunks.length,
        doc.charCount || 0,
        chunks.some((c) => Array.isArray(c.embedding) && c.embedding.length) ? 1 : 0,
        doc.createdAt || ts,
        ts
      );
      deleteChunksStmt.run(doc.id);
      for (const chunk of chunks) {
        insertChunkStmt.run(
          chunk.id,
          doc.id,
          chunk.chunkIndex,
          chunk.heading || '',
          chunk.content,
          JSON.stringify(chunk.tokens || []),
          Array.isArray(chunk.embedding) ? JSON.stringify(chunk.embedding) : null
        );
      }
      this.database.exec('COMMIT');
      return this.getDocument(doc.id);
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }

  listDocuments({ sessionId = '', storyId = '' } = {}) {
    const rows = this.database.prepare(`
      SELECT * FROM databank_documents
      WHERE scope_type = 'global'
         OR (scope_type = 'story' AND (? = '' OR scope_id = ?))
         OR (scope_type = 'session' AND (? = '' OR scope_id = ?))
      ORDER BY updated_at DESC
    `).all(storyId, storyId, sessionId, sessionId);
    return rows.map(mapDocumentRow);
  }

  getDocument(docId) {
    const row = this.database.prepare('SELECT * FROM databank_documents WHERE id = ?').get(String(docId));
    return row ? mapDocumentRow(row) : null;
  }

  updateDocument(docId, patch = {}) {
    const existing = this.getDocument(docId);
    if (!existing) return null;
    const title = patch.title !== undefined ? String(patch.title).trim().slice(0, 120) : existing.title;
    const enabled = patch.enabled !== undefined ? Boolean(patch.enabled) : existing.enabled;
    const scopeType = ['global', 'story', 'session'].includes(patch.scopeType) ? patch.scopeType : existing.scopeType;
    const scopeId = patch.scopeId !== undefined ? String(patch.scopeId || '') : existing.scopeId;
    const ts = this.now().toISOString();
    this.database.prepare(`
      UPDATE databank_documents
      SET title = ?, enabled = ?, scope_type = ?, scope_id = ?, updated_at = ?
      WHERE id = ?
    `).run(title || existing.title, enabled ? 1 : 0, scopeType, scopeId, ts, String(docId));
    return this.getDocument(docId);
  }

  deleteDocument(docId) {
    const info = this.database.prepare('DELETE FROM databank_documents WHERE id = ?').run(String(docId));
    return Number(info?.changes || 0) > 0;
  }

  listActiveChunks({ sessionId = '', storyId = '' } = {}) {
    const rows = this.database.prepare(`
      SELECT c.id, c.doc_id, c.chunk_index, c.heading, c.content, c.tokens_json, c.embedding_json,
             d.title, d.scope_type, d.scope_id
      FROM databank_chunks c
      JOIN databank_documents d ON d.id = c.doc_id
      WHERE d.enabled = 1 AND (
        d.scope_type = 'global'
        OR (d.scope_type = 'story' AND d.scope_id != '' AND d.scope_id = ?)
        OR (d.scope_type = 'session' AND d.scope_id != '' AND d.scope_id = ?)
      )
    `).all(String(storyId || ''), String(sessionId || ''));
    return rows.map((row) => ({
      id: row.id,
      docId: row.doc_id,
      chunkIndex: row.chunk_index,
      heading: row.heading,
      content: row.content,
      tokens: safeJsonParse(row.tokens_json, []),
      embedding: row.embedding_json ? safeJsonParse(row.embedding_json, null) : null,
      title: row.title,
      scopeType: row.scope_type,
      scopeId: row.scope_id
    }));
  }

  close() {
    if (this.closed) return;
    this.database.close();
    this.closed = true;
  }

  reopen() {
    if (!this.closed) return;
    mkdirSync(path.dirname(this.filePath), { recursive: true });
    this.database = new DatabaseSync(this.filePath);
    this.database.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL;');
    this.ensureSchema();
    this.closed = false;
  }
}

function mapDocumentRow(row) {
  return {
    id: row.id,
    scopeType: row.scope_type,
    scopeId: row.scope_id,
    title: row.title,
    contentHash: row.content_hash,
    enabled: Boolean(row.enabled),
    chunkCount: Number(row.chunk_count || 0),
    charCount: Number(row.char_count || 0),
    hasEmbeddings: Boolean(row.has_embeddings),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function safeJsonParse(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}
