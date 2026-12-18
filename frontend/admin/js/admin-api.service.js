import {
  ApiClientError,
  apiRequest,
  buildApiUrl,
  ensureCsrfToken,
  getCsrfToken,
  setCsrfToken
} from '../../js/api/http-client.js';

/**
 * Admin API Service Layer.
 *
 * Strictly binds to real, verified backend endpoints in:
 * - `/backend/src/routes/admin.routes.js`
 * - `/backend/src/routes/order.routes.js`
 * - `/backend/src/routes/catalog.routes.js`
 *
 * Every mutation automatically inherits `credentials: 'include'` and
 * `X-CSRF-Token` injection from `/frontend/js/api/http-client.js`.
 */

// ============================================================================
// 1. Dashboard Overview & Business Analytics
// ============================================================================

export async function fetchDashboardOverview(params = {}, options = {}) {
  const res = await apiRequest('/api/admin/dashboard/overview', {
    method: 'GET',
    query: {
      lowStockThreshold: params.lowStockThreshold
    },
    fetchImpl: options.fetchImpl
  });
  return res.data || {};
}

export async function fetchSalesAnalytics(params = {}, options = {}) {
  const res = await apiRequest('/api/admin/analytics/sales', {
    method: 'GET',
    query: {
      period: params.period,
      startDate: params.startDate,
      endDate: params.endDate
    },
    fetchImpl: options.fetchImpl
  });
  return res.data || {};
}

export async function fetchOrdersAnalytics(params = {}, options = {}) {
  const res = await apiRequest('/api/admin/analytics/orders', {
    method: 'GET',
    query: {
      period: params.period,
      startDate: params.startDate,
      endDate: params.endDate
    },
    fetchImpl: options.fetchImpl
  });
  return res.data || {};
}

export async function fetchProductsAnalytics(params = {}, options = {}) {
  const res = await apiRequest('/api/admin/analytics/products', {
    method: 'GET',
    query: {
      period: params.period,
      startDate: params.startDate,
      endDate: params.endDate,
      limit: params.limit
    },
    fetchImpl: options.fetchImpl
  });
  return res.data || {};
}

export async function fetchCustomersAnalytics(params = {}, options = {}) {
  const res = await apiRequest('/api/admin/analytics/customers', {
    method: 'GET',
    query: {
      period: params.period,
      startDate: params.startDate,
      endDate: params.endDate,
      limit: params.limit
    },
    fetchImpl: options.fetchImpl
  });
  return res.data || {};
}

export async function fetchAuditLogs(params = {}, options = {}) {
  const res = await apiRequest('/api/admin/audit-logs', {
    method: 'GET',
    query: {
      page: params.page,
      limit: params.limit,
      action: params.action,
      targetEntityType: params.targetEntityType
    },
    fetchImpl: options.fetchImpl
  });
  return res.data || { auditLogs: [], pagination: {} };
}

// ============================================================================
// 2. Admin Order Management
// ============================================================================

export async function fetchAdminOrders(params = {}, options = {}) {
  const res = await apiRequest('/api/admin/orders', {
    method: 'GET',
    query: {
      page: params.page || 1,
      limit: params.limit || 10,
      orderStatus: params.orderStatus,
      paymentStatus: params.paymentStatus,
      search: params.search,
      startDate: params.startDate,
      endDate: params.endDate
    },
    fetchImpl: options.fetchImpl
  });
  return res.data || { orders: [], pagination: {} };
}

export async function fetchAdminOrderById(orderId, options = {}) {
  const safeId = encodeURIComponent(String(orderId || '').trim());
  const res = await apiRequest(`/api/admin/orders/${safeId}`, {
    method: 'GET',
    fetchImpl: options.fetchImpl
  });
  return res.data?.order || null;
}

export async function updateAdminOrderStatusWithFeedback(
  orderId,
  payload,
  options = {}
) {
  const safeId = encodeURIComponent(String(orderId || '').trim());
  const body = {
    orderStatus: payload.orderStatus
  };
  if (payload.paymentStatus) {
    body.paymentStatus = payload.paymentStatus;
  }
  if (payload.note && String(payload.note).trim().length > 0) {
    body.note = String(payload.note).trim();
  }

  const res = await apiRequest(`/api/admin/orders/${safeId}/status`, {
    method: 'PATCH',
    body,
    fetchImpl: options.fetchImpl
  });
  return {
    order: res.data?.order || null,
    message: res.message || 'Order status updated successfully'
  };
}

export async function updateAdminOrderStatus(orderId, payload, options = {}) {
  const result = await updateAdminOrderStatusWithFeedback(orderId, payload, options);
  return result.order;
}

// ============================================================================
// 3. Product Catalog, Categories & Product Images
// ============================================================================

