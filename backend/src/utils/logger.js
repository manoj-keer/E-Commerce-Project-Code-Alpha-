/**
 * Structured application logger with automatic sensitive data redaction.
 * Ensures passwords, tokens, cookies, and database credentials are never logged.
 */

const SENSITIVE_KEY_PATTERN =
  /^(password|password_hash|passwordhash|secret|token|accesstoken|refreshtoken|rawrefreshtoken|refresh_token|refresh_token_hash|refreshtokenhash|csrftoken|csrf_token|cookienonce|ca_access_token|ca_refresh_token|ca_csrf_nonce|x-csrf-token|authorization|cookie|set-cookie|database_url|databaseurl|connectionstring|jwt_access_secret|jwt_refresh_secret|cookie_secret|cloudinary_api_secret|cloudinaryapisecret|api_secret|apisecret)$/i;

const POSTGRES_URI_PATTERN = /postgres(?:ql)?:\/\/[^\s"']+/gi;

/**
 * Redacts connection strings embedded inside plain strings.
 * @param {string} value
 * @returns {string}
 */
export function redactString(value) {
  if (typeof value !== 'string') {
    return value;
  }
  return value.replace(POSTGRES_URI_PATTERN, 'postgresql://[REDACTED_CREDENTIALS]');
}

/**
 * Recursively clones and redacts sensitive fields from log metadata objects.
 * @param {unknown} input
 * @param {number} [depth=0]
 * @returns {unknown}
 */
export function redactSensitiveData(input, depth = 0) {
  if (depth > 6 || input === null || input === undefined) {
    return input;
  }

  if (typeof input === 'string') {
    return redactString(input);
  }

  if (typeof input !== 'object') {
    return input;
  }

  if (input instanceof Error) {
    return {
      name: input.name,
      message: redactString(input.message),
      code: input.code,
      ...(process.env.NODE_ENV !== 'production' && input.stack
        ? { stack: redactString(input.stack) }
        : {})
    };
  }

  if (Array.isArray(input)) {
    return input.map((item) => redactSensitiveData(item, depth + 1));
  }

  const sanitized = {};
  for (const [key, value] of Object.entries(input)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      sanitized[key] = '[REDACTED]';
    } else {
      sanitized[key] = redactSensitiveData(value, depth + 1);
    }
  }
  return sanitized;
}

/**
 * Formats and writes a structured JSON log entry.
 * @param {'INFO'|'WARN'|'ERROR'|'DEBUG'} level
 * @param {string} message
 * @param {Record<string, unknown>} [meta={}]
 */
function writeLog(level, message, meta = {}) {
  if (process.env.NODE_ENV === 'test' && process.env.ENABLE_TEST_LOGS !== 'true') {
    return;
  }

  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message: redactString(message),
    ...(meta && Object.keys(meta).length > 0 ? { meta: redactSensitiveData(meta) } : {})
  };

  const serialized = JSON.stringify(entry);
  if (level === 'ERROR') {
    console.error(serialized);
  } else if (level === 'WARN') {
    console.warn(serialized);
  } else {
    console.log(serialized);
  }
}

export const logger = {
  info(message, meta) {
    writeLog('INFO', message, meta);
  },
  warn(message, meta) {
    writeLog('WARN', message, meta);
  },
  error(message, meta) {
    writeLog('ERROR', message, meta);
  },
  debug(message, meta) {
    if (process.env.NODE_ENV === 'development') {
      writeLog('DEBUG', message, meta);
    }
  }
};
