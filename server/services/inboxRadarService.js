import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ApiError } from '../routes/http.js';
import { lookupMimeType } from '../lib/mimeTypes.js';
import {
  extractCharacterCreatorNotes,
  extractPlaybookFromText,
  hasPlaybookContent,
  matchPlaybookPresets,
  mergeCardPlaybooks,
  normalizeCardPlaybook
} from '../resources/cardPlaybook.js';
import {
  buildSmartInboxBundles,
  hasRoleplayPngSignature
} from '../resources/inboxPairingEngine.js';

const INBOX_CONFIG_REL_PATH = 'config/inbox-radar.local.json';
const SUPPORTED_EXTS = new Set(['.png', '.charx', '.json', '.yaml', '.yml']);
const MAX_SCAN_FILE_BYTES = 64 * 1024 * 1024;
const FORBIDDEN_SYSTEM_PREFIXES = ['/etc', '/usr', '/bin', '/sbin', '/System', '/Library', '/private/etc', '/var/log', '/var/db', '/var/root', '/private/var/db', '/private/var/root'];
const FORBIDDEN_CREDENTIAL_SEGMENTS = new Set(['.ssh', '.aws', '.gnupg', '.kube']);
const COMPANION_COMMIT_KINDS = new Set(['prompt-preset', 'regex-preset', 'prompt-module', 'world-book']);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const IGNORED_SUBDIR_NAMES = new Set(['node_modules', '__macosx']);
const IGNORED_SUBDIR_SUFFIXES = ['_files', '.files', '.download', '.app'];

function shouldSkipSubdir(name = '') {
  const lower = String(name || '').toLowerCase();
  if (!lower || lower.startsWith('.')) return true;
  if (IGNORED_SUBDIR_NAMES.has(lower)) return true;
  return IGNORED_SUBDIR_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

async function resolveSafeInboxFile(baseDir, rawRelPath) {
  const normalized = String(rawRelPath || '').replaceAll('\\', '/').trim();
  if (!normalized || path.isAbsolute(normalized) || normalized.startsWith('/')) {
    throw new ApiError(400, 'INBOX_FILE_NAME_INVALID');
  }
  const segments = normalized.split('/');
  if (segments.length > 2 || segments.some((seg) => !seg || seg === '.' || seg === '..' || seg.startsWith('.'))) {
    throw new ApiError(400, 'INBOX_FILE_NAME_INVALID');
  }
  const resolvedBase = path.resolve(baseDir);
  const prefix = `${resolvedBase}${path.sep}`;
  const fullPath = path.resolve(resolvedBase, ...segments);
  if (!fullPath.startsWith(prefix)) {
    throw new ApiError(403, 'INBOX_FILE_PATH_FORBIDDEN');
  }
  const realPath = await fs.realpath(fullPath).catch(() => null);
  if (!realPath) {
    throw new ApiError(404, 'INBOX_FILE_NOT_FOUND', `未找到文件：${normalized}`);
  }
  if (!realPath.startsWith(prefix)) {
    throw new ApiError(403, 'INBOX_FILE_PATH_FORBIDDEN');
  }
  return { relPath: segments.join('/'), baseName: segments.at(-1), fullPath: realPath };
}

function defaultInboxConfig() {
  return {
    watchDir: '~/Downloads',
    autoScanOnLaunch: true,
    maxScanFiles: 100,
    dismissedKeys: []
  };
}

function expandHomeDir(rawDir) {
  const input = String(rawDir || '').trim();
  if (!input) return path.join(os.homedir(), 'Downloads');
  if (input === '~') return os.homedir();
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    return path.join(os.homedir(), input.slice(2));
  }
  return input;
}

