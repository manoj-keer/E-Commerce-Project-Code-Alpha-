import { apiRequest } from '../api/http-client.js';

export async function validateCoupon(code, subtotal, options = {}) {
  const res = await apiRequest('/api/coupons/validate', {
    method: 'POST',
    body: { code, subtotal },
    fetchImpl: options.fetchImpl
  });
  return res.data || res;
}

export async function fetchAdminCoupons(options = {}) {
  const res = await apiRequest('/api/admin/coupons', {
    method: 'GET',
    fetchImpl: options.fetchImpl
  });
  return Array.isArray(res.data?.coupons) ? res.data.coupons : Array.isArray(res.data) ? res.data : [];
}

export async function createAdminCoupon(data, options = {}) {
  const res = await apiRequest('/api/admin/coupons', {
    method: 'POST',
    body: data,
    fetchImpl: options.fetchImpl
  });
  return res.data?.coupon || res.data;
}

export async function updateAdminCoupon(id, data, options = {}) {
  const res = await apiRequest(`/api/admin/coupons/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: data,
    fetchImpl: options.fetchImpl
  });
  return res.data?.coupon || res.data;
}

export async function setAdminCouponActive(id, isActive, options = {}) {
  const res = await apiRequest(`/api/admin/coupons/${encodeURIComponent(id)}/status`, {
    method: 'PATCH',
    body: { isActive },
    fetchImpl: options.fetchImpl
  });
  return res.data?.coupon || res.data;
}
