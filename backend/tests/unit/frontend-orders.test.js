import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';

import { setCsrfToken } from '../../../frontend/js/api/http-client.js';
import { clearAuthSession } from '../../../frontend/js/services/auth.service.js';
import {
  resetStorefrontCounts
} from '../../../frontend/js/services/cart-wishlist.service.js';
import {
  cancelCustomerOrder,
  fetchCustomerOrders
} from '../../../frontend/js/services/checkout.service.js';
import {
  createOrderCard,
  describeOrderStatus,
  describePaymentStatus,
  initOrdersPage
} from '../../../frontend/js/pages/orders.page.js';
import {
  createOrderDetailItemRow,
  describeCustomerCancellable,
  getRequestedOrderId,
  initOrderDetailsPage,
  renderStatusTimeline
} from '../../../frontend/js/pages/order-details.page.js';

/**
 * Lightweight standards-aligned DOM harness matching
 * `frontend-cart-wishlist.test.js` / `frontend-checkout.test.js`.
 */
class FakeClassList {
  constructor(owner) {
    this.owner = owner;
    this.set = new Set();
  }
  syncFromClassName(str) {
    this.set.clear();
    String(str || '')
      .split(/\s+/)
      .filter(Boolean)
      .forEach((c) => this.set.add(c));
  }
  syncToOwner() {
    this.owner._className = Array.from(this.set).join(' ');
  }
  add(...tokens) {
    tokens.filter(Boolean).forEach((t) => this.set.add(t));
    this.syncToOwner();
  }
  remove(...tokens) {
    tokens.forEach((t) => this.set.delete(t));
    this.syncToOwner();
  }
  contains(token) {
    return this.set.has(token);
  }
}

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = String(tagName || 'div').toUpperCase();
    this.ownerDocument = ownerDocument;
    this._className = '';
    this.classList = new FakeClassList(this);
    this.attrs = new Map();
    this.dataset = {};
    this.children = [];
    this.parentNode = null;
    this._textContent = '';
    this.listeners = new Map();
    this.disabled = false;
    this.value = '';
    this.checked = false;
  }

  get className() {
    return this._className;
  }

  set className(val) {
    this._className = String(val || '');
    this.classList.syncFromClassName(this._className);
  }

  get id() {
    return this.attrs.get('id') || '';
  }

  set id(val) {
    this.setAttribute('id', val);
  }

  get textContent() {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return (
      this._textContent +
      this.children.map((c) => c.textContent || '').join('')
    );
  }

  set textContent(val) {
    this.children = [];
    this._textContent = val === null || val === undefined ? '' : String(val);
  }

  get firstChild() {
    return this.children[0] || null;
  }

  setAttribute(name, value) {
    const strVal = String(value);
    this.attrs.set(name, strVal);
    if (name === 'id' && this.ownerDocument) {
      this.ownerDocument.registerId(strVal, this);
    }
    if (name === 'disabled') {
      this.disabled = true;
    }
    if (name === 'value') {
      this.value = strVal;
    }
  }

  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null;
  }

  removeAttribute(name) {
    this.attrs.delete(name);
    if (name === 'disabled') {
      this.disabled = false;
    }
  }

  appendChild(child) {
    if (!child) return child;
    child.parentNode = this;
    this.children.push(child);
    if (this.ownerDocument) {
      this.ownerDocument.indexSubtree(child);
    }
    return child;
  }

  append(...nodes) {
    for (const node of nodes) {
      if (node && typeof node === 'object') {
        this.appendChild(node);
      }
    }
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  contains(target) {
    if (this === target) return true;
    return this.children.some((c) => c.contains && c.contains(target));
  }

  addEventListener(type, handler) {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, []);
    }
    this.listeners.get(type).push(handler);
  }

  removeEventListener(type, handler) {
    const arr = this.listeners.get(type) || [];
    const idx = arr.indexOf(handler);
    if (idx !== -1) arr.splice(idx, 1);
  }

  async dispatchEvent(type, eventInit = {}) {
    const handlers = [...(this.listeners.get(type) || [])];
    const event = {
      type,
      target: this,
      key: eventInit.key || '',
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      ...eventInit
    };
    for (const h of handlers) {
      await h(event);
    }
    return event;
  }

  focus() {
    if (this.ownerDocument) {
      this.ownerDocument.activeElement = this;
    }
  }

  findAll(predicate, results = []) {
    if (predicate(this)) {
      results.push(this);
    }
    for (const child of this.children) {
      if (child.findAll) {
        child.findAll(predicate, results);
      }
    }
    return results;
  }
}

class FakeDocument {
  constructor() {
    this.idMap = new Map();
    this.body = new FakeElement('body', this);
    this.activeElement = null;
    this.listeners = new Map();
    this.readyState = 'complete';
  }

  createElement(tag) {
    return new FakeElement(tag, this);
  }

  registerId(id, el) {
    if (id) this.idMap.set(id, el);
  }

  indexSubtree(el) {
    if (!el || typeof el !== 'object') return;
    if (el.id) this.idMap.set(el.id, el);
    for (const child of el.children || []) {
      this.indexSubtree(child);
    }
  }

  getElementById(id) {
    const candidate = this.idMap.get(id) || null;
    if (candidate && this.body.contains(candidate)) {
      return candidate;
    }
    const found = this.body.findAll((el) => el.id === id);
    return found[0] || null;
  }

  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(handler);
  }

  removeEventListener(type, handler) {
    const arr = this.listeners.get(type) || [];
    const idx = arr.indexOf(handler);
    if (idx !== -1) arr.splice(idx, 1);
  }

  async dispatchEvent(type, eventInit = {}) {
    const handlers = [...(this.listeners.get(type) || [])];
    for (const h of handlers) {
      await h({ type, ...eventInit });
    }
  }
}

function createJsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name) =>
        name.toLowerCase() === 'content-type' ? 'application/json' : null
    },
    json: async () => payload,
    text: async () => JSON.stringify(payload)
  };
}

// ---------------------------------------------------------------------------
// Fixtures (shapes mirror backend DTO formatters exactly)
// ---------------------------------------------------------------------------

const ORDER_ID = 'f0a1b2c3-0000-4000-8000-0000000000ff';
const ORDER_ID_2 = 'e0a1b2c3-0000-4000-8000-0000000000ee';

const ADDRESS_SNAPSHOT = {
  recipientName: 'Ada Lovelace',
  phone: '+91 9876543210',
  addressLine1: '12 Lal Bazaar Street',
  addressLine2: 'Flat 4B',
  city: 'Udaipur',
  state: 'Rajasthan',
  postalCode: '313001',
  country: 'India'
};

