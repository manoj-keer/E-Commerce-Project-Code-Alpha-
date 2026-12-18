import {
  apiRequest,
  enforceZeroBrowserTokenStorage,
  setCsrfToken
} from '../api/http-client.js';

/**
 * In-Memory Customer Authentication State.
 *
 * Security Invariant:
 * - Never persists access tokens, refresh tokens, or trusted role flags in
 *   `localStorage` or `sessionStorage`.
 * - User identity is always verified from `/api/auth/session` via `HttpOnly` cookies.
 */
let currentUser = null;
const authListeners = new Set();

function notifyAuthListeners() {
  for (const listener of authListeners) {
    try {
      listener(currentUser);
    } catch {
      // Ignore individual subscriber errors
    }
  }
}

export function getCurrentUser() {
  return currentUser;
}

export function subscribeAuthState(listener) {
  if (typeof listener === 'function') {
    authListeners.add(listener);
  }
  return () => authListeners.delete(listener);
}

/**
 * Clears in-memory authentication state (e.g., when a protected API returns 401).
 */
export function clearAuthSession() {
  currentUser = null;
  setCsrfToken(null);
  notifyAuthListeners();
}

/**
 * Hydrates current authenticated session from `GET /api/auth/session`.
 * Returns `null` cleanly if the visitor is a guest (`authenticated: false`).
 *
 * @param {object} [options={}]
 * @returns {Promise<object | null>}
 */
export async function hydrateAuthSession(options = {}) {
  enforceZeroBrowserTokenStorage();
  try {
    const res = await apiRequest('/api/auth/session', {
      method: 'GET',
      retryOnExpiredSession: false,
      fetchImpl: options.fetchImpl
    });
    currentUser =
      res.data?.authenticated === false ? null : res.data?.user || null;
    if (res.data?.csrfToken) {
      setCsrfToken(res.data.csrfToken);
    }
    notifyAuthListeners();
    return currentUser;
  } catch {
    currentUser = null;
    notifyAuthListeners();
    return null;
  }
}

/**
 * Authenticates a customer via `POST /api/auth/login`.
 */
export async function loginCustomer({ email, password }, options = {}) {
  enforceZeroBrowserTokenStorage();
  const res = await apiRequest('/api/auth/login', {
    method: 'POST',
    body: { email, password },
    retryOnExpiredSession: false,
    fetchImpl: options.fetchImpl
  });
  currentUser = res.data?.user || null;
  if (res.data?.csrfToken) {
    setCsrfToken(res.data.csrfToken);
  }
  notifyAuthListeners();
  return currentUser;
}

/**
 * Registers a new customer account via `POST /api/auth/register`.
 */
export async function registerCustomer(
  { fullName, email, password },
  options = {}
) {
  enforceZeroBrowserTokenStorage();
  const res = await apiRequest('/api/auth/register', {
    method: 'POST',
    body: { fullName, email, password },
    retryOnExpiredSession: false,
    fetchImpl: options.fetchImpl
  });
  currentUser = res.data?.user || null;
  if (res.data?.csrfToken) {
    setCsrfToken(res.data.csrfToken);
  }
  notifyAuthListeners();
  return currentUser;
}

/**
 * Fetches the authenticated customer's safe profile (`GET /api/auth/profile`).
 *
 * @param {{ fetchImpl?: typeof fetch }} [options={}]
 * @returns {Promise<object>} safe user fields only
 */
export async function fetchUserProfile(options = {}) {
  const res = await apiRequest('/api/auth/profile', {
    method: 'GET',
    retryOnExpiredSession: false,
    fetchImpl: options.fetchImpl
  });
  return res.data?.user || null;
}

/**
 * Updates permitted profile fields (`PATCH /api/auth/profile`).
 * Only `fullName` is accepted — privileged fields are rejected server-side.
 *
 * @param {{ fullName: string }} payload
 * @param {{ fetchImpl?: typeof fetch }} [options={}]
 * @returns {Promise<object>} updated safe user fields
 */
export async function updateUserProfile(payload, options = {}) {
  const res = await apiRequest('/api/auth/profile', {
    method: 'PATCH',
    body: { fullName: payload.fullName },
    retryOnExpiredSession: false,
    fetchImpl: options.fetchImpl
  });
  currentUser = res.data?.user || currentUser;
  notifyAuthListeners();
  return currentUser;
}

/**
 * Changes the password (`POST /api/auth/password`) after current-password
 * verification; all OTHER sessions are revoked server-side.
 *
 * @param {{ currentPassword: string, newPassword: string }} payload
 * @param {{ fetchImpl?: typeof fetch }} [options={}]
 * @returns {Promise<{ revokedSessionsCount: number }>}
 */
export async function changeUserPassword(payload, options = {}) {
  const res = await apiRequest('/api/auth/password', {
    method: 'POST',
    body: {
      currentPassword: payload.currentPassword,
      newPassword: payload.newPassword
    },
    retryOnExpiredSession: false,
    fetchImpl: options.fetchImpl
  });
  return {
    revokedSessionsCount: res.data?.revokedSessionsCount ?? 0
  };
}

/**
 * Logs out the current session via `POST /api/auth/logout`.
 */
export async function logoutCustomer(options = {}) {
  try {
    await apiRequest('/api/auth/logout', {
      method: 'POST',
      retryOnExpiredSession: false,
      fetchImpl: options.fetchImpl
    });
  } finally {
    currentUser = null;
    enforceZeroBrowserTokenStorage();
    notifyAuthListeners();
  }
}
