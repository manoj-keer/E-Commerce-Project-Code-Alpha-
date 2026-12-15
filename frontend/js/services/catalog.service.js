import { apiRequest } from '../api/http-client.js';
import { FRONTEND_CONFIG } from '../config/env.js';

/**
 * Product Catalog & Category Service Layer.
 * Connects directly to the real PostgreSQL-backed Express endpoints:
 * - `GET /api/categories`
 * - `GET /api/categories/:slug`
 * - `GET /api/products`
 * - `GET /api/products/search`
 * - `GET /api/products/:slug`
 */

/**
 * Fetches all active product categories (`GET /api/categories`).
 *
 * @param {object} [options={}]
 * @returns {Promise<Array<object>>}
 */
export async function fetchCategories(options = {}) {
  const res = await apiRequest('/api/categories', {
    method: 'GET',
    fetchImpl: options.fetchImpl
  });
  if (Array.isArray(res.data?.categories)) {
    return res.data.categories;
  }
  return Array.isArray(res.data) ? res.data : [];
}

/**
 * Fetches details for a single category by slug (`GET /api/categories/:slug`).
 *
 * @param {string} slug
 * @param {object} [options={}]
 * @returns {Promise<object>}
 */
export async function fetchCategoryBySlug(slug, options = {}) {
  const safeSlug = encodeURIComponent(String(slug || '').trim());
  const res = await apiRequest(`/api/categories/${safeSlug}`, {
    method: 'GET',
    fetchImpl: options.fetchImpl
  });
  return res.data?.category || (res.data?.slug ? res.data : null);
}

/**
 * Fetches paginated products (`GET /api/products` or `GET /api/products/search` when `q` is present).
 *
 * @param {object} [filters={}]
 * @param {number} [filters.page=1]
 * @param {number} [filters.limit]
 * @param {string} [filters.q]
 * @param {string} [filters.category]
 * @param {number | string} [filters.minPrice]
 * @param {number | string} [filters.maxPrice]
 * @param {boolean} [filters.inStock]
 * @param {boolean} [filters.featured]
 * @param {'newest' | 'price_asc' | 'price_desc' | 'name_asc'} [filters.sort='newest']
 * @param {object} [options={}]
 */
export async function fetchCatalogProducts(filters = {}, options = {}) {
  const trimmedQuery = filters.q ? String(filters.q).trim() : '';
  const endpoint = trimmedQuery ? '/api/products/search' : '/api/products';

  const queryParams = {
    page: filters.page || 1,
    limit: filters.limit || FRONTEND_CONFIG.defaultPageSize,
    q: trimmedQuery || undefined,
    category: filters.category || undefined,
    minPrice:
      filters.minPrice !== undefined && filters.minPrice !== ''
        ? filters.minPrice
        : undefined,
    maxPrice:
      filters.maxPrice !== undefined && filters.maxPrice !== ''
        ? filters.maxPrice
        : undefined,
    inStock:
      filters.inStock === true || filters.inStock === 'true' ? 'true' : undefined,
    featured:
      filters.featured === true || filters.featured === 'true' ? 'true' : undefined,
    sort: filters.sort || 'newest'
  };

  const res = await apiRequest(endpoint, {
    method: 'GET',
    query: queryParams,
    fetchImpl: options.fetchImpl
  });

  const list = Array.isArray(res.data?.products)
    ? res.data.products
    : Array.isArray(res.data?.items)
      ? res.data.items
      : Array.isArray(res.data)
        ? res.data
        : [];

  const pagination = res.data?.pagination || {
    page: Number(queryParams.page),
    limit: Number(queryParams.limit),
    totalItems: list.length,
    totalPages: 1,
    hasNextPage: false,
    hasPreviousPage: false
  };

  return {
    items: list,
    products: list,
    pagination
  };
}

/**
 * Fetches full product details by slug (`GET /api/products/:slug`).
 *
 * @param {string} slug
 * @param {object} [options={}]
 * @returns {Promise<object>}
 */
export async function fetchProductBySlug(slug, options = {}) {
  const safeSlug = encodeURIComponent(String(slug || '').trim());
  const res = await apiRequest(`/api/products/${safeSlug}`, {
    method: 'GET',
    fetchImpl: options.fetchImpl
  });
  return res.data?.product || (res.data?.slug ? res.data : null);
}