function buildOrderRow(overrides = {}) {
  return {
    id: ORDER_ID,
    orderNumber: 'ORD-20261215-8F3K2Q9Z',
    userId: 'u-1',
    shippingAddressId: 'a1b2c3d4-0000-4000-8000-000000000001',
    shippingAddressSnapshot: { ...ADDRESS_SNAPSHOT },
    orderStatus: 'PENDING',
    paymentMethod: 'COD',
    paymentStatus: 'PENDING',
    subtotal: '265.00',
    discountAmount: '0.00',
    shippingAmount: '0.00',
    totalAmount: '265.00',
    itemCount: 2,
    idempotencyKey: 'attempt-key-12345',
    cancelledAt: null,
    cancellationReason: null,
    inventoryRestoredAt: null,
    createdAt: '2026-12-15T09:30:00.000Z',
    updatedAt: '2026-12-15T09:30:00.000Z',
    ...overrides
  };
}

function buildOrderDetail(overrides = {}) {
  return buildOrderRow({
    orderStatus: 'CONFIRMED',
    items: [
      {
        id: 'oi-1',
        orderId: ORDER_ID,
        productId: 'prod-1',
        productNameSnapshot: 'Atelier Merino Throw',
        skuSnapshot: 'ATH-001',
        imageUrlSnapshot:
          'https://res.cloudinary.com/demo/image/upload/throw.jpg',
        unitPrice: '110.00',
        quantity: 2,
        lineTotal: '220.00',
        createdAt: '2026-12-15T09:30:00.000Z'
      },
      {
        id: 'oi-2',
        orderId: ORDER_ID,
        productId: 'prod-2',
        productNameSnapshot: 'Hand-Glazed Ceramic Carafe',
        skuSnapshot: 'CAR-002',
        imageUrlSnapshot: null,
        unitPrice: '45.00',
        quantity: 1,
        lineTotal: '45.00',
        createdAt: '2026-12-15T09:30:00.000Z'
      }
    ],
    statusHistory: [
      {
        id: 'h-1',
        orderId: ORDER_ID,
        actorUserId: 'u-1',
        actorRole: 'CUSTOMER',
        previousOrderStatus: null,
        newOrderStatus: 'PENDING',
        previousPaymentStatus: null,
        newPaymentStatus: 'PENDING',
        note: null,
        createdAt: '2026-12-15T09:30:00.000Z'
      },
      {
        id: 'h-2',
        orderId: ORDER_ID,
        actorUserId: 'admin-1',
        actorRole: 'ADMIN',
        previousOrderStatus: 'PENDING',
        newOrderStatus: 'CONFIRMED',
        previousPaymentStatus: 'PENDING',
        newPaymentStatus: 'PENDING',
        note: 'Order confirmed by store team.',
        createdAt: '2026-12-15T10:00:00.000Z'
      }
    ],
    ...overrides
  });
}

function buildManyOrders(count) {
  const rows = [];
  for (let i = 1; i <= count; i += 1) {
    rows.push(
      buildOrderRow({
        id: `f0a1b2c3-0000-4000-8000-${String(i).padStart(12, '0')}`,
        orderNumber: `ORD-20261215-NUM${String(i).padStart(4, '0')}`,
        createdAt: `2026-12-${String((i % 27) + 1).padStart(2, '0')}T09:30:00.000Z`
      })
    );
  }
  return rows;
}

/**
 * In-memory Orders API double for `GET /api/orders`,
 * `GET /api/orders/:orderId`, and `POST /api/orders/:orderId/cancel`.
 * Hooks (`listImpl`, `detailImpl`, `cancelImpl`) receive
 * `(url, opts, api)` so tests can simulate failures or backend rejections.
 */
function createOrdersServer(options = {}) {
  const state = {
    authUser:
      options.authUser !== undefined
        ? options.authUser
        : { id: 'u-1', fullName: 'Ada Lovelace', email: 'ada@example.com' },
    orders: options.orders || [buildOrderRow()],
    details: options.details || { [ORDER_ID]: buildOrderDetail() },
    listImpl: options.listImpl || null,
    detailImpl: options.detailImpl || null,
    cancelImpl: options.cancelImpl || null,
    listCalls: 0
  };
  const calls = [];
  const cancelRequests = [];
  const api = { state, calls, cancelRequests };

  const fetch = vi.fn(async (url, opts = {}) => {
    const method = opts.method || 'GET';
    calls.push({ url, method, opts });

    if (url === '/api/categories') {
      return createJsonResponse(200, {
        success: true,
        data: { categories: [] }
      });
    }
    if (url === '/api/auth/csrf') {
      return createJsonResponse(200, {
        success: true,
        data: { csrfToken: 'csrf-orders-token' }
      });
    }
    if (url === '/api/auth/me') {
      if (state.authUser) {
        return createJsonResponse(200, {
          success: true,
          data: { user: state.authUser, csrfToken: 'csrf-orders-token' }
        });
      }
      return createJsonResponse(401, {
        success: false,
        message: 'Unauthorized'
      });
    }
    if (url === '/api/auth/refresh') {
      return createJsonResponse(401, {
        success: false,
        message: 'Unauthorized'
      });
    }

    if (url.startsWith('/api/orders?') && method === 'GET') {
      state.listCalls += 1;
      if (state.listImpl) return state.listImpl(url, opts, api);

      const params = new URL(url, 'http://localhost').searchParams;
      const page = Number(params.get('page') || 1);
      const limit = Number(params.get('limit') || 10);
      const orderStatus = params.get('orderStatus') || '';
      const paymentStatus = params.get('paymentStatus') || '';

      let rows = [...state.orders];
      if (orderStatus) {
        rows = rows.filter((o) => o.orderStatus === orderStatus);
      }
      if (paymentStatus) {
        rows = rows.filter((o) => o.paymentStatus === paymentStatus);
      }

      const totalItems = rows.length;
      const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / limit);
      const pageRows = rows.slice((page - 1) * limit, page * limit);

      return createJsonResponse(200, {
        success: true,
        message: 'Customer order history retrieved',
        data: {
          orders: pageRows,
          pagination: {
            page,
            limit,
            totalItems,
            totalPages,
            hasNextPage: page < totalPages,
            hasPrevPage: page > 1 && totalPages > 0
          }
        }
      });
    }

    if (url.startsWith('/api/orders/') && url.endsWith('/cancel') && method === 'POST') {
      const orderId = decodeURIComponent(
        url.split('/').slice(-2)[0]
      );
      cancelRequests.push({
        orderId,
        body: opts.body ? JSON.parse(opts.body) : null,
        headers: opts.headers || {}
      });
      if (state.cancelImpl) return state.cancelImpl(url, opts, api);

      const existing = state.details[orderId];
      if (!existing) {
        return createJsonResponse(404, {
          success: false,
          message: 'Order not found',
          requestId: 'req-cancel-404'
        });
      }
      const cancelled = {
        ...existing,
        orderStatus: 'CANCELLED',
        paymentStatus:
          existing.paymentStatus === 'PAID' ? 'REFUNDED' : 'FAILED',
        cancelledAt: '2026-12-15T11:00:00.000Z',
        cancellationReason: 'Customer requested order cancellation',
        inventoryRestoredAt: '2026-12-15T11:00:00.000Z',
        statusHistory: [
          ...(existing.statusHistory || []),
          {
            id: `h-${(existing.statusHistory || []).length + 1}`,
            orderId,
            actorUserId: 'u-1',
            actorRole: 'CUSTOMER',
            previousOrderStatus: existing.orderStatus,
            newOrderStatus: 'CANCELLED',
            previousPaymentStatus: existing.paymentStatus,
            newPaymentStatus:
              existing.paymentStatus === 'PAID' ? 'REFUNDED' : 'FAILED',
            note: 'Customer requested order cancellation',
            createdAt: '2026-12-15T11:00:00.000Z'
          }
        ]
      };
      state.details[orderId] = cancelled;
      state.orders = state.orders.map((o) =>
        o.id === orderId
          ? {
              ...o,
              orderStatus: 'CANCELLED',
              paymentStatus: cancelled.paymentStatus,
              cancelledAt: cancelled.cancelledAt,
              cancellationReason: cancelled.cancellationReason
            }
          : o
      );
      return createJsonResponse(200, {
        success: true,
        message: 'Order cancelled and inventory restored',
        data: { order: cancelled }
      });
    }

    if (url.startsWith('/api/orders/') && method === 'GET') {
      const orderId = decodeURIComponent(url.split('/').pop());
      if (state.detailImpl) return state.detailImpl(url, opts, api);
      const order = state.details[orderId];
      if (order) {
        return createJsonResponse(200, {
          success: true,
          message: 'Order details retrieved',
          data: { order }
        });
      }
      return createJsonResponse(404, {
        success: false,
        message: 'Order not found',
        requestId: 'req-order-404'
      });
    }

    return createJsonResponse(404, { success: false, message: 'Not found.' });
  });

  return { ...api, fetch };
}

