import { logger } from '../utils/logger.js';

/**
 * Detects whether an error originated from PostgreSQL / node-postgres.
 * @param {any} err
 * @returns {boolean}
 */
function isDatabaseError(err) {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const hasSqlStateCode = typeof err.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code);
  return Boolean(err.severity || err.routine || hasSqlStateCode);
}

/**
 * Centralized Express error-handling middleware.
 * Ensures a consistent, safe JSON error envelope across all failure modes
 * without leaking internal stack traces, SQL errors, or secrets.
 *
 * @param {any} err
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} _next
 */
export function errorMiddleware(err, req, res, _next) {
  const requestId = req.requestId || 'unassigned-request-id';

  let statusCode = 500;
  let safeMessage = 'An unexpected internal server error occurred';

  // 1. Malformed JSON payload from express.json()
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    statusCode = 400;
    safeMessage = 'Malformed JSON payload in request body';
  }
  // 2. Request payload exceeds configured body limit
  else if (err?.type === 'entity.too.large' || err?.status === 413) {
    statusCode = 413;
    safeMessage = 'Request payload exceeds maximum allowed size';
  }
  // 3. Zod validation failure
  else if (err?.name === 'ZodError') {
    statusCode = 400;
    safeMessage = 'Request validation failed';
  }
  // 4. PostgreSQL / database error (never leak table/constraint/connection internals)
  else if (isDatabaseError(err)) {
    statusCode = 500;
    safeMessage = 'A database error occurred while processing the request';
  }
  // 5. Known operational AppError
  else if (err?.isOperational && typeof err.statusCode === 'number') {
    statusCode = err.statusCode;
    safeMessage = err.message;
  }

  const logPayload = {
    requestId,
    method: req.method,
    path: req.originalUrl,
    statusCode,
    errorName: err?.name || 'Error',
    errorCode: err?.code,
    errorMessage: err?.message
  };

  if (statusCode >= 500) {
    logger.error('Request failed', logPayload);
  } else {
    logger.warn('Request failed', logPayload);
  }

  res.status(statusCode).json({
    success: false,
    message: safeMessage,
    requestId,
    ...(err?.isOperational && err?.details ? { details: err.details } : {})
  });
}
