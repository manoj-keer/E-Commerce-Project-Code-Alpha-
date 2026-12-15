/**
 * Standardized operational error class for predictable HTTP error responses.
 */
export class AppError extends Error {
  /**
   * @param {string} message - Safe human-readable error message
   * @param {number} [statusCode=500] - HTTP status code
   * @param {object} [options={}] - Optional metadata
   */
  constructor(message, statusCode = 500, options = {}) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = options.code || 'APPLICATION_ERROR';
    this.details = options.details ?? null;
    this.isOperational = options.isOperational ?? true;
    Error.captureStackTrace?.(this, this.constructor);
  }
}
