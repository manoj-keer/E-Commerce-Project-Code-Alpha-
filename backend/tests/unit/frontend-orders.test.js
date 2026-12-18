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
  getOrderStatusBadgeMeta,
  getPaymentStatusBadgeMeta,
  initOrdersPage,
  renderOrdersList
} from '../../../frontend/js/pages/orders.page.js';
import {
  getOrderDetailParams,
  initOrderDetailPage,
  renderOrderDetailView
} from '../../../frontend/js/pages/order.page.js';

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
      await h({
        type,
        preventDefault() {},
        ...eventInit
      });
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
    if (url === '/api/auth/session' && method === 'GET') {
      if (state.authUser) {
        return createJsonResponse(200, {
          success: true,
          data: {
            authenticated: true,
            user: state.authUser,
            csrfToken: 'csrf-orders-token'
          }
        });
      }
      return createJsonResponse(200, {
        success: true,
        data: {
          authenticated: false,
          user: null,
          csrfToken: 'csrf-orders-token'
        }
      });
    }
    if (url === '/api/wishlist' && method === 'GET') {
      return createJsonResponse(200, {
        success: true,
        data: { wishlist: { items: [], itemCount: 0 } }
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
      const submittedReason =
        cancelRequests[cancelRequests.length - 1].body?.reason ||
        'Customer requested order cancellation';
      const cancelled = {
        ...existing,
        orderStatus: 'CANCELLED',
        paymentStatus:
          existing.paymentStatus === 'PAID' ? 'REFUNDED' : 'FAILED',
        cancelledAt: '2026-12-15T11:00:00.000Z',
        cancellationReason: submittedReason,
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
            note: submittedReason,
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
    ['main', 'main-content'],
    ['p', 'orders-page-subtitle'],
    ['form', 'orders-filter-form'],
    ['select', 'orders-filter-status'],
    ['select', 'orders-filter-payment'],
    ['button', 'orders-filter-reset-btn'],
    ['div', 'orders-state-mount'],
    ['div', 'orders-list-mount'],
    ['div', 'orders-pagination-mount'],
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
    ['main', 'main-content'],
    ['span', 'order-breadcrumb-number'],
    ['h1', 'order-page-heading'],
    ['p', 'order-page-subtitle'],
    ['div', 'order-confirmation-mount'],
    ['div', 'order-state-mount'],
    ['div', 'order-detail-mount'],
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
    expect(res.text).toContain('id="orders-state-mount"');
    expect(res.text).toContain('id="orders-list-mount"');
    expect(res.text).toContain('id="orders-pagination-mount"');
    expect(res.text).toContain('id="orders-filter-form"');
    expect(res.text).toContain('id="orders-filter-status"');
    expect(res.text).toContain('id="orders-filter-payment"');
    expect(res.text).toContain('id="orders-filter-reset-btn"');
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

  it('serves /pages/order.html with detail mounts and breadcrumb back to order history', async () => {
    const res = await request(app).get('/pages/order.html');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.text).toContain('data-page="order"');
    expect(res.text).toContain('id="order-detail-mount"');
    expect(res.text).toContain('id="order-state-mount"');
    expect(res.text).toContain('id="order-confirmation-mount"');
    expect(res.text).toContain('id="order-breadcrumb-number"');
    expect(res.text).toContain('id="order-page-heading"');
    expect(res.text).toContain('href="/pages/orders.html"');
    expect(res.text).toContain('<script type="module" src="/js/main.js"></script>');
    expect(res.text).not.toMatch(/\sstyle="/i);
    expect(res.text).not.toMatch(/<script(?![^>]*src=)/i);
  });

  it('wires checkout-orders.css into styles.css and responsive.css at every breakpoint', async () => {
    const [pageCss, stylesCss, respCss] = await Promise.all([
      request(app).get('/css/pages/checkout-orders.css'),
      request(app).get('/css/styles.css'),
      request(app).get('/css/responsive.css')
    ]);

    expect(pageCss.status).toBe(200);
    expect(pageCss.text).toContain('.order-summary-card');
    expect(pageCss.text).toContain('.order-timeline');
    expect(pageCss.text).toContain('.order-detail-grid');

    expect(stylesCss.status).toBe(200);
    expect(stylesCss.text).toContain("@import url('./pages/checkout-orders.css')");

    expect(respCss.status).toBe(200);
    expect(respCss.text).toContain('@media (max-width: 1080px)');
    expect(respCss.text).toContain('@media (max-width: 860px)');
    expect(respCss.text).toContain('@media (max-width: 540px)');
    const gridMentions = respCss.text.split('.order-detail-grid').length - 1;
    expect(gridMentions).toBeGreaterThanOrEqual(2);
    expect(respCss.text).toContain('.order-line-item');
  });

  it('integrates orders into shared navigation, page dispatch, and detail links', async () => {
    const [headerJs, mainJs, orderPageJs] = await Promise.all([
      request(app).get('/js/components/header-footer.js'),
      request(app).get('/js/main.js'),
      request(app).get('/js/pages/order.page.js')
    ]);

    expect(headerJs.status).toBe(200);
    expect(headerJs.text).toContain("id: 'header-orders-link'");
    expect(headerJs.text).toContain("href: '/pages/orders.html'");
    expect(headerJs.text).toContain("activePage === 'orders'");

    expect(mainJs.status).toBe(200);
    expect(mainJs.text).toContain("pageId === 'orders'");
    expect(mainJs.text).toContain("pageId === 'order'");

    // Detail page deep-links back to history — no dead ends
    expect(orderPageJs.status).toBe(200);
    expect(orderPageJs.text).toContain("'/pages/orders.html'");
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
    expect(getOrderStatusBadgeMeta('PENDING')).toEqual({
      label: 'Pending',
      badgeClass: 'badge badge-order-pending'
    });
    expect(getOrderStatusBadgeMeta('CANCELLED').badgeClass).toContain(
      'badge-order-cancelled'
    );
    expect(getOrderStatusBadgeMeta('DELIVERED').badgeClass).toContain(
      'badge-order-delivered'
    );
    // Unknown values degrade to the neutral pending badge instead of crashing
    expect(getOrderStatusBadgeMeta('SOMETHING_ELSE').label).toBe('Pending');
    expect(getPaymentStatusBadgeMeta('PAID').label).toBe('Payment: Paid');
    expect(getPaymentStatusBadgeMeta('FAILED').label).toBe('Payment: Failed');
    expect(getPaymentStatusBadgeMeta('REFUNDED').badgeClass).toContain(
      'badge-neutral'
    );
    expect(getPaymentStatusBadgeMeta(undefined).label).toBe('Payment: Pending');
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
      history: { replaceState: vi.fn() },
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

    const list = fakeDoc.getElementById('orders-list-mount');
    expect(list.children.length).toBe(2);

    const firstCard = list.children[0];
    expect(firstCard.textContent).toContain('ORD-20261215-8F3K2Q9Z');
    expect(firstCard.textContent).toContain('2026');
    expect(firstCard.textContent).toContain('Pending');
    expect(firstCard.textContent).toContain('Payment: Pending');
    expect(firstCard.textContent).toContain('$265.00');
    expect(firstCard.textContent).toContain('2 line items');
    expect(firstCard.textContent).toContain('Total (COD)');
    const detailLinks = firstCard.findAll(
      (el) =>
        el.tagName === 'A' &&
        el.getAttribute('href') === `/pages/order.html?orderId=${ORDER_ID}`
    );
    expect(detailLinks.length).toBeGreaterThan(0);

    const secondCard = list.children[1];
    expect(secondCard.textContent).toContain('Delivered');
    expect(secondCard.textContent).toContain('Payment: Paid');
    expect(secondCard.textContent).toContain('$99.00');
    expect(secondCard.textContent).toContain('1 line item');

    // Subtitle reflects server pagination metadata
    expect(
      fakeDoc.getElementById('orders-page-subtitle').textContent
    ).toContain('2 orders');

    // Header marks Order History as the active page
    expect(
      fakeDoc.getElementById('header-orders-link').getAttribute('aria-current')
    ).toBe('page');

    // Loaded state: list visible, empty/error state cleared
    expect(
      fakeDoc.getElementById('orders-state-mount').classList.contains('hidden')
    ).toBe(true);
    expect(
      fakeDoc.getElementById('orders-filter-form').classList.contains('hidden')
    ).toBe(false);
  });

  it('shows the empty order history state for a customer with no orders', async () => {
    const server = createOrdersServer({ orders: [] });
    globalThis.fetch = server.fetch;

    await initOrdersPage({ fetchImpl: server.fetch });

    const stateMount = fakeDoc.getElementById('orders-state-mount');
    expect(stateMount.classList.contains('hidden')).toBe(false);
    expect(stateMount.textContent).toContain('No Orders Placed Yet');
    expect(stateMount.textContent).toContain('Browse Catalog');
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
    expect(
      fakeDoc.getElementById('orders-list-mount').children.length
    ).toBe(1);

    const statusSelect = fakeDoc.getElementById('orders-filter-status');
    statusSelect.value = 'PENDING';
    // Filters are applied through the filter form submit (backend contract)
    await fakeDoc
      .getElementById('orders-filter-form')
      .dispatchEvent('submit');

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
      ).toContain('No Orders Match These Filters');
    });

    // Reset Filters clears the select and refetches without the filter param
    const resetBtn = fakeDoc.getElementById('orders-filter-reset-btn');
    await resetBtn.dispatchEvent('click');

    await vi.waitFor(() => {
      const listCalls = server.calls.filter((c) =>
        c.url.startsWith('/api/orders?')
      );
      expect(listCalls.length).toBe(3);
      expect(listCalls[2].url).not.toContain('orderStatus');
      expect(
        fakeDoc.getElementById('orders-list-mount').children.length
      ).toBe(1);
    });
    expect(fakeDoc.getElementById('orders-filter-status').value).toBe('');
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
    expect(stateMount.classList.contains('hidden')).toBe(false);
    expect(stateMount.textContent).toContain('Failed to Load Orders');
    expect(stateMount.textContent).toContain('Database temporarily unavailable.');
    expect(
      fakeDoc.getElementById('orders-list-mount').children.length
    ).toBe(0);

    failNext = false;
    const retryBtn = stateMount.findAll(
      (el) => el.tagName === 'BUTTON' && el.textContent === 'Try Again'
    )[0];
    expect(retryBtn).toBeTruthy();
    await retryBtn.dispatchEvent('click');

    await vi.waitFor(() => {
      expect(
        fakeDoc.getElementById('orders-list-mount').children.length
      ).toBe(1);
    });
    expect(
      fakeDoc.getElementById('orders-state-mount').classList.contains('hidden')
    ).toBe(true);
  });

  it('paginates through the backend page/limit contract', async () => {
    const server = createOrdersServer({ orders: buildManyOrders(12) });
    globalThis.fetch = server.fetch;

    await initOrdersPage({ fetchImpl: server.fetch });

    const list = fakeDoc.getElementById('orders-list-mount');
    expect(list.children.length).toBe(10);

    const pagination = fakeDoc.getElementById('orders-pagination-mount');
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
        fakeDoc.getElementById('orders-list-mount').children.length
      ).toBe(2);
    });
    expect(
      fakeDoc.getElementById('orders-pagination-mount').textContent
    ).toContain('Page 2 of 2');
  });

  it('gates guests behind a sign-in prompt without requesting orders', async () => {
    const server = createOrdersServer({ authUser: null });
    globalThis.fetch = server.fetch;

    await initOrdersPage({ fetchImpl: server.fetch });

    const stateMount = fakeDoc.getElementById('orders-state-mount');
    expect(stateMount.textContent).toContain('Sign In to View Order History');
    expect(
      fakeDoc.getElementById('orders-filter-form').classList.contains('hidden')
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
    ).toContain('Sign In to View Order History');
    const dialogs = fakeDoc.body.findAll(
      (el) => el.getAttribute('role') === 'dialog'
    );
    expect(dialogs.length).toBeGreaterThan(0);
  });

  it('renders order cards and detail view with safe textContent only (XSS)', () => {
    const xss = '<img src=x onerror=alert(1)> Ceramic Mug';

    // History card rendering through the page's own renderer
    const listContainer = fakeDoc.createElement('div');
    fakeDoc.body.appendChild(listContainer);
    renderOrdersList(listContainer, [buildOrderRow({ orderNumber: xss })], {});
    expect(listContainer.findAll((el) => el.tagName === 'SCRIPT')).toHaveLength(0);
    expect(listContainer.textContent).toContain(xss);
    expect(listContainer.textContent).toContain('$265.00');
    expect(listContainer.textContent).toContain('2 line items');

    // Detail rendering through the page's own renderer
    const detailContainer = fakeDoc.createElement('div');
    fakeDoc.body.appendChild(detailContainer);
    const xssDetail = buildOrderDetail({
      orderNumber: xss,
      shippingAddressSnapshot: {
        ...ADDRESS_SNAPSHOT,
        recipientName: xss
      },
      items: [
        {
          ...buildOrderDetail().items[0],
          productNameSnapshot: xss
        }
      ],
      statusHistory: [
        {
          ...buildOrderDetail().statusHistory[0],
          note: xss
        }
      ]
    });
    renderOrderDetailView(detailContainer, xssDetail, {});
    expect(detailContainer.findAll((el) => el.tagName === 'SCRIPT')).toHaveLength(0);
    expect(detailContainer.textContent).toContain(xss);
    // Legitimate product thumbnails only — every src is a safe data:/https: URL
    const imgs = detailContainer.findAll((el) => el.tagName === 'IMG');
    expect(imgs.length).toBeGreaterThan(0);
    for (const img of imgs) {
      const src = String(img.getAttribute('src') || '');
      expect(src.startsWith('data:') || src.startsWith('https://')).toBe(true);
    }
    expect(detailContainer.textContent).toContain('Order Created (PENDING)');
    expect(detailContainer.textContent).toContain('Fulfillment Timeline');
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
        href: `http://localhost:3000/pages/order.html?orderId=${ORDER_ID}`,
        origin: 'http://localhost:3000',
        pathname: '/pages/order.html',
        search: `?orderId=${ORDER_ID}`,
        assign: vi.fn()
      },
      history: { replaceState: vi.fn() },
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
    expect(getOrderDetailParams(`?orderId=${ORDER_ID}`).orderId).toBe(ORDER_ID);
    expect(getOrderDetailParams(`?orderId=${ORDER_ID}`).confirmed).toBe(false);
    expect(getOrderDetailParams(`?orderId=${ORDER_ID}&confirmed=true`).confirmed).toBe(
      true
    );
    expect(getOrderDetailParams('').orderId).toBe('');
    expect(getOrderDetailParams('?other=1').orderId).toBe('');
  });

  it('renders full order details with historical prices, snapshot address, and real status timeline', async () => {
    const server = createOrdersServer({
      details: { [ORDER_ID]: buildOrderDetail() }
    });
    globalThis.fetch = server.fetch;

    await initOrderDetailPage({ fetchImpl: server.fetch });

    // Identification (heading, breadcrumb, subtitle)
    expect(
      fakeDoc.getElementById('order-page-heading').textContent
    ).toContain('Order ORD-20261215-8F3K2Q9Z');
    expect(
      fakeDoc.getElementById('order-breadcrumb-number').textContent
    ).toContain('ORD-20261215-8F3K2Q9Z');
    expect(
      fakeDoc.getElementById('order-page-subtitle').textContent
    ).toContain('2026');
    expect(
      fakeDoc.getElementById('order-page-subtitle').textContent
    ).toContain('COD');

    const detail = fakeDoc.getElementById('order-detail-mount');
    expect(detail.classList.contains('hidden')).toBe(false);
    expect(detail.textContent).toContain('Order Items (2)');
    expect(detail.textContent).toContain('Confirmed');
    expect(detail.textContent).toContain('Payment: Pending');

    // Items: historical purchase-time prices (110.00, NOT the current 120.00)
    expect(detail.textContent).toContain('Atelier Merino Throw');
    expect(detail.textContent).toContain('$110.00');
    expect(detail.textContent).not.toContain('$120.00');
    expect(detail.textContent).toContain('2 × $110.00');
    expect(detail.textContent).toContain('$220.00');
    expect(detail.textContent).toContain('Hand-Glazed Ceramic Carafe');
    expect(detail.textContent).toContain('$45.00');

    // Totals recorded by the server
    expect(detail.textContent).toContain('Payment & Totals');
    expect(detail.textContent).toContain('Subtotal');
    expect(detail.textContent).toContain('$265.00');
    expect(detail.textContent).toContain('Shipping');
    expect(detail.textContent).toContain('Free');
    expect(detail.textContent).toContain('Order Total');
    expect(fakeDoc.getElementById('order-detail-total').textContent).toBe(
      '$265.00'
    );

    // Delivery address snapshot
    expect(detail.textContent).toContain('Shipping Address Snapshot');
    expect(detail.textContent).toContain('Ada Lovelace');
    expect(detail.textContent).toContain('+91 9876543210');
    expect(detail.textContent).toContain('12 Lal Bazaar Street');
    expect(detail.textContent).toContain('Flat 4B');
    expect(detail.textContent).toContain('Udaipur, Rajasthan 313001');
    expect(detail.textContent).toContain('India');

    // Status timeline from actual statusHistory only
    expect(detail.textContent).toContain('Fulfillment Timeline');
    expect(detail.textContent).toContain('Order Created (PENDING)');
    expect(detail.textContent).toContain('PENDING → CONFIRMED');
    expect(detail.textContent).toContain('Order confirmed by store team.');
    expect(detail.textContent).toContain('Updated by CUSTOMER');
    const entries = detail.findAll(
      (el) => el.classList.contains('order-timeline-item')
    );
    expect(entries.length).toBe(2);

    // Header marks the Orders destination active
    expect(
      fakeDoc.getElementById('header-orders-link').getAttribute('aria-current')
    ).toBe('page');
    expect(
      fakeDoc.getElementById('order-state-mount').classList.contains('hidden')
    ).toBe(true);
  });

  it('shows a guided panel when orderId is missing and never calls the orders API', async () => {
    globalThis.window.location.search = '';
    const server = createOrdersServer();
    globalThis.fetch = server.fetch;

    await initOrderDetailPage({ fetchImpl: server.fetch });

    const stateMount = fakeDoc.getElementById('order-state-mount');
    expect(stateMount.textContent).toContain('Order Not Specified');
    expect(
      fakeDoc.getElementById('order-detail-mount').classList.contains('hidden')
    ).toBe(true);
    expect(
      server.calls.some((c) => c.url.startsWith('/api/orders'))
    ).toBe(false);
  });

  it('surfaces a malformed orderId through the backend not-found state (server is authority)', async () => {
    globalThis.window.location.search = '?orderId=not-a-uuid';
    const server = createOrdersServer();
    globalThis.fetch = server.fetch;

    await initOrderDetailPage({ fetchImpl: server.fetch });

    expect(
      fakeDoc.getElementById('order-state-mount').textContent
    ).toContain('Order Not Found');
    expect(
      server.calls.some((c) => c.url.startsWith('/api/orders'))
    ).toBe(true);
  });

  it('shows the not-found state for an order the backend does not return', async () => {
    globalThis.window.location.search = `?orderId=${ORDER_ID_2}`;
    const server = createOrdersServer({ details: {} });
    globalThis.fetch = server.fetch;

    await initOrderDetailPage({ fetchImpl: server.fetch });

    const stateMount = fakeDoc.getElementById('order-state-mount');
    expect(stateMount.textContent).toContain('Order Not Found');
    const backLink = stateMount.findAll(
      (el) =>
        el.tagName === 'A' &&
        (el.textContent === 'View My Orders' ||
          el.textContent === 'Return to My Orders')
    )[0];
    expect(backLink).toBeTruthy();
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

    await initOrderDetailPage({ fetchImpl: server.fetch });

    const cancelForm = fakeDoc.getElementById('order-cancel-form');
    expect(cancelForm).toBeTruthy();
    const reasonInput = fakeDoc.getElementById('order-cancel-reason-input');
    reasonInput.value = 'Ordered wrong item';

    // 1. Declining the confirmation dialog cancels nothing
    let submitPromise = cancelForm.dispatchEvent('submit');
    let cancelDialogBtn = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'cancel'
    )[0];
    expect(cancelDialogBtn).toBeTruthy();
    await cancelDialogBtn.dispatchEvent('click');
    await submitPromise;
    expect(server.cancelRequests).toHaveLength(0);
    expect(fakeDoc.getElementById('order-cancel-form')).toBeTruthy();

    // 2. Confirming sends exactly one POST with the reason body + CSRF
    submitPromise = fakeDoc.getElementById('order-cancel-form').dispatchEvent('submit');
    const confirmDialogBtn = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'confirm'
    )[0];
    expect(confirmDialogBtn).toBeTruthy();
    await confirmDialogBtn.dispatchEvent('click');
    await submitPromise;

    expect(server.cancelRequests).toHaveLength(1);
    const cancelReq = server.cancelRequests[0];
    expect(cancelReq.orderId).toBe(ORDER_ID);
    expect(Object.keys(cancelReq.body)).toEqual(['reason']);
    expect(cancelReq.body.reason).toBe('Ordered wrong item');
    expect(cancelReq.headers['X-CSRF-Token']).toBe('csrf-orders-token');
    expect(cancelReq.headers['X-Idempotency-Key']).toBeUndefined();

    // 3. Backend-confirmed result rendered: CANCELLED + reason + new timeline
    await vi.waitFor(() => {
      const detail = fakeDoc.getElementById('order-detail-mount');
      expect(detail.textContent).toContain('Cancellation Record');
      expect(detail.textContent).toContain('Order Cancelled');
      expect(detail.textContent).toContain('Ordered wrong item');
      expect(detail.textContent).toContain('Cancelled');
      expect(detail.textContent).toContain('PENDING → CANCELLED');
      // No longer eligible — the cancel form is gone
      expect(fakeDoc.getElementById('order-cancel-form')).toBeNull();
    });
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

    await initOrderDetailPage({ fetchImpl: server.fetch });

    const cancelForm = fakeDoc.getElementById('order-cancel-form');
    // Two synchronous submits before either confirmation dialog resolves.
    // The second submit replaces the first dialog (single active backdrop);
    // both submits wait on their dialog promise, so confirm BEFORE awaiting.
    const first = cancelForm.dispatchEvent('submit');
    const second = cancelForm.dispatchEvent('submit');

    const dialogs = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-dialog') === 'confirm'
    );
    expect(dialogs.length).toBe(1);

    const confirmBtn = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'confirm'
    )[0];
    expect(confirmBtn).toBeTruthy();
    await confirmBtn.dispatchEvent('click');
    await second;
    // NOTE: the orphaned first dialog promise never settles — do not await it.

    // Exactly one POST reached the backend
    await vi.waitFor(() => {
      expect(server.cancelRequests).toHaveLength(1);
    });
    // After the backend-confirmed result the cancel form is no longer offered
    await vi.waitFor(() => {
      expect(fakeDoc.getElementById('order-cancel-form')).toBeNull();
      expect(
        fakeDoc.getElementById('order-detail-mount').textContent
      ).toContain('Cancelled');
    });
  });

  it('offers no cancellation action for ineligible orders (backend is authority)', async () => {
    const server = createOrdersServer({
      details: {
        [ORDER_ID]: buildOrderDetail({ orderStatus: 'SHIPPED' })
      }
    });
    globalThis.fetch = server.fetch;

    await initOrderDetailPage({ fetchImpl: server.fetch });

    expect(fakeDoc.getElementById('order-cancel-form')).toBeNull();
    const detail = fakeDoc.getElementById('order-detail-mount');
    expect(detail.textContent).toContain('Shipped');
    expect(detail.textContent).toContain(
      'This order is currently SHIPPED and can no longer be cancelled online.'
    );
    expect(
      fakeDoc.getElementById('order-detail-status-badge').textContent
    ).toBe('Shipped');
    expect(server.cancelRequests).toHaveLength(0);
  });

  it('surfaces backend cancellation rejection without assuming a result', async () => {
    // The backend rejects with 409 — the page surfaces the message and keeps
    // rendering the order state it actually holds (never an assumed one).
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
    globalThis.fetch = server.fetch;

    await initOrderDetailPage({ fetchImpl: server.fetch });
    expect(fakeDoc.getElementById('order-cancel-form')).toBeTruthy();

    fakeDoc.getElementById('order-cancel-reason-input').value =
      'Trying to cancel';
    const submitPromise = fakeDoc
      .getElementById('order-cancel-form')
      .dispatchEvent('submit');
    const confirmBtn = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'confirm'
    )[0];
    await confirmBtn.dispatchEvent('click');
    await submitPromise;

    // Exactly one attempt; the backend rejection message reached the customer
    expect(server.cancelRequests).toHaveLength(1);
    expect(fakeDoc.body.textContent).toContain(
      'Order has already been cancelled'
    );
    // The page never claims a cancellation the backend did not confirm
    expect(fakeDoc.getElementById('order-cancel-form')).toBeTruthy();
    expect(
      fakeDoc.getElementById('order-detail-status-badge').textContent
    ).toBe('Pending');
  });

  it('recovers when the session expires during order details load (401)', async () => {
    const server = createOrdersServer({
      detailImpl: async () =>
        createJsonResponse(401, { success: false, message: 'Unauthorized' })
    });
    globalThis.fetch = server.fetch;

    await initOrderDetailPage({ fetchImpl: server.fetch });

    expect(
      fakeDoc.getElementById('order-state-mount').textContent
    ).toContain('Sign In to View This Order');
    expect(
      fakeDoc.getElementById('order-detail-signin-btn')
    ).toBeTruthy();
    const dialogs = fakeDoc.body.findAll(
      (el) => el.getAttribute('role') === 'dialog'
    );
    expect(dialogs.length).toBeGreaterThan(0);
  });
});
