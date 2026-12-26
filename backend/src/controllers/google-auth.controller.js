import { issueCsrfToken } from '../middleware/csrf.middleware.js';
import { createAuthService } from '../services/auth.service.js';
import { createGoogleOAuthService, safeEqual } from '../services/google-oauth.service.js';
import { AppError } from '../utils/app-error.js';
import { asyncHandler } from '../utils/async-handler.js';
import { setAuthCookies } from '../utils/cookies.js';
import { logger } from '../utils/logger.js';
import {
  GOOGLE_OAUTH_STATE_COOKIE_NAME,
  decodeGoogleOAuthState,
  encodeGoogleOAuthState,
  getGoogleOAuthStateCookieOptions,
  getGoogleOAuthStateSetOptions
} from '../utils/google-oauth-state.js';

const MAX_AUTH_CODE_LENGTH = 2048;

/**
 * Creates the Google Sign-In HTTP handlers (Authorization Code Flow + PKCE S256).
 *
 * @param {object} dependencies
 * @param {object} dependencies.env
 * @param {object} dependencies.authRepository
 * @param {object} [dependencies.googleOAuthService] - injectable for tests
 */
export function createGoogleAuthController({ env, authRepository, googleOAuthService }) {
  const oauth = googleOAuthService ?? createGoogleOAuthService({ env });
  const authService = createAuthService({ env, authRepository });
  const frontendOrigin = new URL(env.FRONTEND_URL.split(',')[0].trim()).origin;
  const postLoginUrl = `${frontendOrigin}/pages/account.html`;

  /** Redirects the browser back to the storefront with a non-sensitive error code. */
  function redirectWithError(res, code) {
    res.clearCookie(GOOGLE_OAUTH_STATE_COOKIE_NAME, getGoogleOAuthStateCookieOptions(env));
    res.set('Cache-Control', 'no-store');
    return res.redirect(302, `${frontendOrigin}/pages/account.html?auth_error=${encodeURIComponent(code)}`);
  }

  /**
   * GET /api/auth/google/start
   * Generates state, nonce, and PKCE verifier; stores them in a signed HttpOnly
   * cookie; redirects the browser to Google's authorization endpoint.
   */
  const start = asyncHandler(async (req, res) => {
    let request;
    try {
      request = oauth.createAuthorizationRequest();
    } catch (err) {
      if (err instanceof AppError && err.statusCode === 503) {
        logger.warn('SECURITY_EVENT: GOOGLE_OAUTH_NOT_CONFIGURED', { requestId: req.requestId });
        return redirectWithError(res, 'GOOGLE_OAUTH_NOT_CONFIGURED');
      }
      throw err;
    }

    res.cookie(
      GOOGLE_OAUTH_STATE_COOKIE_NAME,
      encodeGoogleOAuthState(
        { state: request.state, nonce: request.nonce, codeVerifier: request.codeVerifier },
        env.COOKIE_SECRET
      ),
      getGoogleOAuthStateSetOptions(env)
    );
    res.set('Cache-Control', 'no-store');
    return res.redirect(302, request.url);
  });

  /**
   * GET /api/auth/google/callback  (also mounted at /auth/callback)
   */
  const callback = asyncHandler(async (req, res) => {
    const requestId = req.requestId;

    if (typeof req.query.error === 'string') {
      logger.info('SECURITY_EVENT: GOOGLE_AUTH_DENIED_BY_USER', { requestId });
      return redirectWithError(res, 'GOOGLE_ACCESS_DENIED');
    }

    // State cookie is single-use: always clear it on the callback.
    const stateCookie = decodeGoogleOAuthState(
      req.cookies?.[GOOGLE_OAUTH_STATE_COOKIE_NAME],
      env.COOKIE_SECRET
    );
    res.clearCookie(GOOGLE_OAUTH_STATE_COOKIE_NAME, getGoogleOAuthStateCookieOptions(env));

    if (!stateCookie) {
      logger.warn('SECURITY_EVENT: GOOGLE_STATE_COOKIE_INVALID', { requestId });
      return redirectWithError(res, 'GOOGLE_STATE_INVALID');
    }

    if (!safeEqual(String(req.query.state ?? ''), stateCookie.state)) {
      logger.warn('SECURITY_EVENT: GOOGLE_STATE_MISMATCH', { requestId });
      return redirectWithError(res, 'GOOGLE_STATE_MISMATCH');
    }

    const code = req.query.code;
    if (typeof code !== 'string' || code.length === 0 || code.length > MAX_AUTH_CODE_LENGTH) {
      return redirectWithError(res, 'GOOGLE_CODE_MISSING');
    }

    try {
      const { idToken } = await oauth.exchangeAuthorizationCode({
        code,
        codeVerifier: stateCookie.codeVerifier
      });

      const identity = await oauth.verifyIdToken({
        idToken,
        expectedNonce: stateCookie.nonce
      });

      const { user, accessToken, refreshToken } = await authService.signInWithGoogle({
        identity,
        userAgent: req.get('user-agent'),
        ipAddress: req.ip,
        requestId
      });

      setAuthCookies(res, { accessToken, refreshToken }, env);
      issueCsrfToken(res, env);
      res.set('Cache-Control', 'no-store');

      // Session is established server-side. Redirect target never contains tokens.
      return res.redirect(302, user.role === 'ADMIN' ? `${frontendOrigin}/admin/` : postLoginUrl);
    } catch (err) {
      if (err instanceof AppError) {
        return redirectWithError(res, err.code ?? 'GOOGLE_SIGN_IN_FAILED');
      }
      // Unexpected failure (e.g. database outage): log without tokens/PII and
      // send the browser back to sign-in instead of a raw JSON error page.
      logger.error('SECURITY_EVENT: GOOGLE_SIGN_IN_UNEXPECTED_ERROR', {
        requestId,
        errorName: err?.name ?? 'Error'
      });
      return redirectWithError(res, 'GOOGLE_SIGN_IN_FAILED');
    }
  });

  return { start, callback };
}
