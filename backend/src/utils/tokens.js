import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { AppError } from './app-error.js';

export const JWT_ISSUER = 'codealpha-ecommerce-api';
export const JWT_AUDIENCE = 'codealpha-ecommerce-client';

/**
 * Signs a short-lived JWT access token containing only essential identity claims.
 * Deliberately excludes user role so authorization always checks trusted server-side state.
 *
 * @param {{ userId: string, sessionId: string }} payload
 * @param {{ JWT_ACCESS_SECRET: string, ACCESS_TOKEN_TTL_SECONDS?: number }} env
 * @returns {string}
 */
export function signAccessToken({ userId, sessionId }, env) {
  if (!userId || !sessionId) {
    throw new Error('userId and sessionId are required to sign an access token');
  }

  const ttlSeconds = env.ACCESS_TOKEN_TTL_SECONDS ?? 900;

  return jwt.sign(
    {
      sid: sessionId
    },
    env.JWT_ACCESS_SECRET,
    {
      algorithm: 'HS256',
      subject: String(userId),
      jwtid: crypto.randomUUID(),
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
      expiresIn: ttlSeconds
    }
  );
}

/**
 * Verifies a JWT access token's signature, algorithm, expiration, issuer, and audience.
 *
 * @param {string} token
 * @param {{ JWT_ACCESS_SECRET: string }} env
 * @returns {{ userId: string, sessionId: string, jti: string, iat: number, exp: number }}
 */
export function verifyAccessToken(token, env) {
  if (typeof token !== 'string' || token.trim().length === 0) {
    throw new AppError('Authentication required', 401, {
      code: 'AUTH_TOKEN_MISSING'
    });
  }

  try {
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE
    });

    if (typeof decoded !== 'object' || !decoded.sub || !decoded.sid) {
      throw new AppError('Invalid authentication token claims', 401, {
        code: 'AUTH_TOKEN_INVALID'
      });
    }

    return {
      userId: String(decoded.sub),
      sessionId: String(decoded.sid),
      jti: String(decoded.jti || ''),
      iat: Number(decoded.iat),
      exp: Number(decoded.exp)
    };
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    if (err?.name === 'TokenExpiredError') {
      throw new AppError('Access token has expired', 401, {
        code: 'AUTH_TOKEN_EXPIRED'
      });
    }
    throw new AppError('Invalid authentication token', 401, {
      code: 'AUTH_TOKEN_INVALID'
    });
  }
}

/**
 * Computes a SHA-256 hex digest of an opaque refresh token.
 * Only this hash is persisted in PostgreSQL (`auth_sessions.refresh_token_hash`).
 *
 * @param {string} rawRefreshToken
 * @returns {string}
 */
export function hashOpaqueRefreshToken(rawRefreshToken) {
  if (typeof rawRefreshToken !== 'string' || rawRefreshToken.length < 16) {
    throw new Error('Invalid opaque refresh token provided for hashing');
  }
  return crypto.createHash('sha256').update(rawRefreshToken, 'utf8').digest('hex');
}

/**
 * Generates a high-entropy (256-bit) cryptographically random opaque refresh token
 * and its corresponding SHA-256 database hash.
 *
 * @returns {{ rawToken: string, tokenHash: string }}
 */
export function generateOpaqueRefreshToken() {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashOpaqueRefreshToken(rawToken);
  return { rawToken, tokenHash };
}

/**
 * Computes an HMAC-SHA256 signature binding a CSRF nonce to the server's COOKIE_SECRET.
 *
 * @param {string} nonce
 * @param {string} cookieSecret
 * @returns {string}
 */
function signCsrfNonce(nonce, cookieSecret) {
  return crypto.createHmac('sha256', cookieSecret).update(nonce, 'utf8').digest('base64url');
}

/**
 * Generates a cryptographic CSRF nonce (stored in an HttpOnly cookie) and a signed
 * public CSRF token (`<nonce>.<hmac>`) to be sent by the frontend in `X-CSRF-Token`.
 *
 * @param {string} cookieSecret
 * @returns {{ cookieNonce: string, csrfToken: string }}
 */
export function generateCsrfTokenPair(cookieSecret) {
  const cookieNonce = crypto.randomBytes(32).toString('base64url');
  const signature = signCsrfNonce(cookieNonce, cookieSecret);
  return {
    cookieNonce,
    csrfToken: `${cookieNonce}.${signature}`
  };
}

/**
 * Constant-time string comparison helper using `crypto.timingSafeEqual`.
 *
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') {
    return false;
  }
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verifies that the `X-CSRF-Token` header matches the `ca_csrf_nonce` HttpOnly cookie
 * and bears a valid server HMAC signature.
 *
 * @param {string | undefined} cookieNonce
 * @param {string | undefined} headerToken
 * @param {string} cookieSecret
 * @returns {boolean}
 */
export function verifyCsrfTokenPair(cookieNonce, headerToken, cookieSecret) {
  if (
    typeof cookieNonce !== 'string' ||
    cookieNonce.length < 16 ||
    typeof headerToken !== 'string' ||
    !headerToken.includes('.')
  ) {
    return false;
  }

  const parts = headerToken.split('.');
  if (parts.length !== 2) {
    return false;
  }

  const [headerNonce, headerSignature] = parts;
  if (!safeEqual(cookieNonce, headerNonce)) {
    return false;
  }

  const expectedSignature = signCsrfNonce(cookieNonce, cookieSecret);
  return safeEqual(expectedSignature, headerSignature);
}
