import { apiRequest } from '../api/http-client.js';

/**
 * Product Review API wrappers (`/api/products/:id/reviews`, `/api/reviews/*`).
 * All calls go through the shared cookie-authenticated API client (CSRF,
 * silent session refresh, no token storage).
 */

/**
 * Fetches APPROVED reviews for a product with summary aggregates.
 *
 * @param {string} productId
 * @param {{ page?: number, limit?: number, sort?: string }} [query={}]
 * @param {{ fetchImpl?: typeof fetch }} [options={}]
 * @returns {Promise<{ items: Array<object>, pagination: object, summary: object }>}
 */
export async function fetchProductReviews(productId, query = {}, options = {}) {
  const params = new URLSearchParams();
  if (query.page) params.set('page', String(query.page));
  if (query.limit) params.set('limit', String(query.limit));
  if (query.sort) params.set('sort', String(query.sort));
  const qs = params.toString();

  const res = await apiRequest(
    `/api/products/${encodeURIComponent(productId)}/reviews${qs ? `?${qs}` : ''}`,
    { fetchImpl: options.fetchImpl }
  );

  return {
    items: res.data?.items || [],
    pagination: res.data?.pagination || { page: 1, limit: 10, totalItems: 0, totalPages: 1 },
    summary: res.data?.summary || { reviewCount: 0, averageRating: 0 }
  };
}

/**
 * Submits a review for moderation (`POST /api/products/:productId/reviews`).
 *
 * @param {string} productId
 * @param {{ rating: number, title?: string|null, reviewText?: string|null }} payload
 * @param {{ fetchImpl?: typeof fetch }} [options={}]
 * @returns {Promise<object>} the created review (status PENDING)
 */
export async function submitProductReview(productId, payload, options = {}) {
  const res = await apiRequest(
    `/api/products/${encodeURIComponent(productId)}/reviews`,
    {
      method: 'POST',
      body: payload,
      fetchImpl: options.fetchImpl
    }
  );
  return res.data?.review || null;
}

/**
 * Updates the customer's own review (re-enters moderation).
 *
 * @param {string} reviewId
 * @param {{ rating?: number, title?: string|null, reviewText?: string|null }} payload
 * @param {{ fetchImpl?: typeof fetch }} [options={}]
 * @returns {Promise<object>}
 */
export async function updateMyReview(reviewId, payload, options = {}) {
  const res = await apiRequest(`/api/reviews/${encodeURIComponent(reviewId)}`, {
    method: 'PATCH',
    body: payload,
    fetchImpl: options.fetchImpl
  });
  return res.data?.review || null;
}

/**
 * Deletes the customer's own review.
 *
 * @param {string} reviewId
 * @param {{ fetchImpl?: typeof fetch }} [options={}]
 * @returns {Promise<{ deleted: boolean }>}
 */
export async function deleteMyReview(reviewId, options = {}) {
  const res = await apiRequest(`/api/reviews/${encodeURIComponent(reviewId)}`, {
    method: 'DELETE',
    fetchImpl: options.fetchImpl
  });
  return res.data || { deleted: true };
}

/**
 * Lists the customer's own reviews (profile page).
 *
 * @param {{ page?: number, limit?: number }} [query={}]
 * @param {{ fetchImpl?: typeof fetch }} [options={}]
 * @returns {Promise<{ items: Array<object>, pagination: object }>}
 */
export async function fetchMyReviews(query = {}, options = {}) {
  const params = new URLSearchParams();
  if (query.page) params.set('page', String(query.page));
  if (query.limit) params.set('limit', String(query.limit));
  const qs = params.toString();

  const res = await apiRequest(`/api/reviews/mine${qs ? `?${qs}` : ''}`, {
    fetchImpl: options.fetchImpl
  });
  return {
    items: res.data?.items || [],
    pagination: res.data?.pagination || { page: 1, limit: 10, totalItems: 0, totalPages: 1 }
  };
}
