export const ACCESS_TOKEN_COOKIE_NAME = 'ca_access_token';
export const REFRESH_TOKEN_COOKIE_NAME = 'ca_refresh_token';
export const CSRF_NONCE_COOKIE_NAME = 'ca_csrf_nonce';

export const ACCESS_COOKIE_PATH = '/api';
export const REFRESH_COOKIE_PATH = '/api/auth';
export const CSRF_COOKIE_PATH = '/api';

/**
 * Resolves Secure and SameSite cookie attributes based on runtime environment
 * and configured frontend origins.
 *
 * Deployment Topology Note:
 * - Same-Origin Vercel `/api/*` Proxy (Recommended): Set `COOKIE_SAME_SITE=lax` in
 *   production so cookies are issued as first-party `HttpOnly; Secure; SameSite=Lax`
 *   scoped to the browser-visible frontend origin without third-party cookie restrictions.
 * - Cross-Origin Split Deployment: When `COOKIE_SAME_SITE` is omitted or `'none'` in
 *   production, cookies use `HttpOnly; Secure; SameSite=None; Partitioned`.
 * - In local HTTP development (`http://localhost:3000`), browsers reject `SameSite=None`
 *   without `Secure`, so `SameSite=Lax` with `Secure=false` is used locally.
 *
 * @param {{ NODE_ENV: string, FRONTEND_URL?: string, COOKIE_SAME_SITE?: 'lax' | 'strict' | 'none' }} env
 * @returns {{ secure: boolean, sameSite: 'none' | 'lax' | 'strict', partitioned: boolean }}
 */
export function resolveCookieSecurityPolicy(env) {
  const isProduction = env.NODE_ENV === 'production';
  const configuredSameSite = env.COOKIE_SAME_SITE;

  if (configuredSameSite === 'none') {
    return {
      secure: true,
      sameSite: 'none',
      partitioned: true
    };
  }

  if (isProduction) {
    if (configuredSameSite === 'lax' || configuredSameSite === 'strict') {
      return {
        secure: true,
        sameSite: configuredSameSite,
        partitioned: false
      };
    }

    return {
      secure: true,
      sameSite: 'none',
      partitioned: true
    };
  }

  return {
    secure: false,
    sameSite: configuredSameSite === 'strict' ? 'strict' : 'lax',
    partitioned: false
  };
}

/**
 * Builds cookie options for the short-lived JWT access token (`ca_access_token`).
 *
 * @param {object} env
 * @returns {import('express').CookieOptions}
 */
export function getAccessCookieOptions(env) {
  const { secure, sameSite, partitioned } = resolveCookieSecurityPolicy(env);
  const ttlSeconds = env.ACCESS_TOKEN_TTL_SECONDS ?? 900;

  return {
    httpOnly: true,
    secure,
    sameSite,
    ...(partitioned ? { partitioned: true } : {}),
    path: ACCESS_COOKIE_PATH,
    maxAge: ttlSeconds * 1000
  };
}

/**
 * Builds cookie options for the opaque refresh token (`ca_refresh_token`).
 * Scoped strictly to `/api/auth` so the browser never transmits the refresh token
 * on ordinary API calls outside the authentication router.
 *
 * @param {object} env
 * @returns {import('express').CookieOptions}
 */
export function getRefreshCookieOptions(env) {
  const { secure, sameSite, partitioned } = resolveCookieSecurityPolicy(env);
  const ttlDays = env.REFRESH_TOKEN_TTL_DAYS ?? 7;

  return {
    httpOnly: true,
    secure,
    sameSite,
    ...(partitioned ? { partitioned: true } : {}),
    path: REFRESH_COOKIE_PATH,
    maxAge: ttlDays * 24 * 60 * 60 * 1000
  };
}

/**
 * Builds cookie options for the HttpOnly CSRF nonce (`ca_csrf_nonce`).
 *
 * @param {object} env
 * @returns {import('express').CookieOptions}
 */
export function getCsrfCookieOptions(env) {
  const { secure, sameSite, partitioned } = resolveCookieSecurityPolicy(env);
  const ttlDays = env.REFRESH_TOKEN_TTL_DAYS ?? 7;

  return {
    httpOnly: true,
    secure,
    sameSite,
    ...(partitioned ? { partitioned: true } : {}),
    path: CSRF_COOKIE_PATH,
    maxAge: ttlDays * 24 * 60 * 60 * 1000
  };
}

/**
 * Sets both access and refresh HttpOnly cookies on the response.
 *
 * @param {import('express').Response} res
 * @param {{ accessToken: string, refreshToken: string }} tokens
 * @param {object} env
 */
export function setAuthCookies(res, { accessToken, refreshToken }, env) {
  res.cookie(ACCESS_TOKEN_COOKIE_NAME, accessToken, getAccessCookieOptions(env));
  res.cookie(REFRESH_TOKEN_COOKIE_NAME, refreshToken, getRefreshCookieOptions(env));
}

/**
 * Clears access and refresh cookies using exact matching path, HttpOnly, Secure, and SameSite options.
 *
 * @param {import('express').Response} res
 * @param {object} env
 */
export function clearAuthCookies(res, env) {
  const { secure, sameSite, partitioned } = resolveCookieSecurityPolicy(env);

  res.clearCookie(ACCESS_TOKEN_COOKIE_NAME, {
    httpOnly: true,
    secure,
    sameSite,
    ...(partitioned ? { partitioned: true } : {}),
    path: ACCESS_COOKIE_PATH
  });

  res.clearCookie(REFRESH_TOKEN_COOKIE_NAME, {
    httpOnly: true,
    secure,
    sameSite,
    ...(partitioned ? { partitioned: true } : {}),
    path: REFRESH_COOKIE_PATH
  });
}

/**
 * Sets the HttpOnly CSRF nonce cookie on the response.
 *
 * @param {import('express').Response} res
 * @param {string} cookieNonce
 * @param {object} env
 */
export function setCsrfCookie(res, cookieNonce, env) {
  res.cookie(CSRF_NONCE_COOKIE_NAME, cookieNonce, getCsrfCookieOptions(env));
}
