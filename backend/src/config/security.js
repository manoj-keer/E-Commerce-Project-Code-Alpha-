import cors from 'cors';
import helmet from 'helmet';
import { AppError } from '../utils/app-error.js';
import { isSameOriginRequest } from '../utils/same-origin.js';

/**
 * Maximum request body payload size to prevent memory exhaustion / flooding.
 */
export const REQUEST_BODY_LIMIT = '10kb';

/**
 * Parses and normalizes comma-separated frontend origins into a Set of origin strings.
 * @param {string} frontendUrlConfig
 * @returns {Set<string>}
 */
export function parseAllowedOrigins(frontendUrlConfig) {
  const origins = frontendUrlConfig
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
    .map((origin) => {
      try {
        return new URL(origin).origin;
      } catch {
        return origin.replace(/\/+$/, '');
      }
    });

  return new Set(origins);
}

/**
 * Configures Helmet security headers.
 *
 * CSP Policy Note:
 * The Content Security Policy permits same-origin scripts/styles and Google Fonts
 * for the storefront while enforcing frame-ancestors, object-src 'none', and
 * base-uri 'self'. Cross-origin resource policy is set to 'cross-origin' so the
 * decoupled Vercel frontend can consume API responses from Render.
 *
 * @param {{ FRONTEND_URL?: string }} [env] - Validated environment (used to widen
 *   `connect-src` with the configured frontend origin(s) for split-origin deployments)
 * @returns {import('express').RequestHandler}
 */
export function createHelmetMiddleware(env) {
  const isProduction = env?.NODE_ENV === 'production';
  const connectSrc = ["'self'"];
  if (env?.FRONTEND_URL) {
    for (const origin of parseAllowedOrigins(env.FRONTEND_URL)) {
      if (origin && !connectSrc.includes(origin)) {
        connectSrc.push(origin);
      }
    }
  }

  const directives = {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'"],
    styleSrc: ["'self'", 'https://fonts.googleapis.com'],
    fontSrc: ["'self'", 'https://fonts.gstatic.com'],
    imgSrc: ["'self'", 'data:', 'https://res.cloudinary.com'],
    connectSrc,
    objectSrc: ["'none'"],
    baseUri: ["'self'"],
    frameAncestors: isProduction
      ? ["'self'"]
      : ["'self'", 'https://aistudio.google.com', 'https://*.google.com', 'https://*.googleusercontent.com']
  };

  if (!isProduction) {
    directives.upgradeInsecureRequests = null;
  }

  return helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives
    },
    frameguard: isProduction ? { action: 'sameorigin' } : false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' }
  });
}

/**
 * Configures strict allowlist-based CORS middleware.
 * - Never allows wildcard (*) origins with credentialed requests.
 * - Explicitly validates Request Origin against parsed FRONTEND_URL allowlist.
 *
 * @param {{ FRONTEND_URL: string, NODE_ENV: string }} env
 * @returns {import('express').RequestHandler}
 */
export function createCorsMiddleware(env) {
  const allowedOrigins = parseAllowedOrigins(env.FRONTEND_URL);

  const corsHandler = cors({
    origin(requestOrigin, callback) {
      // Allow same-origin, server-to-server, or health probe requests without an Origin header
      if (!requestOrigin) {
        return callback(null, true);
      }

      let normalizedOrigin = requestOrigin;
      try {
        normalizedOrigin = new URL(requestOrigin).origin;
      } catch {
        normalizedOrigin = requestOrigin.replace(/\/+$/, '');
      }

      if (allowedOrigins.has(normalizedOrigin)) {
        return callback(null, true);
      }

      return callback(
        new AppError('Origin is not permitted by CORS security policy', 403, {
          code: 'CORS_ORIGIN_FORBIDDEN'
        })
      );
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Request-Id',
      'X-CSRF-Token',
      'X-Idempotency-Key'
    ],
    exposedHeaders: [
      'X-Request-Id',
      'X-RateLimit-Limit',
      'X-RateLimit-Remaining',
      'X-CSRF-Token'
    ],
    maxAge: 600,
    optionsSuccessStatus: 204
  });

  // Same-origin requests (storefront assets, API calls from the served site) need no CORS.
  return function sameOriginAwareCors(req, res, next) {
    if (isSameOriginRequest(req)) {
      return next();
    }
    return corsHandler(req, res, next);
  };
}