export async function fetchAdminCategories(options = {}) {
  const res = await apiRequest('/api/categories', {
    method: 'GET',
    fetchImpl: options.fetchImpl
  });
  return Array.isArray(res.data?.categories) ? res.data.categories : [];
}

export async function createAdminCategory(payload, options = {}) {
  const res = await apiRequest('/api/admin/categories', {
    method: 'POST',
    body: payload,
    fetchImpl: options.fetchImpl
  });
  return res.data?.category || null;
}

export async function updateAdminCategory(categoryId, payload, options = {}) {
  const safeId = encodeURIComponent(String(categoryId || '').trim());
  const res = await apiRequest(`/api/admin/categories/${safeId}`, {
    method: 'PATCH',
    body: payload,
    fetchImpl: options.fetchImpl
  });
  return res.data?.category || null;
}

export async function deactivateAdminCategory(categoryId, options = {}) {
  const safeId = encodeURIComponent(String(categoryId || '').trim());
  const res = await apiRequest(`/api/admin/categories/${safeId}`, {
    method: 'DELETE',
    fetchImpl: options.fetchImpl
  });
  return res.data?.category || null;
}

/**
 * Lists all products (both active and inactive) via `GET /api/admin/inventory`,
 * returning category, SKU, price, stockQuantity, stockStatus, isActive,
 * isFeatured, primaryImageUrl, createdAt, and updatedAt.
 */
export async function fetchAdminProductsList(params = {}, options = {}) {
  const res = await apiRequest('/api/admin/inventory', {
    method: 'GET',
    query: {
      page: params.page || 1,
      limit: params.limit || 20,
      stockStatus: params.stockStatus || 'all',
      lowStockThreshold: params.lowStockThreshold || 5,
      categoryId: params.categoryId,
      search: params.search,
      isActive: params.isActive,
      sort: params.sort || 'updated_desc'
    },
    fetchImpl: options.fetchImpl
  });
  return res.data || { summary: {}, items: [], pagination: {} };
}

/**
 * Fetches full authoritative product details (including inactive products and images)
 * via `GET /api/admin/products/:id`.
 */
export async function fetchAdminProductById(productId, options = {}) {
  const safeId = encodeURIComponent(String(productId || '').trim());
  const res = await apiRequest(`/api/admin/products/${safeId}`, {
    method: 'GET',
    fetchImpl: options.fetchImpl
  });
  return res.data?.product || null;
}

export async function fetchPublicProductDetailsBySlug(slug, options = {}) {
  const safeSlug = encodeURIComponent(String(slug || '').trim());
  const res = await apiRequest(`/api/products/${safeSlug}`, {
    method: 'GET',
    fetchImpl: options.fetchImpl
  });
  return res.data?.product || null;
}

export async function createAdminProduct(payload, options = {}) {
  const res = await apiRequest('/api/admin/products', {
    method: 'POST',
    body: payload,
    fetchImpl: options.fetchImpl
  });
  return res.data?.product || null;
}

export async function updateAdminProduct(productId, payload, options = {}) {
  const safeId = encodeURIComponent(String(productId || '').trim());
  const res = await apiRequest(`/api/admin/products/${safeId}`, {
    method: 'PATCH',
    body: payload,
    fetchImpl: options.fetchImpl
  });
  return res.data?.product || null;
}

export async function deactivateAdminProduct(productId, options = {}) {
  const safeId = encodeURIComponent(String(productId || '').trim());
  const res = await apiRequest(`/api/admin/products/${safeId}`, {
    method: 'DELETE',
    fetchImpl: options.fetchImpl
  });
  return res.data?.product || null;
}

export async function attachAdminProductImage(productId, payload, options = {}) {
  const safeId = encodeURIComponent(String(productId || '').trim());
  const res = await apiRequest(`/api/admin/products/${safeId}/images`, {
    method: 'POST',
    body: payload,
    fetchImpl: options.fetchImpl
  });
  return res.data?.image || null;
}

/**
 * Uploads or attaches a product image with real upload progress reporting when running
 * in a browser XMLHttpRequest environment, or delegates cleanly to `apiRequest` when
 * a custom `fetchImpl` (e.g., unit test mock) is supplied.
 */