function mountOrdersPageSkeletonDom(fakeDoc) {
  const ids = [
    ['header', 'site-header'],
    ['p', 'orders-page-subtitle'],
    ['div', 'orders-state-mount'],
    ['div', 'orders-workspace'],
    ['select', 'orders-filter-status'],
    ['select', 'orders-filter-payment'],
    ['button', 'orders-filter-reset'],
    ['div', 'orders-list-container'],
    ['div', 'orders-pagination-container'],
    ['footer', 'site-footer']
  ];
  for (const [tag, id] of ids) {
    const el = fakeDoc.createElement(tag);
    el.setAttribute('id', id);
    fakeDoc.body.appendChild(el);
  }
}

function mountOrderDetailsPageSkeletonDom(fakeDoc) {
  const ids = [
    ['header', 'site-header'],
    ['p', 'order-details-page-subtitle'],
    ['div', 'order-details-state-mount'],
    ['div', 'order-details-workspace'],
    ['div', 'order-details-header-container'],
    ['div', 'order-details-items-container'],
    ['div', 'order-details-totals-container'],
    ['div', 'order-details-address-container'],
    ['div', 'order-details-timeline-container'],
    ['footer', 'site-footer']
  ];
  for (const [tag, id] of ids) {
    const el = fakeDoc.createElement(tag);
    el.setAttribute('id', id);
    fakeDoc.body.appendChild(el);
  }
}

const TEST_ENV = {
  NODE_ENV: 'test',
  PORT: 3000,
  APP_NAME: 'CodeAlpha E-Commerce Platform',
  API_PREFIX: '/api',
  FRONTEND_URL: 'http://localhost:3000',
  CORS_ALLOWED_ORIGINS: ['http://localhost:3000'],
  RATE_LIMIT_WINDOW_MS: 60000,
  RATE_LIMIT_MAX_REQUESTS: 200,
  AUTH_RATE_LIMIT_MAX_REQUESTS: 50,
  LOG_LEVEL: 'silent',
  TRUST_PROXY: false,
  JWT_ACCESS_SECRET: 'test-access-secret-minimum-32-characters-long',
  JWT_REFRESH_SECRET: 'test-refresh-secret-minimum-32-characters-long',
  CSRF_SECRET: 'test-csrf-secret-minimum-32-characters-long',
  JWT_ISSUER: 'codealpha-ecommerce-test',
  JWT_AUDIENCE: 'codealpha-ecommerce-users'
};

// ---------------------------------------------------------------------------
// Static assets & navigation integration
// ---------------------------------------------------------------------------

describe('Order History & Details Frontend — Static Assets & Navigation', () => {
  const app = createApp({ env: TEST_ENV });

  it('serves /pages/orders.html with filter controls, list mounts, and zero inline scripts/styles', async () => {
    const res = await request(app).get('/pages/orders.html');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.text).toContain('data-page="orders"');
    expect(res.text).toContain('id="site-header"');
    expect(res.text).toContain('id="main-content"');
    expect(res.text).toContain('id="orders-workspace"');
    expect(res.text).toContain('id="orders-state-mount"');
    expect(res.text).toContain('id="orders-list-container"');
    expect(res.text).toContain('id="orders-pagination-container"');
    expect(res.text).toContain('id="orders-filter-status"');
    expect(res.text).toContain('id="orders-filter-payment"');
    // Filter option values must match backend `orderListQuerySchema` enums
    for (const value of [
      'PENDING',
      'CONFIRMED',
      'PROCESSING',
      'SHIPPED',
      'DELIVERED',
      'CANCELLED'
    ]) {
      expect(res.text).toContain(`<option value="${value}">`);
    }
    for (const value of ['PENDING', 'PAID', 'FAILED', 'REFUNDED']) {
      expect(res.text).toContain(`<option value="${value}">`);
    }
    expect(res.text).toContain('<script type="module" src="/js/main.js"></script>');
    expect(res.text).not.toMatch(/\sstyle="/i);
    expect(res.text).not.toMatch(/<script(?![^>]*src=)/i);
  });

  it('serves /pages/order-details.html with detail mounts and breadcrumb back to order history', async () => {
    const res = await request(app).get('/pages/order-details.html');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.text).toContain('data-page="order-details"');
    expect(res.text).toContain('id="order-details-workspace"');
    expect(res.text).toContain('id="order-details-state-mount"');
    expect(res.text).toContain('id="order-details-header-container"');
    expect(res.text).toContain('id="order-details-items-container"');
    expect(res.text).toContain('id="order-details-totals-container"');
    expect(res.text).toContain('id="order-details-address-container"');
    expect(res.text).toContain('id="order-details-timeline-container"');
    expect(res.text).toContain('href="/pages/orders.html"');
    expect(res.text).toContain('<script type="module" src="/js/main.js"></script>');
    expect(res.text).not.toMatch(/\sstyle="/i);
    expect(res.text).not.toMatch(/<script(?![^>]*src=)/i);
  });

  it('wires orders.css into styles.css and responsive.css at every breakpoint', async () => {
    const [pageCss, stylesCss, respCss] = await Promise.all([
      request(app).get('/css/pages/orders.css'),
      request(app).get('/css/styles.css'),
      request(app).get('/css/responsive.css')
    ]);

    expect(pageCss.status).toBe(200);
    expect(pageCss.text).toContain('.order-card');
    expect(pageCss.text).toContain('.order-detail-layout');
    expect(pageCss.text).toContain('.order-timeline');

    expect(stylesCss.status).toBe(200);
    expect(stylesCss.text).toContain("@import url('./pages/orders.css')");

    expect(respCss.status).toBe(200);
    expect(respCss.text).toContain('@media (max-width: 1080px)');
    expect(respCss.text).toContain('@media (max-width: 860px)');
    expect(respCss.text).toContain('@media (max-width: 540px)');
    const detailMentions = respCss.text.split('.order-detail-layout').length - 1;
    expect(detailMentions).toBeGreaterThanOrEqual(2);
    expect(respCss.text).toContain('.order-card-meta');
  });

  it('integrates orders into shared navigation, page dispatch, and checkout links', async () => {
    const [headerJs, mainJs, checkoutJs] = await Promise.all([
      request(app).get('/js/components/header-footer.js'),
      request(app).get('/js/main.js'),
      request(app).get('/js/pages/checkout.page.js')
    ]);

    expect(headerJs.status).toBe(200);
    expect(headerJs.text).toContain("id: 'header-orders-link'");
    expect(headerJs.text).toContain("href: '/pages/orders.html'");
    expect(headerJs.text).toContain("activePage === 'orders'");

    expect(mainJs.status).toBe(200);
    expect(mainJs.text).toContain("pageId === 'orders'");
    expect(mainJs.text).toContain("pageId === 'order-details'");

    // Checkout confirmation & recovery already deep-link here — no dead links
    expect(checkoutJs.status).toBe(200);
    expect(checkoutJs.text).toContain("href: '/pages/orders.html'");
  });
});

