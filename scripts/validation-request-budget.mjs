import { mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';

// Inject at the provider's fetchImpl boundary so recovery inside complete() is
// counted too. Each exclusive slot is spent before I/O, even if transport fails.
export function createBudgetedFetch({ slotDirectory, startAfter = 0, limit, allowedOrigin, fetchImpl = globalThis.fetch, metadata = () => ({}) }) {
  if (!Number.isSafeInteger(startAfter) || !Number.isSafeInteger(limit) || startAfter < 0 || limit <= startAfter) throw new Error('INVALID_REQUEST_BUDGET');
  const origin = new URL(allowedOrigin).origin;
  return async (url, init) => {
    if (new URL(url).origin !== origin) throw new Error('VALIDATION_ENDPOINT_NOT_ALLOWED');
    await mkdir(slotDirectory, { recursive: true });
    for (let slot = startAfter + 1; slot <= limit; slot++) {
      let handle;
      try { handle = await open(join(slotDirectory, `${slot}.json`), 'wx', 0o600); }
      catch (error) { if (error.code === 'EEXIST') continue; throw error; }
      try { await handle.writeFile(JSON.stringify({ ...metadata(), slot, started: new Date().toISOString() })); }
      finally { await handle.close(); }
      return fetchImpl(url, init);
    }
    throw new Error('VALIDATION_HTTP_BUDGET_EXHAUSTED');
  };
}
