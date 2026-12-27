import { parseAllowedOrigins } from '../config/security.js';
import { AppError } from '../utils/app-error.js';
import {
  ACCESS_TOKEN_COOKIE_NAME,
  CSRF_NONCE_COOKIE_NAME,
  REFRESH_TOKEN_COOKIE_NAME,
  setCsrfCookie
} from '../utils/cookies.js';
import { logger } from '../utils/logger.js';
import { isSameOriginRequest } from '../utils/same-origin.js';
import { generateCsrfTokenPair, verifyCsrfTokenPair } from '../utils/tokens.js';

const UNSAFE_HTTP_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Extracts and normalizes the request origin from `Origin` or `Referer` headers.
 *
 * @param {import('express').Request} req
 * @returns {string | null}
 */
function extractRequestOrigin(req) {
  const originHeader = req.get('origin');
  if (originHeader) {
    try {
      return new URL(originHeader).origin;
    } catch {
      return 'invalid-origin';
    }
  }

  const refererHeader = req.get('referer');
  if (refererHeader) {
    try {
      return new URL(refererHeader).origin;
    } catch {
      return 'invalid-origin';
    }
  }

  return null;
}

/**
 * Issues a new CSRF token pair (`ca_csrf_nonce` HttpOnly cookie + signed public token)
 * and attaches `X-CSRF-Token` to the response headers.
 *
 * @param {import('express').Response} res
 * @param {{ COOKIE_SECRET: string, NODE_ENV: string, FRONTEND_URL: string }} env
 * @returns {string} The public CSRF token to be sent in `X-CSRF-Token`
 */
export function issueCsrfToken(res, env) {
  const { cookieNonce, csrfToken } = generateCsrfTokenPair(env.COOKIE_SECRET);
  setCsrfCookie(res, cookieNonce, env);
  res.setHeader('X-CSRF-Token', csrfToken);
  return csrfToken;
}

/**
 * Creates CSRF & Origin validation middleware for state-changing requests.
 *
 * Defense-in-Depth Strategy:
 * 1. Validates `Origin` (or `Referer`) against the configured `FRONTEND_URL` allowlist
 *    on all unsafe methods (`POST`, `PUT`, `PATCH`, `DELETE`) whenever present.
 * 2. Requires a valid `X-CSRF-Token` header matching the `ca_csrf_nonce` HttpOnly cookie
 *    and server HMAC signature whenever `requireToken = true` OR whenever the request
 *    carries authentication cookies (`ca_access_token` or `ca_refresh_token`) OR
 *    whenever an `X-CSRF-Token` header is supplied.
 *
 * @param {{ FRONTEND_URL: string, COOKIE_SECRET: string }} env
 * @param {{ requireToken?: boolean }} [options={}]
 * @returns {import('express').RequestHandler}
 */
export function createCsrfMiddleware(env, options = {}) {
  const allowedOrigins = parseAllowedOrigins(env.FRONTEND_URL);
  const alwaysRequireToken = options.requireToken ?? false;

  return function csrfProtectionMiddleware(req, _res, next) {
    if (!UNSAFE_HTTP_METHODS.has(req.method.toUpperCase())) {
      return next();
    }

    // 1. Validate Origin / Referer against configured frontend allowlist
    const requestOrigin = extractRequestOrigin(req);
    if (requestOrigin && !allowedOrigins.has(requestOrigin) && !isSameOriginRequest(req)) {
      logger.warn('CSRF protection blocked request from untrusted origin', {
        requestId: req.requestId,
        method: req.method,
        path: req.originalUrl,
        origin: requestOrigin
      });
      return next(
        new AppError('Request origin is not permitted', 403, {
          code: 'CSRF_ORIGIN_FORBIDDEN'
        })
      );
    }

    // 2. Determine whether CSRF token verification is mandatory for this request
    const hasAuthCookie = Boolean(
      req.cookies?.[ACCESS_TOKEN_COOKIE_NAME] || req.cookies?.[REFRESH_TOKEN_COOKIE_NAME]
    );
    const headerToken = req.get('x-csrf-token');
    const mustVerifyToken =
      alwaysRequireToken || hasAuthCookie || typeof headerToken === 'string';

    if (!mustVerifyToken) {
      return next();
    }

    const cookieNonce = req.cookies?.[CSRF_NONCE_COOKIE_NAME];
    const isValid = verifyCsrfTokenPair(cookieNonce, headerToken, env.COOKIE_SECRET);

    if (!isValid) {
      logger.warn('CSRF token verification failed', {
        requestId: req.requestId,
        method: req.method,
        path: req.originalUrl,
        hasCookieNonce: Boolean(cookieNonce),
        hasHeaderToken: Boolean(headerToken)
      });
      return next(
        new AppError('Invalid or missing CSRF protection token', 403, {
          code: 'CSRF_TOKEN_INVALID'
        })
      );
    }

    return next();
  };
}