// ---------------------------------------------------------------------------
// Service contracts
// ---------------------------------------------------------------------------

describe('Order Services — Request Contracts & Security', () => {
  beforeEach(() => {
    setCsrfToken(null);
    clearAuthSession();
    resetStorefrontCounts();
  });

  afterEach(() => {
    setCsrfToken(null);
    clearAuthSession();
    resetStorefrontCounts();
    vi.restoreAllMocks();
  });

  it('forwards pagination and status filters on GET /api/orders with cookie auth', async () => {
    setCsrfToken('csrf-orders');
    const calls = [];
    const mockFetch = vi.fn(async (url, opts = {}) => {
      calls.push({ url, opts });
      return createJsonResponse(200, {
        success: true,
        data: {
          orders: [buildOrderRow()],
          pagination: {
            page: 2,
            limit: 10,
            totalItems: 12,
            totalPages: 2,
            hasNextPage: false,
            hasPrevPage: true
          }
        }
      });
    });

    const { orders, pagination } = await fetchCustomerOrders(
      { page: 2, limit: 10, orderStatus: 'PENDING', paymentStatus: 'PAID' },
      { fetchImpl: mockFetch }
    );

    expect(orders).toHaveLength(1);
    expect(pagination.totalPages).toBe(2);
    expect(calls).toHaveLength(1);
    expect(calls[0].opts.method).toBe('GET');
    expect(calls[0].opts.credentials).toBe('include');
    const url = new URL(calls[0].url, 'http://localhost');
    expect(url.pathname).toBe('/api/orders');
    expect(url.searchParams.get('page')).toBe('2');
    expect(url.searchParams.get('limit')).toBe('10');
    expect(url.searchParams.get('orderStatus')).toBe('PENDING');
    expect(url.searchParams.get('paymentStatus')).toBe('PAID');
    // Never send a user id — ownership is derived from the cookie session
    expect(calls[0].url).not.toContain('userId');
    expect(calls[0].opts.body).toBeUndefined();
  });

  it('cancels orders with CSRF and a sanitized reason only — never userId', async () => {
    setCsrfToken('csrf-cancel-token');
    const calls = [];
    const mockFetch = vi.fn(async (url, opts = {}) => {
      calls.push({ url, opts });
      return createJsonResponse(200, {
        success: true,
        message: 'Order cancelled and inventory restored',
        data: { order: buildOrderDetail({ orderStatus: 'CANCELLED' }) }
      });
    });

    const { order, message } = await cancelCustomerOrder(
      ORDER_ID,
      { reason: 'Customer requested order cancellation' },
      { fetchImpl: mockFetch }
    );

    expect(order.orderStatus).toBe('CANCELLED');
    expect(message).toContain('Order cancelled');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`/api/orders/${ORDER_ID}/cancel`);
    expect(calls[0].opts.method).toBe('POST');
    expect(calls[0].opts.credentials).toBe('include');
    expect(calls[0].opts.headers['X-CSRF-Token']).toBe('csrf-cancel-token');
    const body = JSON.parse(calls[0].opts.body);
    expect(Object.keys(body)).toEqual(['reason']);
    expect(body.reason).toBe('Customer requested order cancellation');
    expect(body).not.toHaveProperty('userId');
    expect(body).not.toHaveProperty('orderStatus');
    expect(body).not.toHaveProperty('paymentStatus');

    // Reason is clamped to the backend limits (3..500 chars)
    await cancelCustomerOrder(
      ORDER_ID,
      { reason: 'x'.repeat(600) },
      { fetchImpl: mockFetch }
    );
    expect(JSON.parse(calls[1].opts.body).reason).toHaveLength(500);

    await cancelCustomerOrder(ORDER_ID, { reason: 'x' }, { fetchImpl: mockFetch });
    expect(JSON.parse(calls[2].opts.body).reason).toBe(
      'Customer requested order cancellation'
    );
  });

  it('maps order and payment statuses to safe display descriptors', () => {
    expect(describeOrderStatus('PENDING')).toEqual({
      label: 'Pending',
      badgeClass: 'badge badge-stock-low'
    });
    expect(describeOrderStatus('CANCELLED').badgeClass).toContain(
      'badge-stock-out'
    );
    expect(describeOrderStatus('DELIVERED').badgeClass).toContain(
      'badge-stock-ok'
    );
    // Unknown values degrade to a neutral badge instead of crashing
    expect(describeOrderStatus('SOMETHING_ELSE').label).toBe(
      'SOMETHING_ELSE'
    );
    expect(describePaymentStatus('PAID').label).toBe('Paid');
    expect(describePaymentStatus('REFUNDED').badgeClass).toContain(
      'badge-featured'
    );
    expect(describeCustomerCancellable({ orderStatus: 'PENDING' }).eligible).toBe(
      true
    );
    expect(describeCustomerCancellable({ orderStatus: 'CONFIRMED' }).eligible).toBe(
      true
    );
    expect(describeCustomerCancellable({ orderStatus: 'SHIPPED' }).eligible).toBe(
      false
    );
    expect(describeCustomerCancellable({ orderStatus: 'CANCELLED' }).eligible).toBe(
      false
    );
  });

});

// ---------------------------------------------------------------------------
// Order history page flows
// ---------------------------------------------------------------------------

