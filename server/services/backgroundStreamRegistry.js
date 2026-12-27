import crypto from 'node:crypto';

const DEFAULT_RETENTION_MS = 20_000;

export class BackgroundStreamRegistry {
  constructor({ retentionMs = DEFAULT_RETENTION_MS } = {}) {
    this.retentionMs = retentionMs;
    this.jobs = new Map();
  }

  getJob(sessionId = 'main') {
    return this.jobs.get(String(sessionId || 'main')) || null;
  }

  getStatus(sessionId = 'main') {
    const key = String(sessionId || 'main');
    const job = this.jobs.get(key);
    if (!job || job.status !== 'running') {
      return { active: false, sessionId: key };
    }
    return {
      active: true,
      runId: job.runId,
      sessionId: key,
      kind: job.kind,
      startedAt: job.startedAt,
      phase: job.phase || 'streaming',
      contentLength: job.content.length,
      previewContent: job.content
    };
  }

  startRun({ sessionId = 'main', kind = 'chat', runner, buildErrorPayload = (error) => ({ error: String(error?.message || error) }) }) {
    const key = String(sessionId || 'main');
    const existing = this.jobs.get(key);
    if (existing && existing.status === 'running') {
      const error = new Error('CHAT_ALREADY_RUNNING');
      error.code = error.message;
      throw error;
    }
    if (existing?.cleanupTimer) {
      clearTimeout(existing.cleanupTimer);
    }

    const job = {
      runId: `run-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
      sessionId: key,
      kind,
      startedAt: new Date().toISOString(),
      phase: 'streaming',
      content: '',
      reasoning: '',
      trace: null,
      turnPayload: null,
      status: 'running',
      result: null,
      errorPayload: null,
      abortController: new AbortController(),
      subscribers: new Set(),
      cleanupTimer: null
    };
    this.jobs.set(key, job);

    const broadcast = (event, data, terminal = false) => {
      for (const subscriber of [...job.subscribers]) {
        try {
          subscriber(event, data, terminal);
        } catch {
          job.subscribers.delete(subscriber);
        }
      }
    };

    const scheduleCleanup = () => {
      if (job.cleanupTimer) clearTimeout(job.cleanupTimer);
      job.cleanupTimer = setTimeout(() => {
        if (this.jobs.get(key) === job) {
          this.jobs.delete(key);
        }
      }, this.retentionMs);
      job.cleanupTimer.unref?.();
    };

    const hooks = {
      signal: job.abortController.signal,
      onCommitStart: () => {
        job.abortController.signal.throwIfAborted();
        job.committing = true;
      },
      onToken: async (content) => {
        const text = String(content || '');
        if (!text) return;
        job.content += text;
        broadcast('token', { content: text }, false);
      },
      onReasoning: async (content) => {
        const text = String(content || '');
        if (!text) return;
        job.reasoning += text;
        broadcast('reasoning', { content: text }, false);
      },
      onPhase: async (phase) => {
        job.phase = String(phase || '');
        broadcast('phase', { phase: job.phase }, false);
      },
      onTrace: async (trace) => {
        job.trace = trace;
        broadcast('trace', trace, false);
      },
      onTurnReady: async (payload) => {
        job.turnPayload = payload;
        broadcast('turn', payload, false);
      }
    };

    Promise.resolve()
      .then(() => runner(hooks))
      .then((result) => {
        job.status = 'done';
        job.phase = 'done';
        job.result = result;
        broadcast('done', result, true);
        job.subscribers.clear();
        scheduleCleanup();
      })
      .catch((error) => {
        job.status = 'error';
        job.phase = 'error';
        job.errorPayload = buildErrorPayload(error);
        broadcast('error', job.errorPayload, true);
        job.subscribers.clear();
        scheduleCleanup();
      });

    return job;
  }

  abort(sessionId = 'main', runId = '') {
    const key = String(sessionId || 'main');
    const job = this.jobs.get(key);
    if (!job || job.status !== 'running' || job.committing || job.turnPayload || (runId && runId !== job.runId)) {
      return { aborted: false, sessionId: key };
    }
    const abortError = new Error('GENERATION_ABORTED');
    abortError.name = 'AbortError';
    abortError.code = 'GENERATION_ABORTED';
    job.abortController.abort(abortError);
    return { aborted: true, runId: job.runId, sessionId: key };
  }

  pipeJobToSse(job, res, { replay = false, writeSse } = {}) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive'
    });

    const safeWrite = (event, data) => {
      try {
        writeSse(res, event, data);
      } catch {
        // Ignore writes to closed socket
      }
    };

    if (replay) {
      if (job.trace) safeWrite('trace', job.trace);
      if (job.reasoning) safeWrite('reasoning', { content: job.reasoning });
      if (job.content) safeWrite('token', { content: job.content });
      if (job.phase && job.phase !== 'streaming') safeWrite('phase', { phase: job.phase });
      if (job.turnPayload) safeWrite('turn', job.turnPayload);
    }

    if (job.status === 'done') {
      safeWrite('done', job.result);
      res.end();
      return Promise.resolve();
    }

    if (job.status === 'error') {
      safeWrite('error', job.errorPayload);
      res.end();
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      let finished = false;
      const cleanup = () => {
        if (finished) return;
        finished = true;
        job.subscribers.delete(subscriber);
        if (typeof res.off === 'function') res.off('close', onClose);
      };

      const subscriber = (event, data, terminal) => {
        safeWrite(event, data);
        if (terminal) {
          cleanup();
          try { res.end(); } catch {}
          resolve();
        }
      };

      // 客户端断开连接时仅退订推送，绝不终止后台正在进行的 LLM 生成任务
      const onClose = () => {
        cleanup();
        resolve();
      };

      job.subscribers.add(subscriber);
      if (typeof res.on === 'function') res.on('close', onClose);
    });
  }
}

export function getBackgroundStreamRegistry(agentService) {
  if (!agentService) return new BackgroundStreamRegistry();
  if (!agentService._backgroundStreamRegistry) {
    agentService._backgroundStreamRegistry = new BackgroundStreamRegistry();
  }
  return agentService._backgroundStreamRegistry;
}
