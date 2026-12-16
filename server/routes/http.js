import { readJson } from '../lib/http.js';

const LOCAL_ORIGIN_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export class ApiError extends Error {
  constructor(statusCode, code, detail = '') {
    super(code);
    this.statusCode = statusCode;
    this.code = code;
    this.detail = String(detail || '');
  }
}

export async function readRequestJson(req) {
  try {
    return await readJson(req);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new ApiError(400, 'INVALID_JSON');
    }
    throw error;
  }
}

export function validateMutatingRequest(req) {
  if (!isAllowedOrigin(req)) {
    throw new ApiError(403, 'FORBIDDEN_ORIGIN');
  }
  if (!isJsonRequest(req)) {
    throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE');
  }
}

export function validateBinaryMutatingRequest(req) {
  if (!isAllowedOrigin(req)) {
    throw new ApiError(403, 'FORBIDDEN_ORIGIN');
  }
  const contentType = getHeader(req, 'content-type').split(';', 1)[0].trim().toLowerCase();
  const supported = contentType === 'application/octet-stream'
    || contentType === 'application/json'
    || contentType === 'image/png'
    || contentType === 'text/plain'
    || contentType === 'text/yaml'
    || contentType === 'application/yaml';
  if (!supported) throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE');
}

export async function readRequestBuffer(req, { maxBytes = 96 * 1024 * 1024 } = {}) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) throw new ApiError(413, 'IMPORT_SOURCE_FILE_TOO_LARGE');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, size);
}

export function isAllowedOrigin(req) {
  const origin = getHeader(req, 'origin');
  if (!origin) return true;

  try {
    const { hostname } = new URL(origin);
    return LOCAL_ORIGIN_HOSTS.has(hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function isAllowedHost(req) {
  const rawHost = getHeader(req, 'host').trim();
  if (!rawHost) return true;
  try {
    const parsed = new URL(`http://${rawHost}`);
    const hostname = parsed.hostname.toLowerCase();
    return LOCAL_ORIGIN_HOSTS.has(hostname) || LOCAL_ORIGIN_HOSTS.has(hostname.replace(/^\[|]$/g, ''));
  } catch {
    return false;
  }
}

export function assertLocalRequestBoundary(req, { isApi = true } = {}) {
  if (!isAllowedHost(req)) {
    throw new ApiError(403, 'FORBIDDEN_HOST');
  }
  if (!isAllowedOrigin(req)) {
    throw new ApiError(403, 'FORBIDDEN_ORIGIN');
  }
  if (isApi) {
    const secFetchSite = getHeader(req, 'sec-fetch-site').trim().toLowerCase();
    if (secFetchSite === 'cross-site') {
      throw new ApiError(403, 'FORBIDDEN_CROSS_SITE');
    }
  }
}

export function getHeader(req, headerName) {
  const headers = req.headers || {};
  const lowerHeaderName = headerName.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lowerHeaderName) {
      return Array.isArray(value) ? String(value[0] || '') : String(value || '');
    }
  }
  return '';
}

function isJsonRequest(req) {
  const contentType = getHeader(req, 'content-type');
  return contentType.split(';', 1)[0].trim().toLowerCase() === 'application/json';
}
