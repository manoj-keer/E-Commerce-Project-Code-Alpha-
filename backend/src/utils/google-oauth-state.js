import crypto from 'node:crypto';
import { resolveCookieSecurityPolicy } from './cookies.js';

/**
 * Short-lived, HMAC-signed HttpOnly cookie that binds the OAuth `state`, `nonce`,
 * and PKCE `code_verifier` to the browser that started the Google sign-in.
 * The verifier never leaves the server except inside this HttpOnly cookie.
 */
export const GOOGLE_OAUTH_STATE_COOKIE_NAME = 'ca_google_oauth';
export const GOOGLE_OAUTH_STATE_TTL_SECONDS = 600;
const HMAC_CONTEXT = 'google-oauth-state:v1:';

function sign(payload, secret) {
  return crypto.createHmac('sha256', secret).update(HMAC_CONTEXT + payload).digest('base64url');
}

/**
 * @param {{ state: string, nonce: string, codeVerifier: string }} values
 * @param {string} secret - COOKIE_SECRET
 * @param {number} [nowMs]
 * @returns {string}
 */
export function encodeGoogleOAuthState({ state, nonce, codeVerifier }, secret, nowMs = Date.now()) {
  const body = Buffer.from(
    JSON.stringify({
      state,
      nonce,
      codeVerifier,
      exp: Math.floor(nowMs / 1000) + GOOGLE_OAUTH_STATE_TTL_SECONDS
    })
  ).toString('base64url');
  return `${body}.${sign(body, secret)}`;
}

/**
 * Verifies the signature and expiry of the state cookie.
 * @returns {{ state: string, nonce: string, codeVerifier: string } | null}
 */
export function decodeGoogleOAuthState(rawCookie, secret, nowMs = Date.now()) {
  if (typeof rawCookie !== 'string' || !rawCookie.includes('.')) {
    return null;
  }
  const [body, signature] = rawCookie.split('.');
  const expected = sign(body, secret);
  const sigBuf = Buffer.from(signature ?? '');
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (
      typeof data?.state !== 'string' ||
      typeof data?.nonce !== 'string' ||
      typeof data?.codeVerifier !== 'string' ||
      typeof data?.exp !== 'number' ||
      data.exp * 1000 < nowMs
    ) {
      return null;
    }
    return { state: data.state, nonce: data.nonce, codeVerifier: data.codeVerifier };
  } catch {
    return null;
  }
}

/**
 * Cookie attributes shared by set and clear: HttpOnly, SameSite=Lax (required for
 * Google's top-level redirect back), path `/`. No `maxAge` here so `clearCookie`
 * produces a valid expiring cookie; the set path adds `maxAge` explicitly.
 */
export function getGoogleOAuthStateCookieOptions(env) {
  const { secure } = resolveCookieSecurityPolicy(env);
  return {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/'
  };
}

/** Options for setting the state cookie (adds the 10-minute lifetime). */
export function getGoogleOAuthStateSetOptions(env) {
  return {
    ...getGoogleOAuthStateCookieOptions(env),
    maxAge: GOOGLE_OAUTH_STATE_TTL_SECONDS * 1000
  };
}