describe('Order History Page — Rendering, Filters & States', () => {
  let fakeDoc;
  let originalDocument;
  let originalWindow;
  let originalFetch;

  beforeEach(() => {
    originalDocument = globalThis.document;
    originalWindow = globalThis.window;
    originalFetch = globalThis.fetch;

    fakeDoc = new FakeDocument();
    globalThis.document = fakeDoc;
    globalThis.window = {
      location: {
        href: 'http://localhost:3000/pages/orders.html',
        origin: 'http://localhost:3000',
        pathname: '/pages/orders.html',
        search: '',
        assign: vi.fn()
      },
      localStorage: {
        length: 0,
        key: () => null,
        getItem: () => null,
        setItem: vi.fn(),
        removeItem: vi.fn()
      },
      sessionStorage: {
        length: 0,
        key: () => null,
        getItem: () => null,
        setItem: vi.fn(),
        removeItem: vi.fn()
      }
    };

    setCsrfToken(null);
    clearAuthSession();
    resetStorefrontCounts();
    mountOrdersPageSkeletonDom(fakeDoc);
  });

  afterEach(() => {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
    globalThis.fetch = originalFetch;
    setCsrfToken(null);
    clearAuthSession();
    resetStorefrontCounts();
    vi.restoreAllMocks();
  });

  it('renders order history cards with status, payment, totals, and detail links', async () => {
    const server = createOrdersServer({
      orders: [
        buildOrderRow(),
        buildOrderRow({
          id: ORDER_ID_2,
          orderNumber: 'ORD-20261210-SECOND01',
          orderStatus: 'DELIVERED',
          paymentStatus: 'PAID',
          totalAmount: '99.00',
          itemCount: 1,
          createdAt: '2026-12-10T08:00:00.000Z'
        })
      ]
    });
    globalThis.fetch = server.fetch;

    await initOrdersPage({ fetchImpl: server.fetch });

    const list = fakeDoc.getElementById('orders-list-container');
    expect(list.children.length).toBe(2);

    const firstCard = list.children[0];
    expect(firstCard.textContent).toContain('ORD-20261215-8F3K2Q9Z');
    expect(firstCard.textContent).toContain('2026');
    expect(firstCard.textContent).toContain('Pending');
    expect(firstCard.textContent).toContain('Payment Pending');
    expect(firstCard.textContent).toContain('$265.00');
    expect(firstCard.textContent).toContain('2 items');
    expect(firstCard.textContent).toContain('Cash on Delivery');
    const detailLink = firstCard.findAll(
      (el) => el.getAttribute('data-action') === 'view-order'
    )[0];
    expect(detailLink.getAttribute('href')).toBe(
      `/pages/order-details.html?orderId=${ORDER_ID}`
    );

    const secondCard = list.children[1];
    expect(secondCard.textContent).toContain('Delivered');
    expect(secondCard.textContent).toContain('Paid');
    expect(secondCard.textContent).toContain('$99.00');
    expect(secondCard.textContent).toContain('1 item');

    // Subtitle reflects server pagination metadata
    expect(
      fakeDoc.getElementById('orders-page-subtitle').textContent
    ).toContain('2 orders');

    // Header marks Order History as the active page
    expect(
      fakeDoc.getElementById('header-orders-link').getAttribute('aria-current')
    ).toBe('page');

    // No active filters → reset control disabled
    expect(fakeDoc.getElementById('orders-filter-reset').disabled).toBe(true);
    expect(
      fakeDoc.getElementById('orders-workspace').classList.contains('hidden')
    ).toBe(false);
    expect(
      fakeDoc.getElementById('orders-state-mount').classList.contains('hidden')
    ).toBe(true);
  });

  it('shows the empty order history state for a customer with no orders', async () => {
    const server = createOrdersServer({ orders: [] });
    globalThis.fetch = server.fetch;

    await initOrdersPage({ fetchImpl: server.fetch });

    expect(
      fakeDoc.getElementById('orders-workspace').classList.contains('hidden')
    ).toBe(true);
    const stateMount = fakeDoc.getElementById('orders-state-mount');
    expect(stateMount.classList.contains('hidden')).toBe(false);
    expect(stateMount.textContent).toContain('No Orders Yet');
    expect(stateMount.textContent).toContain('Browse Product Catalog');
    expect(
      server.calls.filter((c) => c.url.startsWith('/api/orders'))
    ).toHaveLength(1);
  });

  it('applies backend-supported status filters and clears them back to the full list', async () => {
    // Only a CONFIRMED order exists — filtering by PENDING yields no matches.
    const server = createOrdersServer({
      orders: [buildOrderRow({ orderStatus: 'CONFIRMED' })]
    });
    globalThis.fetch = server.fetch;

    await initOrdersPage({ fetchImpl: server.fetch });
    expect(fakeDoc.getElementById('orders-list-container').children.length).toBe(
      1
    );

    const statusSelect = fakeDoc.getElementById('orders-filter-status');
    statusSelect.value = 'PENDING';
    await statusSelect.dispatchEvent('change');

    await vi.waitFor(() => {
      const listCalls = server.calls.filter((c) =>
        c.url.startsWith('/api/orders?')
      );
      expect(listCalls.length).toBe(2);
      expect(listCalls[1].url).toContain('orderStatus=PENDING');
    });

    await vi.waitFor(() => {
      expect(
        fakeDoc.getElementById('orders-state-mount').textContent
      ).toContain('No Matching Orders');
    });
    expect(fakeDoc.getElementById('orders-filter-reset').disabled).toBe(false);

    // Clear Filters resets the select and refetches without the filter param
    const resetBtn = fakeDoc.getElementById('orders-filter-reset');
    await resetBtn.dispatchEvent('click');

    await vi.waitFor(() => {
      const listCalls = server.calls.filter((c) =>
        c.url.startsWith('/api/orders?')
      );
      expect(listCalls.length).toBe(3);
      expect(listCalls[2].url).not.toContain('orderStatus');
      expect(
        fakeDoc.getElementById('orders-list-container').children.length
      ).toBe(1);
    });
    expect(fakeDoc.getElementById('orders-filter-status').value).toBe('');
    expect(fakeDoc.getElementById('orders-filter-reset').disabled).toBe(true);
  });

  it('shows an API error state with working retry recovery', async () => {
    let failNext = true;
    const server = createOrdersServer({
      listImpl: async () => {
        if (failNext) {
          return createJsonResponse(500, {
            success: false,
            message: 'Database temporarily unavailable.',
            requestId: 'req-list-500'
          });
        }
        return createJsonResponse(200, {
          success: true,
          message: 'Customer order history retrieved',
          data: {
            orders: [buildOrderRow()],
            pagination: {
              page: 1,
              limit: 10,
              totalItems: 1,
              totalPages: 1,
              hasNextPage: false,
              hasPrevPage: false
            }
          }
        });
      }
    });
    globalThis.fetch = server.fetch;

    await initOrdersPage({ fetchImpl: server.fetch });

    const stateMount = fakeDoc.getElementById('orders-state-mount');
    expect(stateMount.textContent).toContain('Unable to Load Your Orders');
    expect(
      fakeDoc.getElementById('orders-workspace').classList.contains('hidden')
    ).toBe(true);

    failNext = false;
    const retryBtn = stateMount.findAll(
      (el) => el.tagName === 'BUTTON' && el.textContent === 'Try Again'
    )[0];
    expect(retryBtn).toBeTruthy();
    await retryBtn.dispatchEvent('click');

    await vi.waitFor(() => {
      expect(
        fakeDoc.getElementById('orders-list-container').children.length
      ).toBe(1);
    });
    expect(
      fakeDoc.getElementById('orders-workspace').classList.contains('hidden')
    ).toBe(false);
  });

  it('paginates through the backend page/limit contract', async () => {
    const server = createOrdersServer({ orders: buildManyOrders(12) });
    globalThis.fetch = server.fetch;

    await initOrdersPage({ fetchImpl: server.fetch });

    const list = fakeDoc.getElementById('orders-list-container');
    expect(list.children.length).toBe(10);

    const pagination = fakeDoc.getElementById('orders-pagination-container');
    expect(pagination.textContent).toContain('Page 1 of 2');
    const nextBtn = pagination.findAll(
      (el) => el.tagName === 'BUTTON' && el.textContent === 'Next →'
    )[0];
    expect(nextBtn.disabled).toBe(false);

    await nextBtn.dispatchEvent('click');

    await vi.waitFor(() => {
      const listCalls = server.calls.filter((c) =>
        c.url.startsWith('/api/orders?')
      );
      expect(listCalls.length).toBe(2);
      expect(listCalls[1].url).toContain('page=2');
      expect(
        fakeDoc.getElementById('orders-list-container').children.length
      ).toBe(2);
    });
    expect(
      fakeDoc.getElementById('orders-pagination-container').textContent
    ).toContain('Page 2 of 2');
  });

  it('gates guests behind a sign-in prompt without requesting orders', async () => {
    const server = createOrdersServer({ authUser: null });
    globalThis.fetch = server.fetch;

    await initOrdersPage({ fetchImpl: server.fetch });

    const stateMount = fakeDoc.getElementById('orders-state-mount');
    expect(stateMount.textContent).toContain('Sign In to Access Your Orders');
    expect(
      fakeDoc.getElementById('orders-workspace').classList.contains('hidden')
    ).toBe(true);
    expect(
      server.calls.some((c) => c.url.startsWith('/api/orders'))
    ).toBe(false);

    await fakeDoc.getElementById('orders-signin-btn').dispatchEvent('click');
    const dialogs = fakeDoc.body.findAll(
      (el) => el.getAttribute('role') === 'dialog'
    );
    expect(dialogs.length).toBeGreaterThan(0);
    expect(
      globalThis.window.localStorage.setItem
    ).not.toHaveBeenCalled();
    expect(
      globalThis.window.sessionStorage.setItem
    ).not.toHaveBeenCalled();
  });

  it('recovers cleanly when the session expires during history load (401)', async () => {
    const server = createOrdersServer({
      listImpl: async () =>
        createJsonResponse(401, { success: false, message: 'Unauthorized' })
    });
    globalThis.fetch = server.fetch;

    await initOrdersPage({ fetchImpl: server.fetch });

    expect(
      fakeDoc.getElementById('orders-state-mount').textContent
    ).toContain('Sign In to Access Your Orders');
    const dialogs = fakeDoc.body.findAll(
      (el) => el.getAttribute('role') === 'dialog'
    );
    expect(dialogs.length).toBeGreaterThan(0);
  });

  it('renders order cards, timeline entries, and item snapshots with safe textContent (XSS)', () => {
    const xss = '<img src=x onerror=alert(1)> Ceramic Mug';

    const card = createOrderCard(buildOrderRow({ orderNumber: xss }));
    expect(card.findAll((el) => el.tagName === 'IMG')).toHaveLength(0);
    expect(card.findAll((el) => el.tagName === 'SCRIPT')).toHaveLength(0);
    expect(card.textContent).toContain(xss);
    expect(card.textContent).toContain('$265.00');
    expect(card.textContent).toContain('2 items');

    const row = createOrderDetailItemRow({
      orderId: ORDER_ID,
      productId: 'prod-xss',
      productNameSnapshot: xss,
      skuSnapshot: 'XSS-1',
      unitPrice: '110.00',
      quantity: 1,
      lineTotal: '110.00',
      imageUrlSnapshot: null
    });
    const imgs = row.findAll((el) => el.tagName === 'IMG');
    expect(imgs).toHaveLength(1);
    const src = String(imgs[0].getAttribute('src') || '');
    expect(src.startsWith('data:') || src.startsWith('https://')).toBe(true);
    expect(row.textContent).toContain(xss);

    const timelineContainer = fakeDoc.createElement('div');
    renderStatusTimeline(timelineContainer, [
      {
        id: 'h-xss',
        newOrderStatus: 'PENDING',
        previousOrderStatus: null,
        note: xss,
        createdAt: '2026-12-15T09:30:00.000Z'
      }
    ]);
    expect(timelineContainer.textContent).toContain(xss);
    expect(
      timelineContainer.findAll((el) => el.tagName === 'SCRIPT')
    ).toHaveLength(0);
    expect(timelineContainer.textContent).toContain('Order Placed — Pending');
  });
});