export async function uploadProductImageWithProgress(productId, payload, options = {}) {
  const { onProgress, fetchImpl } = options;

  if (fetchImpl || typeof XMLHttpRequest === 'undefined') {
    onProgress?.(15);
    const image = await attachAdminProductImage(productId, payload, { fetchImpl });
    onProgress?.(100);
    return image;
  }

  const safeId = encodeURIComponent(String(productId || '').trim());
  const endpointUrl = buildApiUrl(`/api/admin/products/${safeId}/images`);

  async function sendXhr(retryAllowed) {
    const csrfToken = await ensureCsrfToken();
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', endpointUrl, true);
      xhr.withCredentials = true;
      xhr.setRequestHeader('Accept', 'application/json');
      xhr.setRequestHeader('Content-Type', 'application/json');
      if (csrfToken) {
        xhr.setRequestHeader('X-CSRF-Token', csrfToken);
      }

      if (xhr.upload && typeof onProgress === 'function') {
        xhr.upload.onprogress = (evt) => {
          if (evt.lengthComputable && evt.total > 0) {
            const pct = Math.min(92, Math.max(5, Math.round((evt.loaded / evt.total) * 90)));
            onProgress(pct);
          }
        };
      }

      xhr.onerror = () => {
        reject(
          new ApiClientError(
            'Unable to connect to the server during image upload.',
            { status: 0, isNetworkError: true }
          )
        );
      };

      xhr.onload = async () => {
        const rotatedCsrf = xhr.getResponseHeader?.('x-csrf-token');
        if (rotatedCsrf) {
          setCsrfToken(rotatedCsrf);
        }

        let body = null;
        try {
          body = xhr.responseText ? JSON.parse(xhr.responseText) : null;
        } catch {
          body = null;
        }

        if (xhr.status === 401 && retryAllowed) {
          try {
            const refreshRes = await fetch(buildApiUrl('/api/auth/refresh'), {
              method: 'POST',
              headers: {
                Accept: 'application/json',
                ...(getCsrfToken() ? { 'X-CSRF-Token': getCsrfToken() } : {})
              },
              credentials: 'include'
            });
            if (refreshRes.ok) {
              const refreshBody = await refreshRes.json().catch(() => null);
              if (refreshBody?.data?.csrfToken) {
                setCsrfToken(refreshBody.data.csrfToken);
              }
              const retried = await sendXhr(false);
              resolve(retried);
              return;
            }
          } catch {
            // Fall through to 401 error below
          }
        }

        if (xhr.status < 200 || xhr.status >= 300 || body?.success === false) {
          const msg =
            body?.message ||
            body?.error?.message ||
            `Image upload failed with HTTP status ${xhr.status}.`;
          reject(
            new ApiClientError(msg, {
              status: xhr.status,
              requestId: body?.requestId || xhr.getResponseHeader?.('x-request-id') || null,
              details: body?.details || null
            })
          );
          return;
        }

        onProgress?.(100);
        resolve(body?.data?.image || null);
      };

      xhr.send(JSON.stringify(payload));
    });
  }

  return sendXhr(true);
}

export async function deleteAdminProductImage(productId, imageId, options = {}) {
  const safeProductId = encodeURIComponent(String(productId || '').trim());
  const safeImageId = encodeURIComponent(String(imageId || '').trim());
  const res = await apiRequest(
    `/api/admin/products/${safeProductId}/images/${safeImageId}`,
    {
      method: 'DELETE',
      fetchImpl: options.fetchImpl
    }
  );
  return res.data?.image || null;
}

// ============================================================================
// 4. Customer Management
// ============================================================================

export async function fetchAdminCustomers(params = {}, options = {}) {
  const res = await apiRequest('/api/admin/customers', {
    method: 'GET',
    query: {
      page: params.page || 1,
      limit: params.limit || 20,
      search: params.search,
      isActive: params.isActive,
      sort: params.sort || 'newest'
    },
    fetchImpl: options.fetchImpl
  });
  return res.data || { customers: [], pagination: {} };
}

export async function fetchAdminCustomerDetails(customerId, options = {}) {
  const safeId = encodeURIComponent(String(customerId || '').trim());
  const res = await apiRequest(`/api/admin/customers/${safeId}`, {
    method: 'GET',
    fetchImpl: options.fetchImpl
  });
  return res.data?.customer || null;
}

export async function updateAdminCustomerStatus(customerId, payload, options = {}) {
  const safeId = encodeURIComponent(String(customerId || '').trim());
  const body = {
    isActive: Boolean(payload.isActive)
  };
  if (payload.reason && String(payload.reason).trim().length > 0) {
    body.reason = String(payload.reason).trim();
  }

  const res = await apiRequest(`/api/admin/customers/${safeId}/status`, {
    method: 'PATCH',
    body,
    fetchImpl: options.fetchImpl
  });
  return {
    ...(res.data || {}),
    message: res.message || ''
  };
}

// ============================================================================
// 5. Inventory Management & Adjustment History
// ============================================================================

