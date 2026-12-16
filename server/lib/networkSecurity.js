import dns from 'node:dns/promises';
import { isIP } from 'node:net';
import { ApiError } from '../routes/http.js';

const PROXY_IMAGE_ALLOWED_PROTOCOLS = new Set(['https:']);
const PROXY_IMAGE_BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata.aws.internal'
]);

const SAFE_PROXY_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/x-icon',
  'image/vnd.microsoft.icon'
]);

export function isPrivateOrReservedIp(ip) {
  let normalized = String(ip || '').trim().toLowerCase();
  if (!normalized) return true;

  // Strip IPv6 zone index if present (e.g., fe80::1%lo0)
  const zoneIndex = normalized.indexOf('%');
  if (zoneIndex !== -1) normalized = normalized.slice(0, zoneIndex);

  const mappedIpv4 = extractMappedIpv4(normalized);
  if (mappedIpv4) normalized = mappedIpv4;

  const version = isIP(normalized);
  if (version === 4) {
    const octets = normalized.split('.').map(Number);
    if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
      return true;
    }
    const [a, b, c] = octets;
    if (a === 0) return true; // 0.0.0.0/8 ("this network")
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT / Tailscale)
    if (a === 127) return true; // 127.0.0.0/8
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }

  if (version === 6) {
    if (normalized === '::' || normalized === '::1') return true;
    const firstWord = normalized.split(':')[0] || '0';
    if (/^f[cd][0-9a-f]{0,2}$/.test(firstWord) && firstWord.length >= 3) return true; // fc00::/7
    if (/^fe[89ab][0-9a-f]?$/.test(firstWord) && firstWord.length >= 3) return true; // fe80::/10
    if (/^ff[0-9a-f]{2}$/.test(firstWord)) return true; // ff00::/8 multicast
    if (normalized === '0:0:0:0:0:0:0:0' || normalized === '0:0:0:0:0:0:0:1') return true;
    return false;
  }

  return true;
}

export function parseProxyImageUrl(targetUrl) {
  if (!targetUrl || typeof targetUrl !== 'string') {
    throw new ApiError(400, 'INVALID_URL');
  }
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    throw new ApiError(400, 'INVALID_URL');
  }
  if (!PROXY_IMAGE_ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw new ApiError(400, 'INVALID_URL');
  }
  let hostname = parsed.hostname.toLowerCase().replace(/^\[|]$/g, '');
  const mapped = extractMappedIpv4(hostname);
  if (mapped) hostname = mapped;

  if (!hostname || PROXY_IMAGE_BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith('.localhost')) {
    throw new ApiError(400, 'INVALID_URL');
  }
  if (isIP(hostname) !== 0 && isPrivateOrReservedIp(hostname)) {
    throw new ApiError(400, 'INVALID_URL');
  }
  return parsed;
}

export async function resolveAndValidateProxyTarget(targetUrl, { dnsLookup = dns.lookup } = {}) {
  const parsed = parseProxyImageUrl(targetUrl);
  let hostname = parsed.hostname.toLowerCase().replace(/^\[|]$/g, '');
  const mapped = extractMappedIpv4(hostname);
  if (mapped) hostname = mapped;

  if (isIP(hostname) === 0 && typeof dnsLookup === 'function') {
    let records;
    try {
      records = await dnsLookup(hostname, { all: true, verbatim: true });
    } catch {
      throw new ApiError(502, 'PROXY_DNS_FAILED');
    }
    const list = Array.isArray(records) ? records : (records ? [records] : []);
    if (!list.length) {
      throw new ApiError(400, 'INVALID_URL');
    }
    for (const entry of list) {
      const address = typeof entry === 'string' ? entry : entry?.address;
      if (!address || isPrivateOrReservedIp(address)) {
        throw new ApiError(400, 'INVALID_URL');
      }
    }
  }

  return parsed;
}

export function resolveSafeProxyImageMime(contentTypeHeader, buffer) {
  const normalized = String(contentTypeHeader || '').split(';', 1)[0].trim().toLowerCase();
  if (SAFE_PROXY_IMAGE_MIMES.has(normalized)) {
    return normalized === 'image/jpg' ? 'image/jpeg' : normalized;
  }
  if (!normalized || normalized === 'application/octet-stream' || normalized === 'binary/octet-stream') {
    const sniffed = sniffRasterImageMime(buffer);
    if (sniffed) return sniffed;
  }
  throw new ApiError(415, 'UNSUPPORTED_PROXY_CONTENT_TYPE');
}

function sniffRasterImageMime(buffer) {
  if (!buffer || buffer.length < 4) return '';
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  // PNG: 89 50 4E 47
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // GIF: GIF8
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return 'image/gif';
  }
  // WEBP: RIFF....WEBP
  if (
    bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return '';
}

function extractMappedIpv4(hostname) {
  const mappedIpv4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(hostname);
  if (mappedIpv4) return mappedIpv4[1];
  const mappedIpv4Hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(hostname);
  if (mappedIpv4Hex) {
    const high = Number.parseInt(mappedIpv4Hex[1], 16);
    const low = Number.parseInt(mappedIpv4Hex[2], 16);
    return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
  }
  return '';
}
