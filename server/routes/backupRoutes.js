import { readFile } from 'node:fs/promises';
import { writeJson } from '../lib/http.js';
import { readDataSchemaStatus } from '../data/migrations.js';
import { APP_NAME, APP_VERSION, DATA_SCHEMA_VERSION, RELEASE_CHANNEL } from '../releaseInfo.js';
import {
  ApiError,
  isAllowedOrigin,
  readRequestJson,
  validateMutatingRequest
} from './http.js';

export async function handleBackupRoutes({ req, res, url, appRoot, backupService }) {
  if (req.method === 'GET' && url.pathname === '/api/health') {
    const dataSchema = await readDataSchemaStatus(appRoot);
    writeJson(res, 200, {
      ok: dataSchema.ready,
      app: APP_NAME,
      version: APP_VERSION,
      releaseChannel: RELEASE_CHANNEL,
      dataSchemaVersion: dataSchema.currentVersion,
      targetDataSchemaVersion: DATA_SCHEMA_VERSION
    });
    return true;
  }

  if (req.method === 'GET' && url.pathname === '/api/backups') {
    if (!isAllowedOrigin(req)) throw new ApiError(403, 'FORBIDDEN_ORIGIN');
    writeJson(res, 200, await backupService.listBackups());
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/backups') {
    validateMutatingRequest(req);
    const body = await readRequestJson(req);
    const backup = await backupService.createBackup({ reason: body.reason || 'manual' });
    writeJson(res, 200, { backup });
    return true;
  }

  const backupDownloadRoute = url.pathname.match(/^\/api\/backups\/([^/]+)\/download$/);
  if (backupDownloadRoute && req.method === 'GET') {
    if (!isAllowedOrigin(req)) throw new ApiError(403, 'FORBIDDEN_ORIGIN');
    const backupId = decodeURIComponent(backupDownloadRoute[1]);
    const file = await backupService.getBackupFile(backupId);
    let body = await readFile(file.filePath);
    if (url.searchParams.get('redactSecrets') === '1') {
      const payload = JSON.parse(body.toString('utf8'));
      const redactedFiles = (payload.files || []).filter(
        (entry) => entry.path !== 'config/providers.local.json' && entry.path !== 'config/mcp-servers.json'
      );
      body = Buffer.from(`${JSON.stringify({
        ...payload,
        containsSecrets: false,
        fileCount: redactedFiles.length,
        totalBytes: redactedFiles.reduce((sum, entry) => sum + Number(entry.bytes || 0), 0),
        files: redactedFiles
      }, null, 2)}\n`, 'utf8');
    }
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="${file.fileName}"`,
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store'
    });
    res.end(body);
    return true;
  }

  const backupRestoreRoute = url.pathname.match(/^\/api\/backups\/([^/]+)\/restore$/);
  if (backupRestoreRoute && req.method === 'POST') {
    validateMutatingRequest(req);
    await readRequestJson(req);
    const backupId = decodeURIComponent(backupRestoreRoute[1]);
    const result = await backupService.restoreBackup(backupId);
    writeJson(res, 200, result);
    return true;
  }

  return false;
}
