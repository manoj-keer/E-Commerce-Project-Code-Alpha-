import { FRONTEND_CONFIG } from '../config/env.js';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const FORBIDDEN_STORAGE_TOKEN_KEYS = [
  'token',
  'accessToken',
  'refreshToken',
  'csrfToken',
  'ca_access_token',
  'ca_refresh_token',
  'ca_csrf_nonce',
  'jwt',
  'auth_token'
];

export const CANONICAL_CSRF_ENDPOINT = '/api/auth/csrf';

/**
 * In-memory CSRF token holder.
 * Hydrated from `/api/auth/csrf`, `/api/auth/session`, `/api/auth/login`, `/api/auth/register`,
 * or `X-CSRF-Token` response headers.
 *
 * Security Invariant:
 * - Access tokens and refresh tokens are stored strictly in `HttpOnly` cookies by the backend.
 * - Never store access tokens or refresh tokens in `localStorage` or `sessionStorage`.
 */
let inMemoryCsrfToken = null;

/**
 * Removes any legacy or accidental auth token keys from browser storage to guarantee
 * zero token persistence in `localStorage` or `sessionStorage`.
 */
export function enforceZeroBrowserTokenStorage() {
  try {
    const ls =
      (typeof window !== 'undefined' && window.localStorage) ||
      globalThis.localStorage;
    const ss =
      (typeof window !== 'undefined' && window.sessionStorage) ||
      globalThis.sessionStorage;

    for (const key of FORBIDDEN_STORAGE_TOKEN_KEYS) {
      ls?.removeItem?.(key);
      ss?.removeItem?.(key);
    }
  } catch {
    // Ignore storage access errors in restricted private contexts
  }
}

export function getCsrfToken() {
  return inMemoryCsrfToken;
}

export function setCsrfToken(token) {
  if (token === null) {
    inMemoryCsrfToken = null;
    return;
  }
  if (typeof token === 'string' && token.trim().length > 0) {
    inMemoryCsrfToken = token.trim();
  }
}

export class ApiClientError extends Error {
  /**
   * @param {string} message
   * @param {object} [options={}]
   * @param {number} [options.status=0]
   * @param {string} [options.requestId]
   * @param {object} [options.details]
   * @param {boolean} [options.isNetworkError=false]
   */
  constructor(message, options = {}) {
    super(message);
    this.name = 'ApiClientError';
    this.status = options.status ?? 0;
    this.requestId = options.requestId || null;
    this.details = options.details || null;
    this.isNetworkError = Boolean(options.isNetworkError);
  }
}

/**
 * Builds a complete URL with optional query parameters against `FRONTEND_CONFIG.apiBaseUrl`.
 *
 * @param {string} path
 * @param {Record<string, string | number | boolean | null | undefined>} [query]
 * @returns {string}
 */
export function buildApiUrl(path, query) {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const baseUrl = `${FRONTEND_CONFIG.apiBaseUrl}${normalizedPath}`;

  if (!query || typeof query !== 'object') {
    return baseUrl;
  }

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') {
      params.set(key, String(value));
    }
  }

  const queryString = params.toString();
  if (!queryString) {
    return baseUrl;
  }
  return `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}${queryString}`;
}

/**
 * Ensures an in-memory CSRF token is available before sending a state-changing request.
 *
 * @param {typeof fetch} [fetchImpl=fetch]
 * @returns {Promise<string | null>}
 */
export async function ensureCsrfToken(fetchImpl = fetch) {
  if (inMemoryCsrfToken) {
    return inMemoryCsrfToken;
  }

  try {
    const res = await fetchImpl(buildApiUrl(CANONICAL_CSRF_ENDPOINT), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      credentials: 'include'
    });
    const headerToken = res.headers?.get?.('x-csrf-token');
    if (headerToken) {
      setCsrfToken(headerToken);
    }
    const body = await res.json().catch(() => null);
    if (body?.data?.csrfToken) {
      setCsrfToken(body.data.csrfToken);
    }
  } catch {
    // Will surface cleanly on the subsequent request if offline
  }

  return inMemoryCsrfToken;
}