function isPathForbidden(resolvedPath) {
  const normalized = path.resolve(resolvedPath).replaceAll('\\', '/');
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length < 2) return true;
  if (normalized === '/var' || normalized === '/private/var') return true;
  if (FORBIDDEN_SYSTEM_PREFIXES.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`))) {
    return true;
  }
  if (segments.some((seg) => FORBIDDEN_CREDENTIAL_SEGMENTS.has(seg))) {
    return true;
  }
  return false;
}

function summarizePreviewMetadata(preview = {}, source = {}, extra = {}) {
  const summary = preview.summary || {};
  const inspection = preview.inspection || {};
  const kind = String(preview.kind || '');
  const title = summary.characterName || preview.title || source.fileName || '未命名资产';
  const extractedPlaybook = kind === 'character-card'
    ? extractPlaybookFromText(extractCharacterCreatorNotes(preview.importData?.characterCard))
    : null;
  const securityRequired = Boolean(inspection.resources?.some((res) => res?.diagnostics?.executionRisks?.length && res?.verdict !== 'ready')
    || inspection.verdict === 'blocked');

  return {
    key: extra.key || source.fileName || '',
    fileName: String(source.fileName || ''),
    uploadId: extra.uploadId || '',
    kind,
    title,
    size: Number(extra.size || 0),
    mtimeMs: Number(extra.mtimeMs || 0),
    modifiedAt: extra.mtimeMs ? new Date(extra.mtimeMs).toISOString() : '',
    thumbnailUrl: extra.thumbnailUrl || '',
    status: extra.status || 'new',
    verdict: inspection.verdict || 'ready',
    updateCount: Number(inspection.updateCount || 0),
    score: Number(inspection.score || inspection.resources?.[0]?.diagnostics?.score || 0),
    worldBookCount: Number(summary.worldBookCount || 0),
    promptModuleCount: Number(summary.promptModuleCount || 0),
    regexScriptCount: Number(summary.regexScriptCount || 0),
    recommendedModel: extractedPlaybook?.recommendedModel || '',
    recommendedPresetNames: extractedPlaybook?.recommendedPresetNames || [],
    extractedPlaybook,
    securityRequired,
    summary: {
      characterName: summary.characterName || '',
      spec: summary.spec || '',
      declaredGenre: summary.declaredGenre || '',
      tags: Array.isArray(summary.tags) ? summary.tags.slice(0, 8) : []
    },
    inspectionSummary: {
      verdict: inspection.verdict || 'ready',
      updateCount: Number(inspection.updateCount || 0),
      blockedReasons: Array.isArray(inspection.blockers) ? inspection.blockers.slice(0, 4) : []
    }
  };
}

function indexResourcesByFingerprint(resources = []) {
  const map = new Map();
  for (const item of Array.isArray(resources) ? resources : []) {
    const fp = String(item?.fingerprint || '');
    if (!fp) continue;
    if (!map.has(fp)) map.set(fp, []);
    map.get(fp).push(item);
  }
  return map;
}

function isPreviewAlreadyImported(inspection = {}, ext = '', existingByFingerprint = new Map()) {
  if (inspection.verdict === 'duplicate') return true;
  const resources = Array.isArray(inspection.resources) ? inspection.resources : [];
  if (!resources.length) return false;
  return resources.every((res) => {
    const fp = String(res?.fingerprint || '');
    if (!fp || !existingByFingerprint.has(fp)) return false;
    if (res.kind === 'character' && ext === '.png') {
      const matches = existingByFingerprint.get(fp) || [];
      return matches.some((item) => Boolean(item?.payload?.portrait?.assetId || item?.payload?.portrait?.url));
    }
    return true;
  });
}

export class InboxRadarService {
  constructor({
    store,
    assetService,
    configService,
    sessionService,
    resourceLibraryService,
    previewImport,
    commitImport,
    importUploadService = null,
    now = () => new Date()
  }) {
    this.store = store;
    this.assetService = assetService;
    this.configService = configService;
    this.sessionService = sessionService;
    this.resourceLibraryService = resourceLibraryService;
    this.previewImport = previewImport;
    this.commitImport = commitImport;
    this.importUploadService = importUploadService;
    this.now = now;
    this.parseCache = new Map();
  }

  async getConfig() {
    const saved = await this.store.read(INBOX_CONFIG_REL_PATH, defaultInboxConfig());
    const defaults = defaultInboxConfig();
    return {
      watchDir: String(saved?.watchDir || defaults.watchDir).trim() || defaults.watchDir,
      autoScanOnLaunch: saved?.autoScanOnLaunch !== false,
      maxScanFiles: Math.min(200, Math.max(10, Number(saved?.maxScanFiles || defaults.maxScanFiles))),
      dismissedKeys: Array.isArray(saved?.dismissedKeys) ? [...new Set(saved.dismissedKeys.map(String))] : []
    };
  }

  async updateConfig(patch = {}) {
    const current = await this.getConfig();
    const nextWatchDir = patch.watchDir !== undefined ? String(patch.watchDir || '').trim() : current.watchDir;
    if (patch.watchDir !== undefined) {
      await this.resolveSafeWatchDir(nextWatchDir, { strict: true });
    }
    const next = {
      ...current,
      watchDir: nextWatchDir || current.watchDir,
      autoScanOnLaunch: patch.autoScanOnLaunch === undefined ? current.autoScanOnLaunch : patch.autoScanOnLaunch === true,
      maxScanFiles: patch.maxScanFiles === undefined
        ? current.maxScanFiles
        : Math.min(200, Math.max(10, Number(patch.maxScanFiles) || current.maxScanFiles))
    };
    await this.store.write(INBOX_CONFIG_REL_PATH, next);
    return this.scanInbox();
  }

  async dismissItems({ keys = [], restoreKeys = [], clearAll = false } = {}) {
    const current = await this.getConfig();
    let dismissed = new Set(clearAll ? [] : current.dismissedKeys);
    if (Array.isArray(keys)) {
      keys.map(String).filter(Boolean).forEach((k) => dismissed.add(k));
    }
    if (Array.isArray(restoreKeys)) {
      restoreKeys.map(String).filter(Boolean).forEach((k) => dismissed.delete(k));
    }
    const next = { ...current, dismissedKeys: [...dismissed].slice(-500) };
    await this.store.write(INBOX_CONFIG_REL_PATH, next);
    return this.scanInbox();
  }

  async resolveSafeWatchDir(rawDir, { strict = false } = {}) {
    const expanded = expandHomeDir(rawDir);
    const resolved = path.resolve(expanded);
    if (isPathForbidden(resolved)) {
      if (strict) throw new ApiError(403, 'INBOX_WATCH_DIR_FORBIDDEN', '出于安全边界保护，禁止扫描系统或凭据目录');
      return { available: false, reason: '受限系统目录，禁止扫描', resolvedPath: resolved };
    }
    try {
      const realPath = await fs.realpath(resolved);
      if (isPathForbidden(realPath)) {
        if (strict) throw new ApiError(403, 'INBOX_WATCH_DIR_FORBIDDEN', '出于安全边界保护，禁止扫描系统或凭据目录');
        return { available: false, reason: '受限系统目录，禁止扫描', resolvedPath: realPath };
      }
      const stat = await fs.stat(realPath);
      if (!stat.isDirectory()) {
        if (strict) throw new ApiError(400, 'INBOX_WATCH_DIR_NOT_DIRECTORY', '指定路径不是文件夹');
        return { available: false, reason: '指定路径不是文件夹', resolvedPath: realPath };
      }
      return { available: true, resolvedPath: realPath, reason: '' };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (strict) throw new ApiError(400, 'INBOX_WATCH_DIR_NOT_FOUND', '指定的收件箱目录不存在');
      return { available: false, reason: '目录不存在或不可读取', resolvedPath: resolved };
    }
  }

  async _readCandidatePreview(fullPath, fileName, stat) {
    const cacheKey = `${fullPath}:${stat.size}:${Math.trunc(stat.mtimeMs)}`;
    const cached = this.parseCache.get(cacheKey);
    if (cached) return cached;

    const ext = path.extname(fileName).toLowerCase();
    const bytes = await fs.readFile(fullPath);
    if (!bytes.length) return null;

    // 毫秒级拦截普通 PNG 截图，避免做整文件角色卡解码
    if (ext === '.png' && !hasRoleplayPngSignature(bytes)) {
      this._rememberCache(cacheKey, null);
      return null;
    }

    const mimeType = lookupMimeType(fileName) || (ext === '.png' ? 'image/png' : 'application/json');
    const payload = { fileName, mimeType, data: bytes };
    let preview;
    try {
      preview = this.previewImport(payload);
    } catch {
      this._rememberCache(cacheKey, null);
      return null;
    }
    const entry = { payload, preview };
    this._rememberCache(cacheKey, entry);
    return entry;
  }

  _rememberCache(key, value) {
    if (this.parseCache.size >= 300) {
      const oldestKey = this.parseCache.keys().next().value;
      this.parseCache.delete(oldestKey);
    }
    this.parseCache.set(key, value);
  }

  async scanInbox({ includeImported = false } = {}) {
    const config = await this.getConfig();
    const dirState = await this.resolveSafeWatchDir(config.watchDir, { strict: false });
    const libraryResources = await this.resourceLibraryService.listResources();

    if (!dirState.available) {
      return {
        config: { watchDir: config.watchDir, resolvedDir: dirState.resolvedPath, autoScanOnLaunch: config.autoScanOnLaunch },
        available: false,
        reason: dirState.reason,
        scannedAt: this.now().toISOString(),
        summary: { actionableCount: 0, newCount: 0, upgradeCount: 0, bundleCount: 0, importedCount: 0, dismissedCount: 0 },
        bundles: [],
        unbundledItems: [],
        items: []
      };
    }

    const dirents = await fs.readdir(dirState.resolvedPath, { withFileTypes: true });
    const fileCandidates = [];
    const pushCandidate = async (relKey, fileName, fullPath, ext) => {
      try {
        const stat = await fs.stat(fullPath);
        if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_SCAN_FILE_BYTES) return;
        fileCandidates.push({ relKey, fileName, fullPath, ext, stat });
      } catch {
        // 跳过正在写入或临时消失的下载文件
      }
    };
    for (const dirent of dirents) {
      if (dirent.name.startsWith('.')) continue;
      const fullPath = path.join(dirState.resolvedPath, dirent.name);
      if (dirent.isFile()) {
        const ext = path.extname(dirent.name).toLowerCase();
        if (SUPPORTED_EXTS.has(ext)) await pushCandidate(dirent.name, dirent.name, fullPath, ext);
      } else if (dirent.isDirectory() && !shouldSkipSubdir(dirent.name)) {
        const subEntries = await fs.readdir(fullPath, { withFileTypes: true }).catch(() => []);
        for (const subEntry of subEntries) {
          if (!subEntry.isFile() || subEntry.name.startsWith('.')) continue;
          const ext = path.extname(subEntry.name).toLowerCase();
          if (!SUPPORTED_EXTS.has(ext)) continue;
          await pushCandidate(
            `${dirent.name}/${subEntry.name}`,
            subEntry.name,
            path.join(fullPath, subEntry.name),
            ext
          );
        }
      }
    }

    fileCandidates.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
    const bounded = fileCandidates.slice(0, config.maxScanFiles);
    const dismissedSet = new Set(config.dismissedKeys);
    const existingByFingerprint = indexResourcesByFingerprint(libraryResources);
    const scannedItems = [];

    for (const candidate of bounded) {
      const parsed = await this._readCandidatePreview(candidate.fullPath, candidate.fileName, candidate.stat);
      if (!parsed) continue;
      const source = { site: 'inbox-radar', fileName: candidate.fileName, inboxKey: candidate.relKey };
      const inspection = await this.resourceLibraryService.inspectPreview(parsed.preview, source);
      const enrichedPreview = { ...parsed.preview, inspection };
      const fingerprint = String(inspection.resources?.[0]?.fingerprint || '');
      const dismissKey = fingerprint || candidate.relKey;

      let status = 'new';
      if (dismissedSet.has(dismissKey) || dismissedSet.has(candidate.relKey) || dismissedSet.has(candidate.fileName)) {
        status = 'dismissed';
      } else if (inspection.verdict === 'blocked') {
        status = 'blocked';
      } else if (isPreviewAlreadyImported(inspection, candidate.ext, existingByFingerprint)) {
        status = 'imported';
      } else if (Number(inspection.updateCount || 0) > 0) {
        status = 'upgrade';
      }

      const thumbnailUrl = candidate.ext === '.png'
        ? `/api/inbox/thumbnail?fileName=${encodeURIComponent(candidate.relKey)}&v=${Math.trunc(candidate.stat.mtimeMs)}`
        : '';

      scannedItems.push({
        ...summarizePreviewMetadata(enrichedPreview, { ...source, fileName: candidate.relKey }, {
          key: candidate.relKey,
          size: candidate.stat.size,
          mtimeMs: candidate.stat.mtimeMs,
          thumbnailUrl,
          status
        }),
        dismissKey
      });
    }

    const { bundles, unbundledItems } = buildSmartInboxBundles(scannedItems, libraryResources);
    const newCount = scannedItems.filter((item) => item.status === 'new').length;
    const upgradeCount = scannedItems.filter((item) => item.status === 'upgrade').length;
    const importedCount = scannedItems.filter((item) => item.status === 'imported').length;
    const dismissedCount = scannedItems.filter((item) => item.status === 'dismissed').length;
    const visibleItems = includeImported
      ? scannedItems
      : scannedItems.filter((item) => item.status === 'new' || item.status === 'upgrade' || item.status === 'blocked');

    return {
      config: { watchDir: config.watchDir, resolvedDir: dirState.resolvedPath, autoScanOnLaunch: config.autoScanOnLaunch },
      available: true,
      reason: '',
      scannedAt: this.now().toISOString(),
      summary: {
        actionableCount: newCount + upgradeCount,
        newCount,
        upgradeCount,
        bundleCount: bundles.length,
        importedCount,
        dismissedCount
      },
      bundles,
      unbundledItems,
      items: visibleItems
    };
  }

  async readThumbnail(fileName) {
    const config = await this.getConfig();
    const dirState = await this.resolveSafeWatchDir(config.watchDir, { strict: true });
    const safeFile = await resolveSafeInboxFile(dirState.resolvedPath, fileName);
    if (path.extname(safeFile.baseName).toLowerCase() !== '.png') {
      throw new ApiError(400, 'INBOX_THUMBNAIL_INVALID');
    }
    let bytes;
    try {
      bytes = await fs.readFile(safeFile.fullPath);
    } catch {
      throw new ApiError(404, 'INBOX_THUMBNAIL_NOT_FOUND');
    }
    if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE) || !hasRoleplayPngSignature(bytes)) {
      throw new ApiError(403, 'INBOX_THUMBNAIL_NOT_ROLEPLAY_CARD');
    }
    return bytes;
  }

  async stageBatchPreview({ uploadIds = [], playbookNote = '' } = {}) {
    if (!this.importUploadService) throw new ApiError(500, 'UPLOAD_SERVICE_UNAVAILABLE');
    const cleanIds = [...new Set((Array.isArray(uploadIds) ? uploadIds : []).map(String).filter(Boolean))];
    if (!cleanIds.length) throw new ApiError(400, 'INBOX_BATCH_EMPTY');

    const nowMs = this.now().getTime();
    const libraryResources = await this.resourceLibraryService.listResources();
    const existingByFingerprint = indexResourcesByFingerprint(libraryResources);
    const items = [];

    for (const uploadId of cleanIds) {
      const staged = this.importUploadService.get(uploadId);
      if (!staged) throw new ApiError(410, 'IMPORT_UPLOAD_EXPIRED');
      const source = { ...staged.source, site: staged.source?.site || 'drag-drop', playbookNote };
      const preview = this.previewImport(staged.payload);
      preview.inspection = await this.resourceLibraryService.inspectPreview(preview, source);
      const ext = path.extname(staged.fileName || '').toLowerCase();
      let status = 'new';
      if (preview.inspection?.verdict === 'blocked') {
        status = 'blocked';
      } else if (isPreviewAlreadyImported(preview.inspection, ext, existingByFingerprint)) {
        status = 'imported';
      } else if (Number(preview.inspection?.updateCount || 0) > 0) {
        status = 'upgrade';
      }

      items.push(summarizePreviewMetadata(preview, source, {
        key: uploadId,
        uploadId,
        size: staged.size,
        mtimeMs: nowMs,
        status
      }));
    }

    const { bundles, unbundledItems } = buildSmartInboxBundles(items, libraryResources);
    return { items, bundles, unbundledItems };
  }

  async ingestBatch({ fileNames = [], uploadIds = [], playbookNote = '', autoBindPlaybook = true } = {}) {
    const entries = await this._resolveIngestEntries({ fileNames, uploadIds });
    if (!entries.length) throw new ApiError(400, 'INBOX_INGEST_EMPTY');

    const prepared = [];
    for (const entry of entries) {
      const preview = this.previewImport(entry.payload);
      prepared.push({ ...entry, kind: preview.kind });
    }

    // 第一阶段：先入库预设、世界书与正则，再入库角色卡与内容包，确保 ID 已落盘可供配方绑定
    const ordered = [
      ...prepared.filter((item) => COMPANION_COMMIT_KINDS.has(item.kind)),
      ...prepared.filter((item) => !COMPANION_COMMIT_KINDS.has(item.kind))
    ];

    const results = [];
    const ingestedPromptIds = new Set();
    const ingestedWorldBookIds = new Set();
    const characterResources = [];
    let created = 0;
    let updated = 0;
    let duplicates = 0;

    for (const item of ordered) {
      const source = item.kind === 'character-card' && playbookNote
        ? { ...item.source, playbookNote }
        : item.source;
      const result = await this.commitImport({
        assetService: this.assetService,
        configService: this.configService,
        sessionService: this.sessionService,
        resourceLibraryService: this.resourceLibraryService,
        body: { payload: item.payload, source, applyToActiveConfig: false }
      });
      if (item.uploadId && this.importUploadService) {
        this.importUploadService.remove(item.uploadId);
      }

      const resources = Array.isArray(result.libraryResources) ? result.libraryResources : [];
      for (const res of resources) {
        if (res.importStatus === 'created') created += 1;
        else if (res.importStatus === 'updated') updated += 1;
        else duplicates += 1;

        if (res.kind === 'prompt' || res.kind === 'prompt-bundle') ingestedPromptIds.add(res.id);
        if (res.kind === 'worldbook') ingestedWorldBookIds.add(res.id);
        if (res.kind === 'character') characterResources.push(res);
      }
      results.push({
        key: item.key,
        fileName: item.fileName,
        kind: item.kind,
        applyMode: result.applyMode,
        libraryResources: resources.map((res) => ({ id: res.id, kind: res.kind, title: res.title, importStatus: res.importStatus }))
      });
    }

    const boundCharacterIds = [];
    if (autoBindPlaybook && characterResources.length) {
      const allResources = await this.resourceLibraryService.listResources();
      for (const charRes of characterResources) {
        const stored = await this.resourceLibraryService.getResource(charRes.id);
        const existingPlaybook = normalizeCardPlaybook(stored?.playbook || charRes.playbook || {});
        const fromNotes = extractPlaybookFromText(
          `${playbookNote || ''}\n${extractCharacterCreatorNotes(stored?.payload || charRes.payload || {})}`
        );
        const basePlaybook = mergeCardPlaybooks(existingPlaybook, fromNotes);
        const matched = matchPlaybookPresets(basePlaybook, allResources);
        const matchedPromptIds = [...matched.boundPrompts, ...matched.matchedPrompts].map((item) => item.id);
        const nextPromptIds = [...new Set([
          ...(basePlaybook.preferredPromptIds || []),
          ...matchedPromptIds,
          ...ingestedPromptIds
        ])];
        const nextWorldBookIds = [...new Set([
          ...(basePlaybook.preferredWorldBookIds || []),
          ...ingestedWorldBookIds
        ])];
        const finalPlaybook = normalizeCardPlaybook({
          ...basePlaybook,
          preferredPromptIds: nextPromptIds,
          preferredWorldBookIds: nextWorldBookIds
        });
        if (hasPlaybookContent(finalPlaybook)) {
          await this.resourceLibraryService.updateResourceMetadata(charRes.id, { playbook: finalPlaybook });
          boundCharacterIds.push(charRes.id);
        }
      }
    }

    return {
      results,
      summary: {
        total: ordered.length,
        created,
        updated,
        duplicates,
        boundCharacterIds,
        primaryCharacterResourceId: characterResources[0]?.id || ''
      }
    };
  }

  async _resolveIngestEntries({ fileNames = [], uploadIds = [] }) {
    const entries = [];
    const seen = new Set();

    const cleanFiles = [...new Set((Array.isArray(fileNames) ? fileNames : []).map(String).filter(Boolean))];
    if (cleanFiles.length) {
      const config = await this.getConfig();
      const dirState = await this.resolveSafeWatchDir(config.watchDir, { strict: true });
      for (const fileName of cleanFiles) {
        const safeFile = await resolveSafeInboxFile(dirState.resolvedPath, fileName);
        const uniqueKey = `file:${safeFile.relPath}`;
        if (seen.has(uniqueKey)) continue;
        seen.add(uniqueKey);
        const stat = await fs.stat(safeFile.fullPath).catch(() => null);
        if (!stat?.isFile()) throw new ApiError(404, 'INBOX_FILE_NOT_FOUND', `未找到文件：${safeFile.relPath}`);
        const bytes = await fs.readFile(safeFile.fullPath);
        const mimeType = lookupMimeType(safeFile.baseName) || 'application/octet-stream';
        entries.push({
          key: safeFile.relPath,
          fileName: safeFile.baseName,
          uploadId: '',
          payload: { fileName: safeFile.baseName, mimeType, data: bytes },
          source: { site: 'inbox-radar', fileName: safeFile.baseName, inboxKey: safeFile.relPath }
        });
      }
    }

    const cleanUploads = [...new Set((Array.isArray(uploadIds) ? uploadIds : []).map(String).filter(Boolean))];
    if (cleanUploads.length) {
      if (!this.importUploadService) throw new ApiError(500, 'UPLOAD_SERVICE_UNAVAILABLE');
      for (const uploadId of cleanUploads) {
        const uniqueKey = `upload:${uploadId}`;
        if (seen.has(uniqueKey)) continue;
        seen.add(uniqueKey);
        const staged = this.importUploadService.get(uploadId);
        if (!staged) throw new ApiError(410, 'IMPORT_UPLOAD_EXPIRED');
        entries.push({
          key: uploadId,
          fileName: staged.fileName,
          uploadId,
          payload: staged.payload,
          source: { ...staged.source, site: staged.source?.site || 'drag-drop' }
        });
      }
    }

    return entries;
  }
}
