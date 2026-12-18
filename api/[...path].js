const ALLOWED_METHODS = new Set([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS'
]);

const ALLOWED_API_PREFIXES = [
  '/api/health',
  '/api/ready',
  '/api/auth',
  '/api/categories',
  '/api/products',
  '/api/cart',
  '/api/wishlist',
  '/api/addresses',
  '/api/checkout',
  '/api/orders',
  '/api/admin'
];

const HOP_BY_HOP_REQUEST_HEADERS = new Set([
  'host',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'content-length'
]);

const HOP_BY_HOP_RESPONSE_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'content-encoding',
  'content-length',
  'set-cookie'
]);

const MAX_PROXY_BODY_BYTES = 8 * 1024 * 1024; // 8 MB (supports 7 MB admin image upload route)

/**
 * Validates the server-side configured backend origin (`BACKEND_URL`).
 * Never exposes secrets or permits insecure wildcards / embedded credentials.
 *
 * @param {string | undefined} rawOrigin
 * @param {{ nodeEnv?: string }} [options={}]
 * @returns {string}
 */
export function resolveConfiguredBackendOrigin(
  rawOrigin = process.env.BACKEND_URL || process.env.BACKEND_API_ORIGIN,
  options = {}
) {
  const trimmed = String(rawOrigin || '').trim();
  if (!trimmed) {
    throw new Error('BACKEND_URL environment variable is not configured');
  }
  if (trimmed === '*') {
    throw new Error('BACKEND_URL cannot be a wildcard (*)');
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('BACKEND_URL must be a valid URL');
  }

  if (parsed.username || parsed.password) {
    throw new Error('BACKEND_URL must not contain embedded credentials');
  }

  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV ?? 'production';
  const isLocal =
    parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (
    parsed.protocol !== 'https:' &&
    !(parsed.protocol === 'http:' && (isLocal || nodeEnv !== 'production'))
  ) {
    throw new Error('BACKEND_URL must use https:// in production');
  }

  return parsed.origin;
}

/**
 * Normalizes and validates an incoming `/api/*` request URL against path traversal,
 * protocol-relative injection, and unintended internal endpoints.
 *
 * @param {string | undefined} rawUrl
 * @returns {{ pathname: string, search: string }}
 */
export function validateProxyTargetPath(rawUrl) {
  const raw = String(rawUrl || '');
  if (!raw.startsWith('/api')) {
    throw new Error('Proxy handles /api routes exclusively');
  }

  if (
    raw.includes('\\') ||
    raw.includes('\0') ||
    /[\r\n]/.test(raw) ||
    raw.startsWith('//')
  ) {
    throw new Error('Malformed proxy request path');
  }

  let parsed;
  try {
    parsed = new URL(raw, 'https://proxy.local');
  } catch {
    throw new Error('Invalid proxy request URL');
  }

  if (parsed.origin !== 'https://proxy.local') {
    throw new Error('Cross-host path override is not permitted');
  }

  const { pathname, search } = parsed;
  const normalizedLower = decodeSafe(pathname).toLowerCase();

  if (
    normalizedLower.includes('..') ||
    normalizedLower.includes('//') ||
    normalizedLower.includes('@') ||
    normalizedLower === '/api' ||
    normalizedLower === '/api/'
  ) {
    throw new Error('Disallowed API path');
  }

  const isAllowed = ALLOWED_API_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
  if (!isAllowed) {
    throw new Error(`Endpoint prefix is not exposed by storefront proxy: ${pathname}`);
  }

  return { pathname, search };
}

function decodeSafe(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Strips any upstream `Domain=` attribute so cookies are always host-only scoped
 * strictly to the browser-visible Vercel frontend origin.
 *
 * @param {string} cookieHeader
 * @returns {string}
 */
export function sanitizeProxiedSetCookie(cookieHeader) {
  return String(cookieHeader)
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !/^domain=/i.test(part))
    .join('; ');
}

