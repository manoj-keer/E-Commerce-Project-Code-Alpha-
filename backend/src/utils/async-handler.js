/**
 * Wraps asynchronous Express route handlers and forwards rejected promises
 * to the centralized error middleware.
 *
 * @param {Function} fn - Asynchronous Express middleware/controller
 * @returns {import('express').RequestHandler}
 */
export function asyncHandler(fn) {
  return function wrappedAsyncHandler(req, res, next) {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}
