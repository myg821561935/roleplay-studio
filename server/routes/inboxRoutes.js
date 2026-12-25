import { writeJson } from '../lib/http.js';
import {
  readRequestJson,
  validateMutatingRequest
} from './http.js';

export async function handleInboxRoutes({
  req,
  res,
  url,
  inboxRadarService
}) {
  if (!url.pathname.startsWith('/api/inbox/')) {
    return false;
  }

  if (req.method === 'GET' && url.pathname === '/api/inbox/scan') {
    const includeImported = url.searchParams.get('includeImported') === '1';
    writeJson(res, 200, await inboxRadarService.scanInbox({ includeImported }));
    return true;
  }

  if (req.method === 'GET' && url.pathname === '/api/inbox/thumbnail') {
    const fileName = url.searchParams.get('fileName') || '';
    const png = await inboxRadarService.readThumbnail(fileName);
    res.writeHead(200, {
      'content-type': 'image/png',
      'content-length': png.length,
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=300'
    });
    res.end(png);
    return true;
  }

  if (req.method === 'PUT' && url.pathname === '/api/inbox/config') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    writeJson(res, 200, await inboxRadarService.updateConfig(body || {}));
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/inbox/dismiss') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    writeJson(res, 200, await inboxRadarService.dismissItems(body || {}));
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/inbox/stage-batch-preview') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    writeJson(res, 200, await inboxRadarService.stageBatchPreview(body || {}));
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/inbox/ingest') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    writeJson(res, 200, await inboxRadarService.ingestBatch(body || {}));
    return true;
  }

  return false;
}