async function readRequestBodyBuffer(req) {
  if (req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) return req.body;
    if (typeof req.body === 'string') return Buffer.from(req.body, 'utf8');
    return Buffer.from(JSON.stringify(req.body), 'utf8');
  }

  if (typeof req[Symbol.asyncIterator] !== 'function') {
    return undefined;
  }

  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_PROXY_BODY_BYTES) {
      const err = new Error('Request payload exceeds maximum proxy limit');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(buf);
  }

  return chunks.length > 0 ? Buffer.concat(chunks) : undefined;
}

function buildUpstreamHeaders(reqHeaders = {}) {
  const headers = new Headers();

  for (const [key, value] of Object.entries(reqHeaders)) {
    if (value === undefined || value === null) continue;
    const lowerKey = key.toLowerCase();
    if (HOP_BY_HOP_REQUEST_HEADERS.has(lowerKey)) {
      continue;
    }
    if (Array.isArray(value)) {
      headers.set(key, value.join(', '));
    } else {
      headers.set(key, String(value));
    }
  }

  return headers;
}

/**
 * Same-origin Vercel Serverless API Proxy (`/api/*` -> `BACKEND_URL/api/*`).
 * Keeps browser auth & CSRF cookies first-party on the frontend origin while
 * forwarding HTTP methods, query strings, bodies, CSRF/idempotency headers, and Set-Cookie.
 */
export function createVercelApiProxyHandler(dependencies = {}) {
  const fetchImpl = dependencies.fetchImpl || globalThis.fetch;
  const getBackendOrigin =
    dependencies.getBackendOrigin || (() => resolveConfiguredBackendOrigin());

  return async function vercelApiProxyHandler(req, res) {
    const method = String(req.method || 'GET').toUpperCase();
    if (!ALLOWED_METHODS.has(method)) {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ success: false, message: 'Method not allowed' }));
      return;
    }

    let backendOrigin;
    try {
      backendOrigin = getBackendOrigin();
    } catch (err) {
      res.statusCode = 503;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          success: false,
          message: 'API proxy backend origin is not configured',
          detail: err.message
        })
      );
      return;
    }

    let target;
    try {
      target = validateProxyTargetPath(req.url);
    } catch (err) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          success: false,
          message: 'Requested API route is not available',
          detail: err.message
        })
      );
      return;
    }

    const upstreamUrl = new URL(`${target.pathname}${target.search}`, backendOrigin);
    if (upstreamUrl.origin !== backendOrigin) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ success: false, message: 'Invalid upstream target origin' }));
      return;
    }

    let requestBody;
    if (method !== 'GET' && method !== 'HEAD') {
      try {
        requestBody = await readRequestBodyBuffer(req);
      } catch (err) {
        res.statusCode = err.statusCode || 400;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ success: false, message: err.message }));
        return;
      }
    }

    const upstreamHeaders = buildUpstreamHeaders(req.headers);

    let upstreamRes;
    try {
      upstreamRes = await fetchImpl(upstreamUrl.toString(), {
        method,
        headers: upstreamHeaders,
        body: requestBody,
        redirect: 'manual'
      });
    } catch {
      res.statusCode = 502;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          success: false,
          message: 'Unable to reach upstream API service'
        })
      );
      return;
    }

    res.statusCode = upstreamRes.status;

    for (const [key, value] of upstreamRes.headers.entries()) {
      if (HOP_BY_HOP_RESPONSE_HEADERS.has(key.toLowerCase())) {
        continue;
      }
      res.setHeader(key, value);
    }

    const rawSetCookies =
      typeof upstreamRes.headers.getSetCookie === 'function'
        ? upstreamRes.headers.getSetCookie()
        : [];
    if (rawSetCookies.length > 0) {
      res.setHeader(
        'set-cookie',
        rawSetCookies.map((cookie) => sanitizeProxiedSetCookie(cookie))
      );
    }

    if (method === 'HEAD' || upstreamRes.status === 204 || upstreamRes.status === 304) {
      res.end();
      return;
    }

    const responseBuffer = Buffer.from(await upstreamRes.arrayBuffer());
    res.end(responseBuffer);
  };
}

export default createVercelApiProxyHandler();
