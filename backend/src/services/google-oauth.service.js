import crypto from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { AppError } from '../utils/app-error.js';
import { logger } from '../utils/logger.js';

export const GOOGLE_AUTHORIZATION_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_ISSUERS = Object.freeze(['accounts.google.com', 'https://accounts.google.com']);
const GOOGLE_SCOPES = Object.freeze(['openid', 'email', 'profile']);

/** base64url without padding (RFC 7636 / RFC 4648 §5). */
export function base64UrlEncode(buffer) {
  return Buffer.from(buffer).toString('base64url');
}

/**
 * Generates a PKCE code verifier (RFC 7636: 43–128 unreserved characters).
 * @returns {string}
 */
export function generateCodeVerifier() {
  return base64UrlEncode(crypto.randomBytes(48));
}

/**
 * Derives the S256 code challenge: BASE64URL(SHA256(ASCII(verifier))).
 * @param {string} codeVerifier
 * @returns {string}
 */
export function deriveCodeChallenge(codeVerifier) {
  return base64UrlEncode(crypto.createHash('sha256').update(codeVerifier, 'ascii').digest());
}

/** Cryptographically random opaque value for `state` / `nonce`. */
export function generateRandomValue() {
  return base64UrlEncode(crypto.randomBytes(32));
}

/** Constant-time string comparison that tolerates unequal lengths. */
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') {
    return false;
  }
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Google OAuth 2.0 service for the Authorization Code Flow with PKCE (S256).
 * The Client Secret is only used server-side for the token exchange.
 *
 * @param {object} dependencies
 * @param {object} dependencies.env - validated env (GOOGLE_* settings)
 * @param {() => OAuth2Client} [dependencies.createOAuthClient] - injectable for tests only
 */
export function createGoogleOAuthService({ env, createOAuthClient }) {
  const isConfigured = Boolean(
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REDIRECT_URI
  );

  function buildClient() {
    if (createOAuthClient) {
      return createOAuthClient();
    }
    return new OAuth2Client({
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      redirectUri: env.GOOGLE_REDIRECT_URI
    });
  }

  function assertConfigured() {
    if (!isConfigured) {
      throw new AppError('Google Sign-In is not configured on this server', 503, {
        code: 'GOOGLE_OAUTH_NOT_CONFIGURED'
      });
    }
  }

  /**
   * Builds the Google authorization request. The caller must persist `state`,
   * `nonce`, and `codeVerifier` server-side (signed HttpOnly cookie) and never
   * send the verifier to the browser beyond that cookie.
   *
   * @returns {{ url: string, state: string, nonce: string, codeVerifier: string }}
   */
  function createAuthorizationRequest() {
    assertConfigured();

    const state = generateRandomValue();
    const nonce = generateRandomValue();
    const codeVerifier = generateCodeVerifier();

    const params = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      redirect_uri: env.GOOGLE_REDIRECT_URI,
      response_type: 'code',
      scope: GOOGLE_SCOPES.join(' '),
      state,
      nonce,
      code_challenge: deriveCodeChallenge(codeVerifier),
      code_challenge_method: 'S256',
      prompt: 'select_account',
      access_type: 'online',
      include_granted_scopes: 'false'
    });

    return {
      url: `${GOOGLE_AUTHORIZATION_ENDPOINT}?${params.toString()}`,
      state,
      nonce,
      codeVerifier
    };
  }

  /**
   * Exchanges the authorization code for tokens at Google's token endpoint,
   * sending the PKCE code verifier. Never logs the code, verifier, or secret.
   *
   * @returns {Promise<{ idToken: string }>}
   */
  async function exchangeAuthorizationCode({ code, codeVerifier }) {
    assertConfigured();

    const client = buildClient();
    let tokens;
    try {
      const response = await client.getToken({
        code,
        codeVerifier,
        redirect_uri: env.GOOGLE_REDIRECT_URI
      });
      tokens = response.tokens;
    } catch (err) {
      // Log only Google's machine-readable error code (e.g. invalid_client, invalid_grant).
      const googleError = err?.response?.data?.error ?? err?.code ?? 'unknown';
      logger.warn('SECURITY_EVENT: GOOGLE_TOKEN_EXCHANGE_FAILED', {
        googleError: typeof googleError === 'string' ? googleError : 'unknown'
      });
      throw new AppError('Google sign-in could not be completed. Please try again.', 401, {
        code: 'GOOGLE_TOKEN_EXCHANGE_FAILED'
      });
    }

    if (!tokens?.id_token) {
      logger.warn('SECURITY_EVENT: GOOGLE_TOKEN_RESPONSE_MISSING_ID_TOKEN');
      throw new AppError('Google sign-in could not be completed. Please try again.', 401, {
        code: 'GOOGLE_ID_TOKEN_MISSING'
      });
    }

    return { idToken: tokens.id_token };
  }

  /**
   * Verifies the ID token signature (via Google JWKS), audience, issuer, expiry,
   * and nonce, then returns the normalized identity profile.
   *
   * @returns {Promise<{ sub: string, email: string, emailVerified: boolean, fullName: string }>}
   */
  async function verifyIdToken({ idToken, expectedNonce }) {
    assertConfigured();

    let payload;
    try {
      const ticket = await buildClient().verifyIdToken({
        idToken,
        audience: env.GOOGLE_CLIENT_ID
      });
      payload = ticket.getPayload();
    } catch {
      logger.warn('SECURITY_EVENT: GOOGLE_ID_TOKEN_INVALID');
      throw new AppError('Google sign-in could not be verified', 401, {
        code: 'GOOGLE_ID_TOKEN_INVALID'
      });
    }

    if (!payload || !GOOGLE_ISSUERS.includes(payload.iss)) {
      logger.warn('SECURITY_EVENT: GOOGLE_ID_TOKEN_ISSUER_MISMATCH');
      throw new AppError('Google sign-in could not be verified', 401, {
        code: 'GOOGLE_ID_TOKEN_INVALID'
      });
    }

    if (!safeEqual(payload.nonce, expectedNonce)) {
      logger.warn('SECURITY_EVENT: GOOGLE_ID_TOKEN_NONCE_MISMATCH');
      throw new AppError('Google sign-in could not be verified', 401, {
        code: 'GOOGLE_NONCE_MISMATCH'
      });
    }

    if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
      throw new AppError('Google sign-in could not be verified', 401, {
        code: 'GOOGLE_ID_TOKEN_INVALID'
      });
    }

    if (typeof payload.email !== 'string' || payload.email.length === 0) {
      throw new AppError('Your Google account did not provide an email address', 403, {
        code: 'GOOGLE_EMAIL_MISSING'
      });
    }

    return {
      sub: payload.sub,
      email: payload.email,
      emailVerified: payload.email_verified === true,
      fullName: typeof payload.name === 'string' ? payload.name : ''
    };
  }

  return {
    isConfigured,
    createAuthorizationRequest,
    exchangeAuthorizationCode,
    verifyIdToken
  };
}