// ---------------------------------------------------------------------------
// Order details page flows
// ---------------------------------------------------------------------------

describe('Order Details Page — Rendering & Cancellation', () => {
  let fakeDoc;
  let originalDocument;
  let originalWindow;
  let originalFetch;

  beforeEach(() => {
    originalDocument = globalThis.document;
    originalWindow = globalThis.window;
    originalFetch = globalThis.fetch;

    fakeDoc = new FakeDocument();
    globalThis.document = fakeDoc;
    globalThis.window = {
      location: {
        href: `http://localhost:3000/pages/order-details.html?orderId=${ORDER_ID}`,
        origin: 'http://localhost:3000',
        pathname: '/pages/order-details.html',
        search: `?orderId=${ORDER_ID}`,
        assign: vi.fn()
      },
      localStorage: {
        length: 0,
        key: () => null,
        getItem: () => null,
        setItem: vi.fn(),
        removeItem: vi.fn()
      },
      sessionStorage: {
        length: 0,
        key: () => null,
        getItem: () => null,
        setItem: vi.fn(),
        removeItem: vi.fn()
      }
    };

    setCsrfToken(null);
    clearAuthSession();
    resetStorefrontCounts();
    mountOrderDetailsPageSkeletonDom(fakeDoc);
  });

  afterEach(() => {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
    globalThis.fetch = originalFetch;
    setCsrfToken(null);
    clearAuthSession();
    resetStorefrontCounts();
    vi.restoreAllMocks();
  });

  it('parses and shape-checks the orderId query parameter', () => {
    expect(getRequestedOrderId(`?orderId=${ORDER_ID}`)).toBe(ORDER_ID);
    expect(getRequestedOrderId('')).toBe('');
    expect(getRequestedOrderId('?other=1')).toBe('');
  });

  it('renders full order details with historical prices, snapshot address, and real status timeline', async () => {
    const server = createOrdersServer({
      details: { [ORDER_ID]: buildOrderDetail() }
    });
    globalThis.fetch = server.fetch;

    await initOrderDetailsPage({ fetchImpl: server.fetch });

    // Identification
    const header = fakeDoc.getElementById('order-details-header-container');
    expect(header.textContent).toContain('ORD-20261215-8F3K2Q9Z');
    expect(header.textContent).toContain(`Order ID: ${ORDER_ID}`);
    expect(header.textContent).toContain('2026');
    expect(header.textContent).toContain('Confirmed');
    expect(header.textContent).toContain('Payment Pending');
    expect(header.textContent).toContain('Back to Order History');

    // Items: historical purchase-time prices (110.00, NOT the current 120.00)
    const items = fakeDoc.getElementById('order-details-items-container');
    expect(items.children.length).toBe(2);
    expect(items.textContent).toContain('Atelier Merino Throw');
    expect(items.textContent).toContain('$110.00');
    expect(items.textContent).not.toContain('$120.00');
    expect(items.textContent).toContain('2 × $110.00 each (price at purchase)');
    expect(items.textContent).toContain('$220.00');
    expect(items.textContent).toContain('Hand-Glazed Ceramic Carafe');
    expect(items.textContent).toContain('$45.00');

    // Totals recorded by the server
    const totals = fakeDoc.getElementById('order-details-totals-container');
    expect(totals.textContent).toContain('Items Subtotal');
    expect(totals.textContent).toContain('$265.00');
    expect(totals.textContent).toContain('Delivery Charges');
    expect(totals.textContent).toContain('$0.00');
    expect(totals.textContent).toContain('Total Payable');

    // Delivery address snapshot
    const address = fakeDoc.getElementById('order-details-address-container');
    expect(address.textContent).toContain('Ada Lovelace');
    expect(address.textContent).toContain('+91 9876543210');
    expect(address.textContent).toContain('12 Lal Bazaar Street');
    expect(address.textContent).toContain('Flat 4B');
    expect(address.textContent).toContain('Udaipur, Rajasthan, 313001');
    expect(address.textContent).toContain('India');
    expect(address.textContent).toContain('snapshot recorded');

    // Status timeline from actual statusHistory only
    const timeline = fakeDoc.getElementById(
      'order-details-timeline-container'
    );
    expect(timeline.textContent).toContain('Order Status Timeline');
    expect(timeline.textContent).toContain('Order Placed — Pending');
    expect(timeline.textContent).toContain('Pending → Confirmed');
    expect(timeline.textContent).toContain('Order confirmed by store team.');
    expect(timeline.textContent).toContain('By Customer');
    expect(timeline.textContent).toContain('By Store Team');
    const entries = timeline.findAll(
      (el) => el.classList.contains('order-timeline-item')
    );
    expect(entries.length).toBe(2);

    // Header marks the Orders destination active
    expect(
      fakeDoc.getElementById('header-orders-link').getAttribute('aria-current')
    ).toBe('page');
    expect(
      fakeDoc.getElementById('order-details-workspace').classList.contains(
        'hidden'
      )
    ).toBe(false);
  });

  it('shows a guided panel when orderId is missing and never calls the orders API', async () => {
    globalThis.window.location.search = '';
    const server = createOrdersServer();
    globalThis.fetch = server.fetch;

    await initOrderDetailsPage({ fetchImpl: server.fetch });

    const stateMount = fakeDoc.getElementById('order-details-state-mount');
    expect(stateMount.textContent).toContain('Order ID Missing');
    expect(
      fakeDoc.getElementById('order-details-workspace').classList.contains(
        'hidden'
      )
    ).toBe(true);
    expect(
      server.calls.some((c) => c.url.startsWith('/api/orders'))
    ).toBe(false);
  });

  it('rejects a malformed orderId locally without an API call', async () => {
    globalThis.window.location.search = '?orderId=not-a-uuid';
    const server = createOrdersServer();
    globalThis.fetch = server.fetch;

    await initOrderDetailsPage({ fetchImpl: server.fetch });

    expect(
      fakeDoc.getElementById('order-details-state-mount').textContent
    ).toContain('Invalid Order ID');
    expect(
      server.calls.some((c) => c.url.startsWith('/api/orders'))
    ).toBe(false);
  });

  it('shows the not-found state for an order the backend does not return', async () => {
    globalThis.window.location.search = `?orderId=${ORDER_ID_2}`;
    const server = createOrdersServer({ details: {} });
    globalThis.fetch = server.fetch;

    await initOrderDetailsPage({ fetchImpl: server.fetch });

    const stateMount = fakeDoc.getElementById('order-details-state-mount');
    expect(stateMount.textContent).toContain('Order Not Found');
    const backLink = stateMount.findAll(
      (el) => el.tagName === 'A' && el.textContent === 'Back to Order History'
    )[0];
    expect(backLink.getAttribute('href')).toBe('/pages/orders.html');
    expect(
      server.calls.some((c) => c.url.startsWith('/api/orders'))
    ).toBe(true);
  });

  it('cancels an eligible order through confirmation with backend-confirmed result', async () => {
    const pendingDetail = buildOrderDetail({
      orderStatus: 'PENDING',
      statusHistory: [
        {
          id: 'h-1',
          orderId: ORDER_ID,
          actorUserId: 'u-1',
          actorRole: 'CUSTOMER',
          previousOrderStatus: null,
          newOrderStatus: 'PENDING',
          previousPaymentStatus: null,
          newPaymentStatus: 'PENDING',
          note: null,
          createdAt: '2026-12-15T09:30:00.000Z'
        }
      ]
    });
    const server = createOrdersServer({
      details: { [ORDER_ID]: pendingDetail }
    });
    globalThis.fetch = server.fetch;

    await initOrderDetailsPage({ fetchImpl: server.fetch });

    const cancelBtn = fakeDoc.getElementById('order-cancel-btn');
    expect(cancelBtn).toBeTruthy();
    expect(cancelBtn.disabled).toBe(false);

    // 1. Declining the confirmation dialog cancels nothing
    let cancelPromise = cancelBtn.dispatchEvent('click');
    let cancelDialogBtn = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'cancel'
    )[0];
    expect(cancelDialogBtn).toBeTruthy();
    await cancelDialogBtn.dispatchEvent('click');
    await cancelPromise;
    expect(server.cancelRequests).toHaveLength(0);
    expect(fakeDoc.getElementById('order-cancel-btn').disabled).toBe(false);

    // 2. Confirming sends exactly one POST with the reason body + CSRF
    cancelPromise = fakeDoc.getElementById('order-cancel-btn').dispatchEvent('click');
    const confirmDialogBtn = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'confirm'
    )[0];
    expect(confirmDialogBtn).toBeTruthy();
    await confirmDialogBtn.dispatchEvent('click');
    await cancelPromise;

    expect(server.cancelRequests).toHaveLength(1);
    const cancelReq = server.cancelRequests[0];
    expect(cancelReq.orderId).toBe(ORDER_ID);
    expect(Object.keys(cancelReq.body)).toEqual(['reason']);
    expect(cancelReq.headers['X-CSRF-Token']).toBe('csrf-orders-token');
    expect(cancelReq.headers['X-Idempotency-Key']).toBeUndefined();

    // 3. Backend-confirmed result rendered: CANCELLED + reason + new timeline
    const header = fakeDoc.getElementById('order-details-header-container');
    expect(header.textContent).toContain('Cancelled');
    expect(header.textContent).toContain('Customer requested order cancellation');
    const badges = header.findAll(
      (el) => el.getAttribute('data-role') === 'order-status-badge'
    );
    expect(badges[0].textContent).toBe('Cancelled');
    expect(
      fakeDoc.getElementById('order-cancel-btn')
    ).toBeNull(); // no longer eligible
    const timeline = fakeDoc.getElementById(
      'order-details-timeline-container'
    );
    expect(timeline.textContent).toContain('Pending → Cancelled');
    expect(
      globalThis.window.localStorage.setItem
    ).not.toHaveBeenCalled();
    expect(
      globalThis.window.sessionStorage.setItem
    ).not.toHaveBeenCalled();
  });

  it('prevents duplicate cancellation submissions (single dialog, single POST)', async () => {
    const pendingDetail = buildOrderDetail({ orderStatus: 'PENDING' });
    const server = createOrdersServer({
      details: { [ORDER_ID]: pendingDetail }
    });
    globalThis.fetch = server.fetch;

    await initOrderDetailsPage({ fetchImpl: server.fetch });

    const cancelBtn = fakeDoc.getElementById('order-cancel-btn');
    // Two synchronous clicks before the confirmation dialog resolves
    const first = cancelBtn.dispatchEvent('click');
    const second = cancelBtn.dispatchEvent('click');
    await second; // second click hits the in-flight guard immediately

    // Only one confirmation dialog was ever opened
    const dialogs = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-dialog') === 'confirm'
    );
    expect(dialogs.length).toBe(1);

    const confirmBtn = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'confirm'
    )[0];
    await confirmBtn.dispatchEvent('click');
    await first;

    // Exactly one POST reached the backend
    expect(server.cancelRequests).toHaveLength(1);
    // After the backend-confirmed result the action is no longer offered
    expect(fakeDoc.getElementById('order-cancel-btn')).toBeNull();
    expect(
      fakeDoc.getElementById('order-details-header-container').textContent
    ).toContain('Cancelled');
  });

  it('offers no cancellation action for ineligible orders (backend is authority)', async () => {
    const server = createOrdersServer({
      details: {
        [ORDER_ID]: buildOrderDetail({ orderStatus: 'SHIPPED' })
      }
    });
    globalThis.fetch = server.fetch;

    await initOrderDetailsPage({ fetchImpl: server.fetch });

    expect(fakeDoc.getElementById('order-cancel-btn')).toBeNull();
    expect(fakeDoc.getElementById('order-details-header-container').textContent).toContain(
      'Shipped'
    );
    expect(server.cancelRequests).toHaveLength(0);
  });

  it('surfaces backend cancellation rejection and refreshes the real order state', async () => {
    // The order was already cancelled elsewhere: backend rejects with 409,
    // then the silent refresh returns the actual CANCELLED state.
    const server = createOrdersServer({
      details: {
        [ORDER_ID]: buildOrderDetail({ orderStatus: 'PENDING' })
      },
      cancelImpl: async () =>
        createJsonResponse(409, {
          success: false,
          message: 'Order has already been cancelled',
          requestId: 'req-cancel-409',
          details: { code: 'ORDER_ALREADY_CANCELLED' }
        })
    });
    // The detail endpoint keeps returning the PENDING order until the cancel
    // attempt happens; afterwards it reflects the true CANCELLED state that
    // another actor (e.g. the store team) already produced.
    const originalDetail = server.state.details[ORDER_ID];
    server.state.detailImpl = async (url, opts, api) => {
      if (api.cancelRequests.length === 0) {
        return createJsonResponse(200, {
          success: true,
          message: 'Order details retrieved',
          data: { order: originalDetail }
        });
      }
      return createJsonResponse(200, {
        success: true,
        message: 'Order details retrieved',
        data: {
          order: {
            ...originalDetail,
            orderStatus: 'CANCELLED',
            cancelledAt: '2026-12-15T10:30:00.000Z',
            cancellationReason: 'Cancelled by store team',
            statusHistory: [
              ...(originalDetail.statusHistory || []),
              {
                id: 'h-reject',
                orderId: ORDER_ID,
                actorUserId: 'admin-1',
                actorRole: 'ADMIN',
                previousOrderStatus: 'PENDING',
                newOrderStatus: 'CANCELLED',
                previousPaymentStatus: 'PENDING',
                newPaymentStatus: 'FAILED',
                note: 'Cancelled by store team',
                createdAt: '2026-12-15T10:30:00.000Z'
              }
            ]
          }
        }
      });
    };
    globalThis.fetch = server.fetch;

    await initOrderDetailsPage({ fetchImpl: server.fetch });
    expect(fakeDoc.getElementById('order-cancel-btn')).toBeTruthy();

    const cancelPromise = fakeDoc.getElementById('order-cancel-btn').dispatchEvent('click');
    const confirmBtn = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'confirm'
    )[0];
    await confirmBtn.dispatchEvent('click');
    await cancelPromise;

    // Exactly one attempt; rejection surfaced; actual state refreshed
    expect(server.cancelRequests).toHaveLength(1);
    await vi.waitFor(() => {
      const header = fakeDoc.getElementById('order-details-header-container');
      expect(header.textContent).toContain('Cancelled by store team');
      expect(fakeDoc.getElementById('order-cancel-btn')).toBeNull();
    });
    // The backend rejection message was surfaced to the customer (toast)
    expect(fakeDoc.body.textContent).toContain(
      'Order has already been cancelled'
    );
    // The page shows the backend's real state — never an assumed one
    const badges = fakeDoc
      .getElementById('order-details-header-container')
      .findAll((el) => el.getAttribute('data-role') === 'order-status-badge');
    expect(badges[0].textContent).toBe('Cancelled');
  });

  it('recovers when the session expires during order details load (401)', async () => {
    const server = createOrdersServer({
      detailImpl: async () =>
        createJsonResponse(401, { success: false, message: 'Unauthorized' })
    });
    globalThis.fetch = server.fetch;

    await initOrderDetailsPage({ fetchImpl: server.fetch });

    expect(
      fakeDoc.getElementById('order-details-state-mount').textContent
    ).toContain('Sign In to Access Your Orders');
    const dialogs = fakeDoc.body.findAll(
      (el) => el.getAttribute('role') === 'dialog'
    );
    expect(dialogs.length).toBeGreaterThan(0);
  });
});