/**
 * Executes a centralized HTTP request against the Express backend API.
 *
 * Features:
 * - Always sends `credentials: 'include'` for `HttpOnly` cookie sessions.
 * - Automatically attaches `X-CSRF-Token` on `POST`, `PUT`, `PATCH`, `DELETE`.
 * - Safely parses JSON and non-JSON error responses.
 * - Transparently attempts a one-time token refresh (`POST /api/auth/refresh`) if an
 *   authenticated request returns `401` and `retryOnExpiredSession` is true.
 *
 * @param {string} path
 * @param {object} [options={}]
 * @param {'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'} [options.method='GET']
 * @param {Record<string, string | number | boolean | null | undefined>} [options.query]
 * @param {unknown} [options.body]
 * @param {Record<string, string>} [options.headers]
 * @param {boolean} [options.retryOnExpiredSession=true]
 * @param {typeof fetch} [options.fetchImpl=fetch]
 * @param {AbortSignal} [options.signal] - optional caller cancellation/timeout signal
 */
export async function apiRequest(path, options = {}) {
  enforceZeroBrowserTokenStorage();

  const method = String(options.method || 'GET').toUpperCase();
  const fetchImpl = options.fetchImpl || fetch;
  const isMutation = STATE_CHANGING_METHODS.has(method);

  const headers = {
    Accept: 'application/json',
    ...(options.headers || {})
  };

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (isMutation) {
    const csrf = await ensureCsrfToken(fetchImpl);
    if (csrf) {
      headers['X-CSRF-Token'] = csrf;
    }
  }

  const url = buildApiUrl(path, options.query);

  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers,
      credentials: 'include',
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      ...(options.signal ? { signal: options.signal } : {})
    });
  } catch (err) {
    throw new ApiClientError(
      'Unable to connect to the server. Please check your network connection and try again.',
      {
        status: 0,
        isNetworkError: true
      }
    );
  }

  // Capture rotated X-CSRF-Token header whenever present
  const responseCsrfHeader = response.headers?.get?.('x-csrf-token');
  if (responseCsrfHeader) {
    setCsrfToken(responseCsrfHeader);
  }

  let payload = null;
  const contentType = response.headers?.get?.('content-type') || '';
  if (contentType.includes('application/json') || typeof response.json === 'function') {
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
  }

  if (payload?.data?.csrfToken) {
    setCsrfToken(payload.data.csrfToken);
  }

  // One-time CSRF token refresh retry if the cookie nonce / secret rotated (e.g. server restart)
  if (
    isMutation &&
    response.status === 403 &&
    options.retryOnCsrfFailure !== false &&
    typeof payload?.message === 'string' &&
    payload.message.toLowerCase().includes('csrf')
  ) {
    setCsrfToken(null);
    const freshCsrf = await ensureCsrfToken(fetchImpl);
    if (freshCsrf) {
      return apiRequest(path, {
        ...options,
        retryOnCsrfFailure: false
      });
    }
  }

  // One-time silent refresh retry on 401 for non-auth endpoints
  if (
    response.status === 401 &&
    options.retryOnExpiredSession !== false &&
    !path.startsWith('/api/auth/login') &&
    !path.startsWith('/api/auth/register') &&
    !path.startsWith('/api/auth/refresh')
  ) {
    const refreshed = await trySilentSessionRefresh(fetchImpl);
    if (refreshed) {
      return apiRequest(path, {
        ...options,
        retryOnExpiredSession: false
      });
    }
  }

  if (!response.ok || (payload && payload.success === false)) {
    const safeMessage =
      payload?.message ||
      payload?.error?.message ||
      (response.status === 401
        ? 'Please sign in to continue.'
        : response.status === 403
          ? 'You do not have permission to perform this action.'
          : response.status === 404
            ? 'The requested resource could not be found.'
            : response.status === 429
              ? 'Too many requests. Please wait a moment and try again.'
              : `Request failed with HTTP status ${response.status}.`);

    throw new ApiClientError(safeMessage, {
      status: response.status,
      requestId:
        payload?.requestId || response.headers?.get?.('x-request-id') || null,
      details: payload?.details || payload?.error?.details || null
    });
  }

  return {
    status: response.status,
    requestId:
      payload?.requestId || response.headers?.get?.('x-request-id') || null,
    message: payload?.message || 'OK',
    data: payload?.data ?? payload
  };
}

async function trySilentSessionRefresh(fetchImpl = fetch) {
  try {
    const csrf = await ensureCsrfToken(fetchImpl);
    const headers = { Accept: 'application/json' };
    if (csrf) {
      headers['X-CSRF-Token'] = csrf;
    }
    const res = await fetchImpl(buildApiUrl('/api/auth/refresh'), {
      method: 'POST',
      headers,
      credentials: 'include'
    });
    if (!res.ok) {
      return false;
    }
    const body = await res.json().catch(() => null);
    if (body?.data?.csrfToken) {
      setCsrfToken(body.data.csrfToken);
    }
    return true;
  } catch {
    return false;
  }
}
