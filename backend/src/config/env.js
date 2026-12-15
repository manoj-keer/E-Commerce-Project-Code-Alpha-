import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

/**
 * Validates that a comma-separated list of URLs contains only valid HTTP/HTTPS origins.
 * @param {string} rawUrls
 * @returns {boolean}
 */
function isValidOriginList(rawUrls) {
  if (typeof rawUrls !== 'string' || rawUrls.trim().length === 0) {
    return false;
  }

  const parts = rawUrls
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    return false;
  }

  return parts.every((origin) => {
    if (origin === '*') {
      return false;
    }
    try {
      const parsed = new URL(origin);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  });
}

/**
 * Validates that DATABASE_URL is a properly structured PostgreSQL connection URI.
 * @param {string} rawUrl
 * @returns {boolean}
 */
function isValidPostgresUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    return (
      (parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:') &&
      Boolean(parsed.hostname)
    );
  } catch {
    return false;
  }
}

const requiredString = (fieldName) =>
  z.preprocess(
    (val) => (typeof val === 'string' ? val.trim() : ''),
    z.string().min(1, `${fieldName} is required`)
  );

export const envSchema = z.object({
  NODE_ENV: z.preprocess(
    (val) => (val === undefined || val === '' ? 'development' : val),
    z.enum(['development', 'test', 'production'])
  ),

  PORT: z.preprocess(
    (val) => (val === undefined || val === '' ? 3000 : Number(val)),
    z
      .number()
      .int('PORT must be an integer')
      .min(1, 'PORT must be between 1 and 65535')
      .max(65535, 'PORT must be between 1 and 65535')
  ),

  DATABASE_URL: requiredString('DATABASE_URL').refine(
    isValidPostgresUrl,
    'DATABASE_URL must be a valid postgres:// or postgresql:// URI'
  ),

  FRONTEND_URL: requiredString('FRONTEND_URL').refine(
    isValidOriginList,
    'FRONTEND_URL must contain one or more valid http:// or https:// origins (wildcard * is forbidden)'
  ),

  JWT_ACCESS_SECRET: requiredString('JWT_ACCESS_SECRET').refine(
    (val) => val.length >= 32,
    'JWT_ACCESS_SECRET must be at least 32 characters long'
  ),

  JWT_REFRESH_SECRET: requiredString('JWT_REFRESH_SECRET').refine(
    (val) => val.length >= 32,
    'JWT_REFRESH_SECRET must be at least 32 characters long'
  ),

  COOKIE_SECRET: requiredString('COOKIE_SECRET').refine(
    (val) => val.length >= 32,
    'COOKIE_SECRET must be at least 32 characters long'
  ),

  DB_POOL_MAX: z.preprocess(
    (val) => (val === undefined || val === '' ? 10 : Number(val)),
    z
      .number()
      .int()
      .min(1, 'DB_POOL_MAX must be at least 1')
      .max(100, 'DB_POOL_MAX cannot exceed 100')
  ),

  DB_IDLE_TIMEOUT_MS: z.preprocess(
    (val) => (val === undefined || val === '' ? 30000 : Number(val)),
    z.number().int().min(1000, 'DB_IDLE_TIMEOUT_MS must be at least 1000ms')
  ),

  DB_CONNECTION_TIMEOUT_MS: z.preprocess(
    (val) => (val === undefined || val === '' ? 5000 : Number(val)),
    z.number().int().min(1000, 'DB_CONNECTION_TIMEOUT_MS must be at least 1000ms')
  ),

  RATE_LIMIT_WINDOW_MS: z.preprocess(
    (val) => (val === undefined || val === '' ? 900000 : Number(val)),
    z.number().int().min(1000, 'RATE_LIMIT_WINDOW_MS must be at least 1000ms')
  ),

  RATE_LIMIT_MAX_REQUESTS: z.preprocess(
    (val) => (val === undefined || val === '' ? 100 : Number(val)),
    z.number().int().min(1, 'RATE_LIMIT_MAX_REQUESTS must be at least 1')
  ),

  ACCESS_TOKEN_TTL_SECONDS: z.preprocess(
    (val) => (val === undefined || val === '' ? 900 : Number(val)),
    z
      .number()
      .int()
      .min(60, 'ACCESS_TOKEN_TTL_SECONDS must be at least 60 seconds')
      .max(3600, 'ACCESS_TOKEN_TTL_SECONDS cannot exceed 3600 seconds')
  ),

  REFRESH_TOKEN_TTL_DAYS: z.preprocess(
    (val) => (val === undefined || val === '' ? 7 : Number(val)),
    z
      .number()
      .int()
      .min(1, 'REFRESH_TOKEN_TTL_DAYS must be at least 1 day')
      .max(30, 'REFRESH_TOKEN_TTL_DAYS cannot exceed 30 days')
  ),

  AUTH_RATE_LIMIT_WINDOW_MS: z.preprocess(
    (val) => (val === undefined || val === '' ? 900000 : Number(val)),
    z.number().int().min(1000, 'AUTH_RATE_LIMIT_WINDOW_MS must be at least 1000ms')
  ),

  AUTH_RATE_LIMIT_MAX_ATTEMPTS: z.preprocess(
    (val) => (val === undefined || val === '' ? 10 : Number(val)),
    z.number().int().min(1, 'AUTH_RATE_LIMIT_MAX_ATTEMPTS must be at least 1')
  ),

  CLOUDINARY_CLOUD_NAME: z.preprocess(
    (val) => (typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined),
    z.string().min(1).optional()
  ),

  CLOUDINARY_API_KEY: z.preprocess(
    (val) => (typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined),
    z.string().min(1).optional()
  ),

  CLOUDINARY_API_SECRET: z.preprocess(
    (val) => (typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined),
    z.string().min(1).optional()
  )
});

let cachedEnv = null;

/**
 * Validates an environment object against the strict Zod schema.
 * Fails fast with a sanitized error message that never prints secret values.
 *
 * @param {Record<string, string | undefined>} [rawEnv=process.env]
 * @returns {z.infer<typeof envSchema>}
 */
export function validateEnv(rawEnv = process.env) {
  const result = envSchema.safeParse(rawEnv);

  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    const error = new Error(`Environment configuration validation failed: ${issues}`);
    error.name = 'EnvValidationError';
    throw error;
  }

  return Object.freeze(result.data);
}

/**
 * Returns the validated singleton environment configuration.
 * @param {boolean} [forceReload=false]
 * @returns {z.infer<typeof envSchema>}
 */
export function getEnv(forceReload = false) {
  if (!cachedEnv || forceReload) {
    cachedEnv = validateEnv(process.env);
  }
  return cachedEnv;
}