export async function fetchAdminInventoryOverview(params = {}, options = {}) {
  const res = await apiRequest('/api/admin/inventory', {
    method: 'GET',
    query: {
      page: params.page || 1,
      limit: params.limit || 20,
      stockStatus: params.stockStatus || 'all',
      lowStockThreshold: params.lowStockThreshold || 5,
      categoryId: params.categoryId,
      search: params.search,
      isActive: params.isActive,
      sort: params.sort || 'stock_asc'
    },
    fetchImpl: options.fetchImpl
  });
  return res.data || { summary: {}, items: [], pagination: {} };
}

export async function fetchGlobalInventoryHistory(params = {}, options = {}) {
  const res = await apiRequest('/api/admin/inventory/history', {
    method: 'GET',
    query: {
      page: params.page || 1,
      limit: params.limit || 20,
      productId: params.productId,
      referenceType: params.referenceType
    },
    fetchImpl: options.fetchImpl
  });
  return res.data || { history: [], pagination: {} };
}

export async function fetchProductInventoryHistory(productId, params = {}, options = {}) {
  const safeId = encodeURIComponent(String(productId || '').trim());
  const res = await apiRequest(`/api/admin/products/${safeId}/inventory/history`, {
    method: 'GET',
    query: {
      page: params.page || 1,
      limit: params.limit || 20
    },
    fetchImpl: options.fetchImpl
  });
  return res.data || { history: [], pagination: {} };
}

export async function adjustProductInventory(productId, payload, options = {}) {
  const safeId = encodeURIComponent(String(productId || '').trim());
  const res = await apiRequest(`/api/admin/products/${safeId}/inventory/adjust`, {
    method: 'POST',
    body: {
      adjustmentAmount: Number(payload.adjustmentAmount),
      reason: String(payload.reason || '').trim(),
      referenceType: payload.referenceType || 'MANUAL_ADJUSTMENT'
    },
    fetchImpl: options.fetchImpl
  });
  return res.data || {};
}

// ============================================================================
// Coupon Management (backend/src/routes/coupon.routes.js)
// ============================================================================

export async function fetchAdminCoupons(params = {}, options = {}) {
  const res = await apiRequest('/api/admin/coupons', {
    method: 'GET',
    query: {
      page: params.page || 1,
      limit: params.limit || 20,
      search: params.search,
      status: params.status
    },
    fetchImpl: options.fetchImpl
  });
  return res.data || { coupons: [], pagination: {} };
}

export async function createAdminCoupon(payload, options = {}) {
  const res = await apiRequest('/api/admin/coupons', {
    method: 'POST',
    body: payload,
    fetchImpl: options.fetchImpl
  });
  return res.data?.coupon || null;
}

export async function updateAdminCoupon(couponId, payload, options = {}) {
  const safeId = encodeURIComponent(String(couponId || '').trim());
  const res = await apiRequest(`/api/admin/coupons/${safeId}`, {
    method: 'PATCH',
    body: payload,
    fetchImpl: options.fetchImpl
  });
  return res.data?.coupon || null;
}

export async function activateAdminCoupon(couponId, options = {}) {
  const safeId = encodeURIComponent(String(couponId || '').trim());
  const res = await apiRequest(`/api/admin/coupons/${safeId}/activate`, {
    method: 'POST',
    fetchImpl: options.fetchImpl
  });
  return res.data?.coupon || null;
}

export async function deactivateAdminCoupon(couponId, options = {}) {
  const safeId = encodeURIComponent(String(couponId || '').trim());
  const res = await apiRequest(`/api/admin/coupons/${safeId}/deactivate`, {
    method: 'POST',
    fetchImpl: options.fetchImpl
  });
  return res.data?.coupon || null;
}

export async function deleteAdminCoupon(couponId, options = {}) {
  const safeId = encodeURIComponent(String(couponId || '').trim());
  const res = await apiRequest(`/api/admin/coupons/${safeId}`, {
    method: 'DELETE',
    fetchImpl: options.fetchImpl
  });
  return res.data || { deleted: true };
}

// ============================================================================
// Review Moderation (backend/src/routes/review.routes.js)
// ============================================================================

export async function fetchAdminReviews(params = {}, options = {}) {
  const res = await apiRequest('/api/admin/reviews', {
    method: 'GET',
    query: {
      page: params.page || 1,
      limit: params.limit || 20,
      status: params.status,
      search: params.search
    },
    fetchImpl: options.fetchImpl
  });
  return res.data || { items: [], pagination: {} };
}

export async function moderateAdminReview(reviewId, payload, options = {}) {
  const safeId = encodeURIComponent(String(reviewId || '').trim());
  const res = await apiRequest(`/api/admin/reviews/${safeId}/status`, {
    method: 'PATCH',
    body: {
      status: payload.status,
      moderationNote: payload.moderationNote || null
    },
    fetchImpl: options.fetchImpl
  });
  return res.data?.review || null;
}
