import { AppError } from '../utils/app-error.js';

/**
 * Handles requests to unknown routes by forwarding a 404 AppError
 * to the centralized error middleware.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} _res
 * @param {import('express').NextFunction} next
 */
export function notFoundMiddleware(req, _res, next) {
  next(
    new AppError(`Requested resource not found: ${req.method} ${req.originalUrl}`, 404, {
      code: 'RESOURCE_NOT_FOUND'
    })
  );
}
