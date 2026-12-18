import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { ACCESS_TOKEN_COOKIE_NAME } from '../../src/utils/cookies.js';
import { signAccessToken } from '../../src/utils/tokens.js';

import { setCsrfToken } from '../../../frontend/js/api/http-client.js';
import { clearAuthSession } from '../../../frontend/js/services/auth.service.js';
import {
  bootstrapAdminPage,
  formatAdminCount,
  formatAdminMoney,
  formatSafeAuditSummary,
  renderAdminChrome
} from '../../../frontend/admin/js/admin.js';
import {
  initDashboardPage,
  renderDashboardKpis,
  renderOrdersBreakdownChart,
  renderSalesTrendChart
} from '../../../frontend/admin/js/dashboard.js';
import {
  ALLOWED_ORDER_TRANSITIONS,
  initOrdersPage,
  validateOrderDateFilter
} from '../../../frontend/admin/js/orders.page.js';
import {
  buildProductEditDiff,
  initProductsPage,
  validateAdminCategoryInput,
  validateAdminProductInput,
  validateImageFileCandidate
} from '../../../frontend/admin/js/products.page.js';
import {
  initCustomersPage,
  sanitizeCustomerDisplayRecord
} from '../../../frontend/admin/js/customers.page.js';
import {
  initInventoryPage,
  validateInventoryAdjustmentInput
} from '../../../frontend/admin/js/inventory.page.js';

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
    if (
      this.tagName === 'SELECT' &&
      this.children.length === 1 &&
      child.tagName === 'OPTION'
    ) {
      this.value = child.value || child.getAttribute('value') || '';
    }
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

  createElementNS(_ns, tag) {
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

function mountShellDom(fakeDoc, pageExtraIds = []) {
  const gateMount = fakeDoc.createElement('div');
  gateMount.setAttribute('id', 'admin-gate-mount');

  const shellRoot = fakeDoc.createElement('div');
  shellRoot.setAttribute('id', 'admin-shell-root');
  shellRoot.className = 'admin-shell hidden';

  const backdrop = fakeDoc.createElement('div');
  backdrop.setAttribute('id', 'admin-sidebar-backdrop');
  const sidebar = fakeDoc.createElement('aside');
  sidebar.setAttribute('id', 'admin-sidebar');
  const topbar = fakeDoc.createElement('header');
  topbar.setAttribute('id', 'admin-topbar');
  const main = fakeDoc.createElement('main');
  main.setAttribute('id', 'admin-main-content');

  for (const [tag, id] of pageExtraIds) {
    const el = fakeDoc.createElement(tag);
    el.setAttribute('id', id);
    main.appendChild(el);
  }

  shellRoot.append(backdrop, sidebar, topbar, main);
  fakeDoc.body.append(gateMount, shellRoot);
}

const TEST_ENV = {
  NODE_ENV: 'test',
  PORT: 3000,
  APP_NAME: 'CodeAlpha E-Commerce Platform',
  API_PREFIX: '/api',
  FRONTEND_URL: 'http://localhost:3000',
  CORS_ALLOWED_ORIGINS: ['http://localhost:3000'],
  RATE_LIMIT_WINDOW_MS: 60000,
  RATE_LIMIT_MAX_REQUESTS: 500,
  AUTH_RATE_LIMIT_MAX_REQUESTS: 100,
  LOG_LEVEL: 'silent',
  TRUST_PROXY: false,
  JWT_ACCESS_SECRET: 'test-access-secret-minimum-32-characters-long',
  JWT_REFRESH_SECRET: 'test-refresh-secret-minimum-32-characters-long',
  COOKIE_SECRET: 'test-cookie-secret-minimum-32-characters-long',
  CSRF_SECRET: 'test-csrf-secret-minimum-32-characters-long',
  ACCESS_TOKEN_TTL_SECONDS: 900,
  REFRESH_TOKEN_TTL_DAYS: 7
};

describe('Admin Dashboard Frontend — Static Assets & Backend RBAC Gates', () => {
  const customerUser = {
    id: 'cust-1',
    full_name: 'Regular Shopper',
    email: 'shopper@example.com',
    role: 'CUSTOMER',
    is_active: true,
    email_verified_at: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z'
  };

  const mockAuthRepository = {
    findSessionById: async (sessionId) =>
      sessionId === 'sess-cust-1'
        ? {
            id: 'sess-cust-1',
            user_id: 'cust-1',
            revoked_at: null,
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
            token_family_id: 'fam-1'
          }
        : null,
    findUserById: async (userId) => (userId === 'cust-1' ? customerUser : null)
  };

  const app = createApp({
    env: TEST_ENV,
    authRepository: mockAuthRepository
  });

  const adminPages = [
    { path: '/admin/index.html', dataPage: 'dashboard' },
    { path: '/admin/orders.html', dataPage: 'orders' },
    { path: '/admin/products.html', dataPage: 'products' },
    { path: '/admin/customers.html', dataPage: 'customers' },
    { path: '/admin/inventory.html', dataPage: 'inventory' }
  ];

  it.each(adminPages)(
    'serves $path with strict CSP-compliant HTML landmarks and zero inline scripts/styles',
    async ({ path, dataPage }) => {
      const res = await request(app).get(path);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.text).toContain(`data-admin-page="${dataPage}"`);
      expect(res.text).toContain('id="admin-gate-mount"');
      expect(res.text).toContain('id="admin-shell-root" class="admin-shell hidden"');
      expect(res.text).toContain('id="admin-main-content"');
      expect(res.text).toContain('rel="preconnect" href="https://fonts.googleapis.com"');
      expect(res.text).toContain('rel="preconnect" href="https://fonts.gstatic.com" crossorigin');
      expect(res.text).toContain('fonts.googleapis.com/css2?family=JetBrains+Mono');
      expect(res.text).toContain('<script type="module" src="/admin/js/admin.js"></script>');
      expect(res.text).not.toMatch(/\sstyle="/i);
      expect(res.text).not.toMatch(/<style\b/i);
      expect(res.text).not.toMatch(/<script(?![^>]*src=)/i);
    }
  );

  it('serves /admin/css/admin.css with desktop, tablet, and mobile responsive rules', async () => {
    const res = await request(app).get('/admin/css/admin.css');
    expect(res.status).toBe(200);
    expect(res.text).toContain('.admin-shell');
    expect(res.text).toContain('.kpi-grid');
    expect(res.text).toContain('.analytics-grid');
    expect(res.text).toContain('@media (max-width: 1120px)');
    expect(res.text).toContain('@media (max-width: 900px)');
    expect(res.text).toContain('@media (max-width: 600px)');
  });

  it('enforces strict backend RBAC on /api/admin/* endpoints (401 unauthenticated, 403 CUSTOMER)', async () => {
    const adminEndpoints = [
      '/api/admin/dashboard/overview',
      '/api/admin/orders',
      '/api/admin/customers',
      '/api/admin/inventory'
    ];

    for (const endpoint of adminEndpoints) {
      const anonRes = await request(app).get(endpoint);
      expect(anonRes.status).toBe(401);
      expect(anonRes.body.success).toBe(false);
      expect(anonRes.body.message).toBe('Authentication required');
    }

    const customerToken = signAccessToken(
      { userId: 'cust-1', sessionId: 'sess-cust-1' },
      TEST_ENV
    );

    for (const endpoint of adminEndpoints) {
      const forbiddenRes = await request(app)
        .get(endpoint)
        .set('Cookie', [`${ACCESS_TOKEN_COOKIE_NAME}=${customerToken}`]);
      expect(forbiddenRes.status).toBe(403);
      expect(forbiddenRes.body.success).toBe(false);
      expect(forbiddenRes.body.message).toBe(
        'You do not have permission to perform this action'
      );
    }
  });
});

describe('Admin Dashboard Frontend — Auth Gates, Analytics & CRUD Flows', () => {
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
        href: 'http://localhost:3000/admin/index.html',
        origin: 'http://localhost:3000',
        pathname: '/admin/index.html',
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
  });

  afterEach(() => {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
    globalThis.fetch = originalFetch;
    setCsrfToken(null);
    clearAuthSession();
    vi.restoreAllMocks();
  });

  it('blocks unauthenticated users and non-admin customers before calling any /api/admin/* route', async () => {
    mountShellDom(fakeDoc);
    const mountPageSpy = vi.fn();

    // 1. Unauthenticated -> shows Sign-In gate, keeps shell hidden, never calls mountPage
    await bootstrapAdminPage({
      activePage: 'dashboard',
      pageTitle: 'Dashboard Overview',
      hydrateSessionFn: async () => null,
      mountPage: mountPageSpy
    });

    expect(mountPageSpy).not.toHaveBeenCalled();
    expect(fakeDoc.getElementById('admin-shell-root').classList.contains('hidden')).toBe(true);
    expect(fakeDoc.getElementById('admin-auth-required-panel')).toBeTruthy();

    // 2. Customer role -> shows 403 Access Denied gate, keeps shell hidden
    await bootstrapAdminPage({
      activePage: 'orders',
      pageTitle: 'Order Management',
      hydrateSessionFn: async () => ({
        id: 'u-cust',
        email: 'cust@example.com',
        role: 'CUSTOMER',
        isActive: true
      }),
      mountPage: mountPageSpy
    });

    expect(mountPageSpy).not.toHaveBeenCalled();
    expect(fakeDoc.getElementById('admin-shell-root').classList.contains('hidden')).toBe(true);
    expect(fakeDoc.getElementById('admin-access-denied-panel').textContent).toContain('403 · Access Denied');

    // 3. Admin role -> reveals shell, renders nav, mounts page, and runtime 403 re-locks shell
    let capturedHandler = null;
    await bootstrapAdminPage({
      activePage: 'dashboard',
      pageTitle: 'Dashboard Overview',
      hydrateSessionFn: async () => ({
        id: 'u-admin',
        fullName: 'Store Admin',
        email: 'admin@example.com',
        role: 'ADMIN',
        isActive: true
      }),
      mountPage: async ({ handleAdminApiError }) => {
        capturedHandler = handleAdminApiError;
      }
    });

    expect(fakeDoc.getElementById('admin-shell-root').classList.contains('hidden')).toBe(false);
    expect(fakeDoc.getElementById('admin-sidebar').textContent).toContain('Orders');
    expect(fakeDoc.getElementById('admin-topbar').textContent).toContain('ADMIN');

    const handled = capturedHandler({ status: 403, message: 'Role revoked' });
    expect(handled).toBe(true);
    expect(fakeDoc.getElementById('admin-shell-root').classList.contains('hidden')).toBe(true);
    expect(fakeDoc.getElementById('admin-access-denied-panel')).toBeTruthy();
  });

  it('renders Dashboard KPIs honestly (Unavailable when null) and renders period SVG charts', async () => {
    mountShellDom(fakeDoc, [
      ['div', 'dashboard-error-mount'],
      ['div', 'dashboard-period-group'],
      ['button', 'dashboard-refresh-btn'],
      ['div', 'dashboard-kpi-grid'],
      ['section', 'dashboard-analytics-section'],
      ['div', 'dashboard-sales-chart'],
      ['div', 'dashboard-orders-breakdown'],
      ['div', 'dashboard-top-products'],
      ['div', 'dashboard-top-categories'],
      ['div', 'dashboard-audit-logs']
    ]);

    expect(formatAdminMoney(null)).toBe('Unavailable');
    expect(formatAdminCount(undefined)).toBe('Unavailable');

    const kpiBox = fakeDoc.createElement('div');
    renderDashboardKpis(kpiBox, {
      completedRevenue: null,
      pendingCodRevenue: '120.00',
      totalOrders: undefined,
      totalCustomers: 42,
      totalActiveProducts: 18
    });
    expect(kpiBox.textContent).toContain('Unavailable');
    expect(kpiBox.textContent).not.toContain('NaN');

    const requestedUrls = [];
    globalThis.fetch = vi.fn(async (url) => {
      requestedUrls.push(url);
      if (url.startsWith('/api/admin/dashboard/overview')) {
        return createJsonResponse(200, {
          success: true,
          data: {
            completedRevenue: '4850.00',
            pendingCodRevenue: '320.00',
            grossNonCancelledOrderValue: '5170.00',
            totalOrders: 28,
            pendingOrders: 4,
            deliveredOrders: 20,
            totalCustomers: 16,
            activeCustomers: 15,
            suspendedCustomers: 1,
            totalActiveProducts: 12,
            lowStockProductCount: 2,
            outOfStockProductCount: 1,
            lowStockThreshold: 5
          }
        });
      }
      if (url.startsWith('/api/admin/analytics/sales')) {
        return createJsonResponse(200, {
          success: true,
          data: {
            summary: { averageGrossOrderValue: '184.64' },
            dailyTrend: [
              { date: '2026-12-16', grossOrderValue: '420.00', completedRevenue: '300.00' },
              { date: '2026-12-17', grossOrderValue: '650.00', completedRevenue: '650.00' }
            ]
          }
        });
      }
      if (url.startsWith('/api/admin/analytics/orders')) {
        return createJsonResponse(200, {
          success: true,
          data: {
            totalOrders: 28,
            fulfillmentRatePercent: '71.43',
            cancellationRatePercent: '7.14',
            statusBreakdown: {
              PENDING: { count: 4, totalValue: '320.00' },
              CONFIRMED: { count: 2, totalValue: '180.00' },
              PROCESSING: { count: 0, totalValue: '0.00' },
              SHIPPED: { count: 0, totalValue: '0.00' },
              DELIVERED: { count: 20, totalValue: '4670.00' },
              CANCELLED: { count: 2, totalValue: '140.00' }
            }
          }
        });
      }
      if (url.startsWith('/api/admin/analytics/products')) {
        return createJsonResponse(200, {
          success: true,
          data: {
            bestSellingProducts: [
              {
                productName: 'Merino Wool Throw',
                sku: 'MWT-101',
                unitsSold: 14,
                ordersCount: 11,
                grossOrderRevenue: '1680.00'
              }
            ],
            topCategories: [
              { categoryName: 'Textiles', unitsSold: 18, grossOrderRevenue: '2100.00' }
            ]
          }
        });
      }
      if (url.startsWith('/api/admin/audit-logs')) {
        return createJsonResponse(200, {
          success: true,
          data: {
            auditLogs: [
              {
                action: 'ORDER_STATUS_UPDATED',
                targetEntityType: 'ORDER',
                actor: { email: 'admin@example.com' },
                createdAt: '2026-12-17T10:00:00.000Z'
              }
            ]
          }
        });
      }
      return createJsonResponse(404, { success: false, message: 'Not found' });
    });

    await initDashboardPage({ fetchImpl: globalThis.fetch });

    expect(fakeDoc.getElementById('kpi-completed-revenue').textContent).toContain('$4,850.00');
    expect(fakeDoc.getElementById('kpi-total-orders').textContent).toContain('28');
    expect(
      fakeDoc.getElementById('dashboard-sales-chart').findAll((el) => el.tagName === 'SVG').length
    ).toBe(1);
    expect(fakeDoc.getElementById('dashboard-orders-breakdown').textContent).toContain('71.43%');
    expect(fakeDoc.getElementById('dashboard-top-products').textContent).toContain('Merino Wool Throw');
    expect(fakeDoc.getElementById('dashboard-audit-logs').textContent).toContain('ORDER_STATUS_UPDATED');

    // Period switch to 7d re-fetches analytics
    const period7dBtn = fakeDoc
      .getElementById('dashboard-period-group')
      .findAll((el) => el.dataset?.period === '7d')[0];
    await period7dBtn.dispatchEvent('click');
    expect(requestedUrls.some((u) => u.includes('/api/admin/analytics/sales?period=7d'))).toBe(true);

    // Empty trend chart message
    const emptyChartMount = fakeDoc.createElement('div');
    renderSalesTrendChart(emptyChartMount, []);
    expect(emptyChartMount.textContent).toContain('No non-cancelled order activity');

    // Empty breakdown message
    const emptyBreakdown = fakeDoc.createElement('div');
    renderOrdersBreakdownChart(emptyBreakdown, null);
    expect(emptyBreakdown.textContent).toContain('Order status breakdown unavailable.');
  });

  it('manages Orders table, allowed state-machine transitions, and confirmed cancellations with CSRF', async () => {
    mountShellDom(fakeDoc, [
      ['form', 'orders-filter-form'],
      ['input', 'orders-search-input'],
      ['select', 'orders-status-filter'],
      ['select', 'orders-payment-filter'],
      ['button', 'orders-filter-reset'],
      ['div', 'orders-table-mount'],
      ['div', 'orders-pagination-mount'],
      ['aside', 'orders-detail-mount']
    ]);

    expect(ALLOWED_ORDER_TRANSITIONS.PENDING).toEqual(['CONFIRMED', 'CANCELLED']);
    expect(ALLOWED_ORDER_TRANSITIONS.DELIVERED).toEqual([]);

    const csrfCalls = [];
    let currentOrder = {
      id: 'ord-1',
      orderNumber: 'ORD-2026-0001',
      orderStatus: 'PENDING',
      paymentMethod: 'COD',
      paymentStatus: 'PENDING',
      totalAmount: '149.50',
      createdAt: '2026-12-17T08:00:00.000Z',
      customer: { fullName: 'Ada Lovelace', email: 'ada@example.com' },
      shippingAddressSnapshot: {
        recipientName: 'Ada Lovelace',
        addressLine1: '101 Engine Way',
        city: 'London',
        state: 'LDN',
        postalCode: 'SW1A',
        country: 'UK'
      },
      items: [
        {
          productNameSnapshot: 'Brass Compass',
          skuSnapshot: 'CMP-01',
          quantity: 1,
          unitPrice: '149.50',
          lineTotal: '149.50'
        }
      ],
      statusHistory: [
        {
          previousOrderStatus: null,
          newOrderStatus: 'PENDING',
          actorRole: 'CUSTOMER',
          createdAt: '2026-12-17T08:00:00.000Z'
        }
      ]
    };

    globalThis.fetch = vi.fn(async (url, opts = {}) => {
      const method = opts.method || 'GET';
      if (url === '/api/auth/csrf') {
        return createJsonResponse(200, {
          success: true,
          data: { csrfToken: 'csrf-orders-999' }
        });
      }
      if (url.startsWith('/api/admin/orders?') && method === 'GET') {
        return createJsonResponse(200, {
          success: true,
          data: {
            orders: [currentOrder],
            pagination: { page: 1, limit: 10, total: 1, totalPages: 1 }
          }
        });
      }
      if (url === '/api/admin/orders/ord-1' && method === 'GET') {
        return createJsonResponse(200, {
          success: true,
          data: { order: currentOrder }
        });
      }
      if (url === '/api/admin/orders/ord-1/status' && method === 'PATCH') {
        csrfCalls.push({
          token: opts.headers?.['X-CSRF-Token'],
          credentials: opts.credentials,
          body: JSON.parse(opts.body)
        });
        const body = JSON.parse(opts.body);
        currentOrder = {
          ...currentOrder,
          orderStatus: body.orderStatus,
          paymentStatus: body.paymentStatus || currentOrder.paymentStatus,
          statusHistory: [
            ...currentOrder.statusHistory,
            {
              previousOrderStatus: 'PENDING',
              newOrderStatus: body.orderStatus,
              actorRole: 'ADMIN',
              note: body.note || null,
              createdAt: '2026-12-17T09:00:00.000Z'
            }
          ]
        };
        return createJsonResponse(200, {
          success: true,
          message: 'Order status updated.',
          data: { order: currentOrder }
        });
      }
      return createJsonResponse(404, { success: false, message: 'Not found' });
    });

    await initOrdersPage({ fetchImpl: globalThis.fetch });

    const inspectBtn = fakeDoc
      .getElementById('orders-table-mount')
      .findAll((el) => el.tagName === 'BUTTON')[0];
    await inspectBtn.dispatchEvent('click');

    const statusSelect = fakeDoc.getElementById('order-transition-status-select');
    const options = statusSelect.findAll((el) => el.tagName === 'OPTION').map((o) => o.value);
    expect(options).toEqual(['CONFIRMED', 'CANCELLED']);

    // Cancel requires confirmation dialog
    statusSelect.value = 'CANCELLED';
    await statusSelect.dispatchEvent('change');
    fakeDoc.getElementById('order-transition-note-input').value = 'Customer cancelled via support';

    const submitPromise = fakeDoc.getElementById('order-transition-form').dispatchEvent('submit');
    const confirmBtn = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'confirm'
    )[0];
    expect(confirmBtn).toBeTruthy();
    await confirmBtn.dispatchEvent('click');
    await submitPromise;

    expect(csrfCalls[0].token).toBe('csrf-orders-999');
    expect(csrfCalls[0].credentials).toBe('include');
    expect(csrfCalls[0].body).toEqual({
      orderStatus: 'CANCELLED',
      note: 'Customer cancelled via support'
    });
    expect(fakeDoc.getElementById('order-detail-card').textContent).toContain('CANCELLED');
    // Terminal state hides transition form
    expect(fakeDoc.getElementById('order-transition-form')).toBeNull();
  });

  it('supports Order date filtering, post-update refresh, DELIVERED confirmation, duplicate-submit protection, rejected transition handling, and sanitized order audit logs', async () => {
    mountShellDom(fakeDoc, [
      ['form', 'orders-filter-form'],
      ['input', 'orders-search-input'],
      ['select', 'orders-status-filter'],
      ['select', 'orders-payment-filter'],
      ['input', 'orders-start-date-input'],
      ['input', 'orders-end-date-input'],
      ['p', 'orders-filter-error'],
      ['button', 'orders-filter-reset'],
      ['div', 'orders-table-mount'],
      ['div', 'orders-pagination-mount'],
      ['aside', 'orders-detail-mount'],
      ['div', 'orders-audit-mount'],
      ['button', 'orders-audit-refresh-btn']
    ]);

    expect(validateOrderDateFilter('2026-12-10', '2026-12-01').valid).toBe(false);
    expect(validateOrderDateFilter('2026-12-01', '2026-12-18').valid).toBe(true);
    expect(
      formatSafeAuditSummary({
        action: 'ORDER_STATUS_UPDATED',
        metadata: {
          orderNumber: 'ORD-55',
          previousOrderStatus: 'SHIPPED',
          newOrderStatus: 'DELIVERED',
          password_hash: 'SECRET_MUST_NOT_LEAK',
          token: 'SECRET_JWT'
        }
      })
    ).not.toContain('SECRET');

    setCsrfToken('csrf-ord-adv');
    const requestedUrls = [];
    let patchCount = 0;
    let simulateConflict = false;
    let orderRecord = {
      id: 'ord-adv-1',
      orderNumber: 'ORD-2026-9901',
      orderStatus: 'SHIPPED',
      paymentMethod: 'COD',
      paymentStatus: 'PENDING',
      subtotal: '190.00',
      discountAmount: '10.00',
      shippingAmount: '15.00',
      totalAmount: '195.00',
      itemCount: 2,
      createdAt: '2026-12-15T08:00:00.000Z',
      customer: { fullName: 'Grace Hopper', email: 'grace@example.com' },
      shippingAddressSnapshot: {
        recipientName: 'Grace Hopper',
        phone: '+1-555-0100',
        addressLine1: '42 Compiler Blvd',
        city: 'Arlington',
        state: 'VA',
        postalCode: '22201',
        country: 'USA'
      },
      items: [
        {
          productNameSnapshot: 'Precision Chronometer',
          skuSnapshot: 'CHR-09',
          quantity: 2,
          unitPrice: '95.00',
          lineTotal: '190.00'
        }
      ],
      statusHistory: [
        {
          previousOrderStatus: 'PROCESSING',
          newOrderStatus: 'SHIPPED',
          previousPaymentStatus: 'PENDING',
          newPaymentStatus: 'PENDING',
          actorRole: 'ADMIN',
          note: 'Dispatched via courier',
          createdAt: '2026-12-16T10:00:00.000Z'
        }
      ]
    };

    const auditEntries = [
      {
        id: 'aud-ord-1',
        action: 'ORDER_STATUS_UPDATED',
        targetEntityType: 'ORDER',
        targetEntityId: 'ord-adv-1',
        actor: { email: 'ops-admin@example.com' },
        createdAt: '2026-12-16T10:00:00.000Z',
        metadata: {
          orderNumber: 'ORD-2026-9901',
          previousOrderStatus: 'PROCESSING',
          newOrderStatus: 'SHIPPED',
          note: 'Dispatched via courier',
          passwordHash: 'leaked_hash_must_never_appear'
        }
      }
    ];

    globalThis.fetch = vi.fn(async (url, opts = {}) => {
      const method = opts.method || 'GET';
      requestedUrls.push(`${method} ${url}`);

      if (url.startsWith('/api/admin/orders?') && method === 'GET') {
        return createJsonResponse(200, {
          success: true,
          data: {
            orders: [orderRecord],
            pagination: { page: 1, limit: 10, total: 1, totalPages: 1 }
          }
        });
      }
      if (url.startsWith('/api/admin/audit-logs') && method === 'GET') {
        return createJsonResponse(200, {
          success: true,
          data: { auditLogs: auditEntries, pagination: { page: 1, limit: 25, total: 1 } }
        });
      }
      if (url === '/api/admin/orders/ord-adv-1' && method === 'GET') {
        return createJsonResponse(200, {
          success: true,
          data: { order: orderRecord }
        });
      }
      if (url === '/api/admin/orders/ord-adv-1/status' && method === 'PATCH') {
        if (simulateConflict) {
          return createJsonResponse(409, {
            success: false,
            error: {
              code: 'INVALID_ORDER_TRANSITION',
              message: 'Order has already transitioned concurrently.'
            }
          });
        }
        patchCount += 1;
        const body = JSON.parse(opts.body);
        orderRecord = {
          ...orderRecord,
          orderStatus: body.orderStatus,
          paymentStatus: body.paymentStatus || 'PAID',
          statusHistory: [
            ...orderRecord.statusHistory,
            {
              previousOrderStatus: 'SHIPPED',
              newOrderStatus: body.orderStatus,
              previousPaymentStatus: 'PENDING',
              newPaymentStatus: body.paymentStatus || 'PAID',
              actorRole: 'ADMIN',
              note: body.note || null,
              createdAt: '2026-12-18T11:00:00.000Z'
            }
          ]
        };
        auditEntries.unshift({
          id: 'aud-ord-2',
          action: 'ORDER_STATUS_UPDATED',
          targetEntityType: 'ORDER',
          targetEntityId: 'ord-adv-1',
          actor: { email: 'ops-admin@example.com' },
          createdAt: '2026-12-18T11:00:00.000Z',
          metadata: {
            orderNumber: 'ORD-2026-9901',
            previousOrderStatus: 'SHIPPED',
            newOrderStatus: 'DELIVERED',
            newPaymentStatus: 'PAID'
          }
        });
        return createJsonResponse(200, {
          success: true,
          message: 'Order status updated to DELIVERED.',
          data: { order: orderRecord }
        });
      }
      return createJsonResponse(404, { success: false, message: 'Not found' });
    });

    await initOrdersPage({ fetchImpl: globalThis.fetch });

    // Audit feed rendered without secret leakage
    const auditMountText = fakeDoc.getElementById('orders-audit-mount').textContent;
    expect(auditMountText).toContain('ORD-2026-9901');
    expect(auditMountText).toContain('ops-admin@example.com');
    expect(auditMountText).not.toContain('leaked_hash_must_never_appear');

    // Invalid date range blocks API query and displays inline error
    fakeDoc.getElementById('orders-start-date-input').value = '2026-12-18';
    fakeDoc.getElementById('orders-end-date-input').value = '2026-12-01';
    await fakeDoc.getElementById('orders-filter-form').dispatchEvent('submit');
    expect(fakeDoc.getElementById('orders-filter-error').textContent).toContain('earlier than or equal');

    // Valid date range & search filter sends query params to /api/admin/orders
    fakeDoc.getElementById('orders-search-input').value = 'Grace';
    fakeDoc.getElementById('orders-start-date-input').value = '2026-12-01';
    fakeDoc.getElementById('orders-end-date-input').value = '2026-12-18';
    await fakeDoc.getElementById('orders-filter-form').dispatchEvent('submit');
    expect(
      requestedUrls.some(
        (u) =>
          u.includes('search=Grace') &&
          u.includes('startDate=2026-12-01') &&
          u.includes('endDate=2026-12-18')
      )
    ).toBe(true);

    // Inspect order -> verify monetary breakdown, snapshot, and items
    const inspectBtn = fakeDoc
      .getElementById('orders-table-mount')
      .findAll((el) => el.tagName === 'BUTTON')[0];
    await inspectBtn.dispatchEvent('click');

    const detailText = fakeDoc.getElementById('order-detail-card').textContent;
    expect(detailText).toContain('$190.00');
    expect(detailText).toContain('$195.00');
    expect(detailText).toContain('42 Compiler Blvd');
    expect(detailText).toContain('Precision Chronometer');

    // Rejected transition (409) shows inline error and keeps status intact
    simulateConflict = true;
    const conflictPromise = fakeDoc.getElementById('order-transition-form').dispatchEvent('submit');
    const confirmConflictBtn = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'confirm'
    )[0];
    expect(confirmConflictBtn).toBeTruthy();
    await confirmConflictBtn.dispatchEvent('click');
    await conflictPromise;
    expect(fakeDoc.getElementById('order-transition-error').textContent).toContain(
      'transitioned concurrently'
    );
    expect(orderRecord.orderStatus).toBe('SHIPPED');

    // Valid DELIVERED transition requires confirmation, prevents duplicate submit, re-fetches order + audit log, and displays backend banner
    simulateConflict = false;
    fakeDoc.getElementById('order-transition-payment-select').value = 'PAID';
    const deliverPromise = fakeDoc.getElementById('order-transition-form').dispatchEvent('submit');
    const confirmDeliverBtn = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'confirm'
    )[0];
    expect(confirmDeliverBtn).toBeTruthy();
    await confirmDeliverBtn.dispatchEvent('click');
    await deliverPromise;

    expect(patchCount).toBe(1);
    expect(fakeDoc.getElementById('order-transition-feedback').textContent).toContain(
      'Order status updated to DELIVERED.'
    );
    expect(fakeDoc.getElementById('order-detail-card').textContent).toContain('PAID');
    expect(
      requestedUrls.filter((u) => u === 'GET /api/admin/orders/ord-adv-1').length
    ).toBeGreaterThanOrEqual(2);
    expect(fakeDoc.getElementById('order-detail-audit-list').textContent).toContain('DELIVERED');
  });

  it('manages Products CRUD (direct Edit on active/inactive, non-overwriting diff, staged Cloudinary upload, category CRUD, and integrated inventory panel)', async () => {
    mountShellDom(fakeDoc, [
      ['button', 'products-categories-btn'],
      ['button', 'products-create-btn'],
      ['form', 'products-filter-form'],
      ['input', 'products-search-input'],
      ['select', 'products-category-filter'],
      ['select', 'products-active-filter'],
      ['button', 'products-filter-reset'],
      ['div', 'products-table-mount'],
      ['div', 'products-pagination-mount'],
      ['aside', 'products-detail-mount']
    ]);

    // Validator & diff checks
    expect(validateAdminProductInput({ categoryId: '', name: 'A' }, 'create').valid).toBe(false);
    const validEdit = validateAdminProductInput(
      {
        categoryId: 'cat-1',
        name: 'Walnut Tray',
        sku: 'WTR-100',
        description: 'Hand-oiled American walnut serving tray',
        price: '79.00',
        isActive: true,
        isFeatured: false
      },
      'edit'
    );
    expect(validEdit.valid).toBe(true);
    expect('stockQuantity' in validEdit.payload).toBe(false);

    const diffOnlyPrice = buildProductEditDiff(
      {
        categoryId: 'cat-1',
        name: 'Walnut Tray',
        sku: 'WTR-100',
        slug: 'walnut-tray',
        description: 'Hand-oiled American walnut serving tray',
        price: '79.00',
        compareAtPrice: null,
        isActive: true,
        isFeatured: false
      },
      validEdit.payload
    );
    expect(diffOnlyPrice).toEqual({});

    const diffChangedPrice = buildProductEditDiff(
      {
        categoryId: 'cat-1',
        name: 'Walnut Tray',
        sku: 'WTR-100',
        slug: 'walnut-tray',
        description: 'Hand-oiled American walnut serving tray',
        price: '79.00',
        compareAtPrice: null,
        isActive: true,
        isFeatured: false
      },
      { ...validEdit.payload, price: '89.00' }
    );
    expect(diffChangedPrice).toEqual({ price: '89.00' });

    // Image file validator checks
    expect(validateImageFileCandidate(null).valid).toBe(false);
    expect(
      validateImageFileCandidate({
        name: 'anim.gif',
        type: 'image/gif',
        size: 1024
      }).valid
    ).toBe(false);
    expect(
      validateImageFileCandidate({
        name: 'huge.png',
        type: 'image/png',
        size: 6 * 1024 * 1024
      }).valid
    ).toBe(false);
    expect(
      validateImageFileCandidate({
        name: 'photo.webp',
        type: 'image/webp',
        size: 45000
      })
    ).toEqual({ valid: true, mimeType: 'image/webp', fileName: 'photo.webp' });

    expect(validateAdminCategoryInput({ name: 'X' }).valid).toBe(false);
    expect(validateAdminCategoryInput({ name: 'Lighting', slug: 'lighting' }).valid).toBe(true);

    const apiPayloads = [];
    let categories = [
      { id: 'cat-1', name: 'Furniture', slug: 'furniture', productCount: 2 }
    ];
    let products = [
      {
        id: 'prod-1',
        name: 'Oak Bench',
        slug: 'oak-bench',
        sku: 'OBN-01',
        categoryId: 'cat-1',
        categoryName: 'Furniture',
        price: '240.00',
        compareAtPrice: '280.00',
        stockQuantity: 4,
        stockStatus: 'LOW_STOCK',
        isActive: false,
        isFeatured: true,
        primaryImageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/oak.webp',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-10T00:00:00.000Z',
        description: 'Solid white oak bench handcrafted to order.',
        images: []
      }
    ];
    const invHistoryByProduct = {
      'prod-1': []
    };
    let simulateCloudinaryMissing = false;

    setCsrfToken('csrf-prod-1');

    globalThis.fetch = vi.fn(async (url, opts = {}) => {
      const method = opts.method || 'GET';
      if (url === '/api/categories' && method === 'GET') {
        return createJsonResponse(200, {
          success: true,
          data: { categories }
        });
      }
      if (url === '/api/admin/categories' && method === 'POST') {
        const body = JSON.parse(opts.body);
        const created = {
          id: 'cat-2',
          name: body.name,
          slug: body.slug || 'lighting',
          description: body.description || null,
          productCount: 0
        };
        categories.push(created);
        return createJsonResponse(201, {
          success: true,
          data: { category: created }
        });
      }
      if (url === '/api/admin/categories/cat-2' && method === 'PATCH') {
        const body = JSON.parse(opts.body);
        categories[1] = { ...categories[1], ...body };
        return createJsonResponse(200, {
          success: true,
          data: { category: categories[1] }
        });
      }
      if (url === '/api/admin/categories/cat-2' && method === 'DELETE') {
        categories = categories.filter((c) => c.id !== 'cat-2');
        return createJsonResponse(200, {
          success: true,
          data: { category: { id: 'cat-2', isActive: false } }
        });
      }
      if (url.startsWith('/api/admin/inventory') && method === 'GET') {
        return createJsonResponse(200, {
          success: true,
          data: {
            items: products,
            pagination: { page: 1, limit: 15, total: products.length, totalPages: 1 }
          }
        });
      }
      if (url === '/api/admin/products/prod-1' && method === 'GET') {
        return createJsonResponse(200, {
          success: true,
          data: { product: products[0] }
        });
      }
      if (url === '/api/admin/products/prod-2' && method === 'GET') {
        const p2 = products.find((p) => p.id === 'prod-2');
        return createJsonResponse(200, {
          success: true,
          data: { product: p2 }
        });
      }
      if (url.startsWith('/api/admin/products/prod-1/inventory/history')) {
        return createJsonResponse(200, {
          success: true,
          data: { history: invHistoryByProduct['prod-1'] || [] }
        });
      }
      if (url.startsWith('/api/admin/products/prod-2/inventory/history')) {
        return createJsonResponse(200, {
          success: true,
          data: { history: [] }
        });
      }
      if (url === '/api/admin/products/prod-1/inventory/adjust' && method === 'POST') {
        const body = JSON.parse(opts.body);
        const prev = products[0].stockQuantity;
        const next = prev + body.adjustmentAmount;
        products[0] = {
          ...products[0],
          stockQuantity: next,
          stockStatus: next > 5 ? 'IN_STOCK' : 'LOW_STOCK'
        };
        invHistoryByProduct['prod-1'].unshift({
          previousQuantity: prev,
          adjustmentAmount: body.adjustmentAmount,
          newQuantity: next,
          referenceType: body.referenceType,
          reason: body.reason,
          adminUser: { email: 'admin@example.com' },
          createdAt: '2026-12-18T00:00:00.000Z'
        });
        return createJsonResponse(200, {
          success: true,
          data: { product: products[0] }
        });
      }
      if (url === '/api/admin/products' && method === 'POST') {
        const body = JSON.parse(opts.body);
        if (body.sku === 'OBN-01') {
          return createJsonResponse(409, {
            success: false,
            message: 'A product with this SKU already exists'
          });
        }
        apiPayloads.push({ action: 'CREATE', body });
        const created = {
          id: 'prod-2',
          slug: 'linen-armchair',
          categoryName: 'Furniture',
          stockStatus: 'IN_STOCK',
          images: [],
          createdAt: '2026-12-18T00:00:00.000Z',
          updatedAt: '2026-12-18T00:00:00.000Z',
          ...body
        };
        products.push(created);
        return createJsonResponse(201, {
          success: true,
          data: { product: created }
        });
      }
      if (url === '/api/admin/products/prod-1' && method === 'PATCH') {
        const body = JSON.parse(opts.body);
        apiPayloads.push({ action: 'PATCH', body });
        products[0] = { ...products[0], ...body };
        return createJsonResponse(200, {
          success: true,
          data: { product: products[0] }
        });
      }
      if (url === '/api/admin/products/prod-1' && method === 'DELETE') {
        products[0] = { ...products[0], isActive: false };
        return createJsonResponse(200, {
          success: true,
          data: { product: products[0] }
        });
      }
      if (
        (url === '/api/admin/products/prod-1/images' ||
          url === '/api/admin/products/prod-2/images') &&
        method === 'POST'
      ) {
        if (simulateCloudinaryMissing) {
          return createJsonResponse(503, {
            success: false,
            message: 'Cloudinary media storage is not configured in this environment.'
          });
        }
        const pid = url.includes('prod-2') ? 'prod-2' : 'prod-1';
        const body = JSON.parse(opts.body);
        apiPayloads.push({ action: 'IMAGE_UPLOAD', pid, body });
        const img = {
          id: 'img-1',
          displayOrder: 0,
          imageUrl:
            body.imageUrl || 'https://res.cloudinary.com/demo/image/upload/v1/uploaded.png',
          publicId: body.publicId || 'codealpha_products/uploaded_1',
          isPrimary: Boolean(body.isPrimary)
        };
        const target = products.find((p) => p.id === pid);
        target.images = [img];
        target.primaryImageUrl = img.imageUrl;
        return createJsonResponse(201, {
          success: true,
          data: { image: img }
        });
      }
      if (url === '/api/admin/products/prod-1/images/img-1' && method === 'DELETE') {
        products[0] = { ...products[0], images: [], primaryImageUrl: null };
        return createJsonResponse(200, { success: true, data: {} });
      }
      return createJsonResponse(404, { success: false, message: 'Not found' });
    });

    const mockReadFileFn = vi.fn(
      async () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ'
    );

    await initProductsPage({
      fetchImpl: globalThis.fetch,
      readFileFn: mockReadFileFn
    });

    // Listing shows thumbnail, Featured badge, Inactive status, and direct Edit button
    const tableMount = fakeDoc.getElementById('products-table-mount');
    expect(tableMount.findAll((el) => el.tagName === 'IMG').length).toBe(1);
    expect(tableMount.textContent).toContain('Featured');
    expect(tableMount.textContent).toContain('Inactive');
    expect(
      tableMount.findAll((el) => el.tagName === 'BUTTON' && el.textContent === 'Edit').length
    ).toBe(1);

    // 1. Create Product modal: duplicate SKU returns inline 409 error without creating
    await fakeDoc.getElementById('products-create-btn').dispatchEvent('click');
    fakeDoc.getElementById('product-form-name').value = 'Duplicate SKU Attempt';
    fakeDoc.getElementById('product-form-sku').value = 'OBN-01';
    fakeDoc.getElementById('product-form-price').value = '100.00';
    fakeDoc.getElementById('product-form-stock').value = '5';
    fakeDoc.getElementById('product-form-description').value = 'Valid description text.';
    await fakeDoc.getElementById('admin-product-form').dispatchEvent('submit');
    expect(fakeDoc.getElementById('product-form-error').textContent).toContain('SKU already exists');

    // Stage an image file in Create modal, then submit unique SKU -> uploads after creation
    const modalFileInput = fakeDoc.getElementById('product-modal-image-file-input');
    modalFileInput.files = [{ name: 'chair.png', type: 'image/png', size: 2048 }];
    await modalFileInput.dispatchEvent('change');
    expect(fakeDoc.getElementById('product-modal-staged-images').textContent).toContain('Staged · chair.png');

    fakeDoc.getElementById('product-form-name').value = 'Linen Armchair';
    fakeDoc.getElementById('product-form-sku').value = 'LNA-200';
    fakeDoc.getElementById('product-form-price').value = '480.00';
    fakeDoc.getElementById('product-form-stock').value = '12';
    fakeDoc.getElementById('product-form-description').value = 'Tailored Belgian linen armchair.';
    await fakeDoc.getElementById('admin-product-form').dispatchEvent('submit');

    expect(apiPayloads[0].action).toBe('CREATE');
    expect(apiPayloads[0].body.stockQuantity).toBe(12);
    const stagedUpload = apiPayloads.find(
      (e) => e.action === 'IMAGE_UPLOAD' && e.pid === 'prod-2'
    );
    expect(stagedUpload.body.fileBase64).toContain('data:image/png;base64,');

    // 2. Direct Edit button on inactive product (prod-1): fetches via /api/admin/products/prod-1, sends ONLY changed price
    const directEditBtn = fakeDoc
      .getElementById('products-table-mount')
      .findAll((el) => el.tagName === 'BUTTON' && el.textContent === 'Edit')[0];
    await directEditBtn.dispatchEvent('click');
    fakeDoc.getElementById('product-form-price').value = '265.00';
    await fakeDoc.getElementById('admin-product-form').dispatchEvent('submit');
    const patchEntry = apiPayloads.find((p) => p.action === 'PATCH');
    expect(patchEntry.body).toEqual({ price: '265.00' });
    expect('stockQuantity' in patchEntry.body).toBe(false);

    // 3. Cancel in Edit modal does not mutate
    await fakeDoc.getElementById('product-detail-edit-btn').dispatchEvent('click');
    fakeDoc.getElementById('product-form-name').value = 'Unsaved Name';
    await fakeDoc.getElementById('product-form-cancel').dispatchEvent('click');
    expect(products[0].name).toBe('Oak Bench');

    // 4. Inspector Cloudinary file upload validation + 503 failure + URL attach + remove
    const inspectorFileInput = fakeDoc.getElementById('product-image-file-input');
    inspectorFileInput.files = [{ name: 'bad.txt', type: 'text/plain', size: 120 }];
    await inspectorFileInput.dispatchEvent('change');
    expect(fakeDoc.getElementById('product-image-file-error').textContent).toContain(
      'Only JPEG, PNG, and WEBP'
    );

    simulateCloudinaryMissing = true;
    inspectorFileInput.files = [{ name: 'bench.png', type: 'image/png', size: 4096 }];
    await inspectorFileInput.dispatchEvent('change');
    await fakeDoc.getElementById('product-image-file-form').dispatchEvent('submit');
    expect(fakeDoc.getElementById('product-image-file-error').textContent).toContain(
      'Cloudinary media storage is not configured'
    );
    simulateCloudinaryMissing = false;

    fakeDoc.getElementById('product-image-url-input').value =
      'https://res.cloudinary.com/demo/image/upload/v1/bench.webp';
    fakeDoc.getElementById('product-image-public-id-input').value = 'oak_bench_01';
    fakeDoc.getElementById('product-image-primary-checkbox').checked = true;
    await fakeDoc.getElementById('product-image-attach-form').dispatchEvent('submit');
    expect(products[0].images.length).toBe(1);

    // Remove image with confirmation
    const removeImgBtn = fakeDoc
      .getElementById('products-detail-mount')
      .findAll((el) => el.tagName === 'BUTTON' && el.textContent === 'Remove')[0];
    const delImgPromise = removeImgBtn.dispatchEvent('click');
    const confirmDelImg = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'confirm'
    )[0];
    await confirmDelImg.dispatchEvent('click');
    await delImgPromise;
    expect(products[0].images.length).toBe(0);

    // 5. Integrated Inventory Adjustment & History inside Product Inspector
    fakeDoc.getElementById('product-detail-inv-delta').value = '6';
    fakeDoc.getElementById('product-detail-inv-reason').value = 'Restock PO-55';
    const invFormPromise = fakeDoc.getElementById('product-detail-inventory-form').dispatchEvent('submit');
    const confirmInvBtn = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'confirm'
    )[0];
    await confirmInvBtn.dispatchEvent('click');
    await invFormPromise;
    expect(products[0].stockQuantity).toBe(10);
    expect(fakeDoc.getElementById('product-detail-inventory-history').textContent).toContain(
      'Restock PO-55'
    );

    // 6. Category Manager Modal: create, edit, deactivate with XSS-safe rendering
    await fakeDoc.getElementById('products-categories-btn').dispatchEvent('click');
    fakeDoc.getElementById('category-form-name').value = '<img src=x> Lighting';
    await fakeDoc.getElementById('admin-category-form').dispatchEvent('submit');
    expect(categories).toHaveLength(2);
    expect(
      fakeDoc.getElementById('category-manager-list').findAll((el) => el.tagName === 'IMG').length
    ).toBe(0);
    expect(fakeDoc.getElementById('category-manager-list').textContent).toContain('<img src=x> Lighting');

    const editCatBtn = fakeDoc
      .getElementById('category-manager-list')
      .findAll((el) => el.tagName === 'BUTTON' && el.textContent === 'Edit')[1];
    await editCatBtn.dispatchEvent('click');
    fakeDoc.getElementById('category-form-name').value = 'Studio Lighting';
    await fakeDoc.getElementById('admin-category-form').dispatchEvent('submit');
    expect(categories[1].name).toBe('Studio Lighting');

    const deactCatBtn = fakeDoc
      .getElementById('category-manager-list')
      .findAll((el) => el.tagName === 'BUTTON' && el.textContent === 'Deactivate')[1];
    const deactCatPromise = deactCatBtn.dispatchEvent('click');
    const confirmCatDeact = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'confirm'
    )[0];
    await confirmCatDeact.dispatchEvent('click');
    await deactCatPromise;
    expect(categories).toHaveLength(1);
  });

  it('manages Customer inspection, status suspension, Inventory adjustment, and XSS safety', async () => {
    // 1. Customers Page
    mountShellDom(fakeDoc, [
      ['form', 'customers-filter-form'],
      ['input', 'customers-search-input'],
      ['select', 'customers-active-filter'],
      ['select', 'customers-sort-select'],
      ['button', 'customers-filter-reset'],
      ['div', 'customers-table-mount'],
      ['div', 'customers-pagination-mount'],
      ['aside', 'customers-detail-mount'],
      ['div', 'customers-audit-mount'],
      ['button', 'customers-audit-refresh-btn']
    ]);

    setCsrfToken('csrf-cust-1');

    // Sensitive fields structurally excluded by UI sanitizer
    const sanitizedPreview = sanitizeCustomerDisplayRecord({
      id: 'cust-9',
      fullName: 'Mallory',
      email: 'mallory@example.com',
      isActive: true,
      passwordHash: '$2b$10$MUST_NEVER_APPEAR',
      password_hash: '$2b$10$MUST_NEVER_APPEAR_2',
      refreshToken: 'secret-token-value'
    });
    expect('passwordHash' in sanitizedPreview).toBe(false);
    expect('password_hash' in sanitizedPreview).toBe(false);
    expect('refreshToken' in sanitizedPreview).toBe(false);

    const xssCustomerName = '<script>window.__xss=1</script> Mallory';
    let simulateStatusFailure = false;
    let custRecord = {
      id: 'cust-9',
      fullName: xssCustomerName,
      email: 'mallory@example.com',
      isActive: true,
      emailVerifiedAt: '2026-11-01T10:15:00.000Z',
      createdAt: '2026-11-01T10:00:00.000Z',
      passwordHash: 'LEAK_GUARD_HASH_VALUE',
      orderSummary: {
        totalOrdersCount: 3,
        orderCount: 2,
        cancelledOrdersCount: 1,
        completedSpend: '180.00',
        pendingCodSpend: '45.00',
        grossOrderSpend: '225.00',
        lastOrderAt: '2026-12-10T10:00:00.000Z'
      },
      addresses: [
        {
          recipientName: 'Mallory K',
          city: 'Austin',
          state: 'TX',
          postalCode: '78701',
          country: 'USA',
          isDefault: true
        }
      ],
      recentOrders: [
        {
          id: 'ord-99',
          orderNumber: 'ORD-2026-9099',
          totalAmount: '180.00',
          orderStatus: 'DELIVERED',
          paymentMethod: 'COD',
          paymentStatus: 'PAID'
        }
      ]
    };
    const customerAudits = [];

    globalThis.fetch = vi.fn(async (url, opts = {}) => {
      const method = opts.method || 'GET';
      if (url.startsWith('/api/admin/customers?') && method === 'GET') {
        return createJsonResponse(200, {
          success: true,
          data: {
            customers: [custRecord],
            pagination: { page: 1, limit: 15, total: 1, totalPages: 1 }
          }
        });
      }
      if (url.startsWith('/api/admin/audit-logs') && method === 'GET') {
        return createJsonResponse(200, {
          success: true,
          data: { auditLogs: customerAudits, pagination: { page: 1, limit: 25, total: customerAudits.length } }
        });
      }
      if (url === '/api/admin/customers/cust-9' && method === 'GET') {
        return createJsonResponse(200, {
          success: true,
          data: { customer: custRecord }
        });
      }
      if (url === '/api/admin/customers/cust-9/status' && method === 'PATCH') {
        if (simulateStatusFailure) {
          return createJsonResponse(500, {
            success: false,
            error: { message: 'Temporary directory update error' }
          });
        }
        const body = JSON.parse(opts.body);
        custRecord = { ...custRecord, isActive: body.isActive };
        customerAudits.unshift({
          id: `aud-cust-${customerAudits.length + 1}`,
          action: body.isActive ? 'CUSTOMER_REACTIVATED' : 'CUSTOMER_SUSPENDED',
          targetEntityType: 'CUSTOMER',
          targetEntityId: 'cust-9',
          actor: { email: 'admin@example.com' },
          createdAt: '2026-12-18T12:00:00.000Z',
          metadata: {
            newIsActive: body.isActive,
            reason: body.reason || null,
            revokedSessionsCount: body.isActive ? 0 : 2
          }
        });
        return createJsonResponse(200, {
          success: true,
          message: body.isActive
            ? 'Customer account reactivated successfully'
            : 'Customer account suspended successfully',
          data: { customer: custRecord, revokedSessionsCount: body.isActive ? 0 : 2 }
        });
      }
      return createJsonResponse(404, { success: false, message: 'Not found' });
    });

    await initCustomersPage({ fetchImpl: globalThis.fetch });

    const tableMount = fakeDoc.getElementById('customers-table-mount');
    expect(tableMount.findAll((el) => el.tagName === 'SCRIPT').length).toBe(0);
    expect(tableMount.textContent).toContain(xssCustomerName);
    expect(tableMount.textContent).not.toContain('LEAK_GUARD_HASH_VALUE');

    const viewProfileBtn = tableMount.findAll(
      (el) => el.tagName === 'BUTTON' && el.textContent === 'View Profile'
    )[0];
    await viewProfileBtn.dispatchEvent('click');

    const custDetailText = fakeDoc.getElementById('customer-detail-card').textContent;
    expect(custDetailText).toContain('Verified');
    expect(custDetailText).toContain('ORD-2026-9099');
    expect(custDetailText).toContain('Austin, TX, 78701, USA');
    expect(custDetailText).not.toContain('LEAK_GUARD_HASH_VALUE');

    // Recent order includes cross-link to Orders page
    const inspectOrderLinks = fakeDoc
      .getElementById('customer-detail-card')
      .findAll((el) => el.tagName === 'A' && el.textContent === 'Inspect Order');
    expect(inspectOrderLinks[0].getAttribute('href')).toBe('/admin/orders.html?search=ORD-2026-9099');

    // Failed status update renders inline error cleanly without mutating customer status
    simulateStatusFailure = true;
    fakeDoc.getElementById('customer-status-reason-input').value = 'Chargeback abuse';
    const failedPromise = fakeDoc.getElementById('customer-status-form').dispatchEvent('submit');
    const confirmFailBtn = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'confirm'
    )[0];
    await confirmFailBtn.dispatchEvent('click');
    await failedPromise;
    expect(fakeDoc.getElementById('customer-status-error').textContent).toContain(
      'Temporary directory update error'
    );
    expect(custRecord.isActive).toBe(true);

    // Successful suspension shows backend feedback, revokes sessions, and updates audit feed
    simulateStatusFailure = false;
    const suspendPromise = fakeDoc.getElementById('customer-status-form').dispatchEvent('submit');
    const confirmSuspend = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'confirm'
    )[0];
    await confirmSuspend.dispatchEvent('click');
    await suspendPromise;

    expect(custRecord.isActive).toBe(false);
    expect(fakeDoc.getElementById('customer-status-feedback').textContent).toContain(
      '2 active session(s) revoked'
    );
    expect(fakeDoc.getElementById('customer-detail-card').textContent).toContain('Suspended');
    expect(fakeDoc.getElementById('customers-audit-mount').textContent).toContain('Chargeback abuse');

    // 2. Inventory Page
    expect(validateInventoryAdjustmentInput({ adjustmentAmount: 0, reason: 'Restock' }).valid).toBe(
      false
    );
    expect(
      validateInventoryAdjustmentInput({
        adjustmentAmount: 10,
        reason: 'Shipment #44',
        referenceType: 'RESTOCK'
      }).valid
    ).toBe(true);

    fakeDoc = new FakeDocument();
    globalThis.document = fakeDoc;
    mountShellDom(fakeDoc, [
      ['div', 'inventory-summary-grid'],
      ['form', 'inventory-filter-form'],
      ['input', 'inventory-search-input'],
      ['select', 'inventory-stock-filter'],
      ['select', 'inventory-category-filter'],
      ['input', 'inventory-threshold-input'],
      ['button', 'inventory-filter-reset'],
      ['div', 'inventory-table-mount'],
      ['div', 'inventory-pagination-mount'],
      ['aside', 'inventory-detail-mount'],
      ['div', 'inventory-global-history-mount']
    ]);

    let invItem = {
      id: 'prod-1',
      name: 'Brass Desk Lamp',
      sku: 'BDL-01',
      categoryName: 'Lighting',
      price: '165.00',
      stockQuantity: 3,
      stockStatus: 'LOW_STOCK',
      isActive: true
    };
    let productHistory = [];

    globalThis.fetch = vi.fn(async (url, opts = {}) => {
      const method = opts.method || 'GET';
      if (url === '/api/categories') {
        return createJsonResponse(200, { success: true, data: { categories: [] } });
      }
      if (url.startsWith('/api/admin/inventory/history')) {
        return createJsonResponse(200, {
          success: true,
          data: { history: productHistory }
        });
      }
      if (url.startsWith('/api/admin/inventory?')) {
        return createJsonResponse(200, {
          success: true,
          data: {
            summary: {
              totalProducts: 1,
              activeProducts: 1,
              inStockCount: invItem.stockQuantity > 5 ? 1 : 0,
              lowStockCount: invItem.stockQuantity <= 5 ? 1 : 0,
              outOfStockCount: 0,
              lowStockThreshold: 5
            },
            items: [invItem],
            pagination: { page: 1, limit: 15, total: 1, totalPages: 1 }
          }
        });
      }
      if (url.startsWith('/api/admin/products/prod-1/inventory/history')) {
        return createJsonResponse(200, {
          success: true,
          data: { history: productHistory }
        });
      }
      if (url === '/api/admin/products/prod-1/inventory/adjust' && method === 'POST') {
        const body = JSON.parse(opts.body);
        const prevQty = invItem.stockQuantity;
        const newQty = prevQty + body.adjustmentAmount;
        invItem = { ...invItem, stockQuantity: newQty, stockStatus: 'IN_STOCK' };
        productHistory = [
          {
            adjustmentAmount: body.adjustmentAmount,
            previousQuantity: prevQty,
            newQuantity: newQty,
            referenceType: body.referenceType,
            reason: body.reason,
            product: { name: invItem.name, sku: invItem.sku },
            admin: { email: 'admin@example.com' },
            createdAt: '2026-12-17T12:00:00.000Z'
          }
        ];
        return createJsonResponse(200, {
          success: true,
          data: { product: invItem }
        });
      }
      return createJsonResponse(404, { success: false, message: 'Not found' });
    });

    await initInventoryPage({ fetchImpl: globalThis.fetch });

    expect(fakeDoc.getElementById('inventory-summary-grid').textContent).toContain('Low Stock Alerts');
    const adjBtn = fakeDoc
      .getElementById('inventory-table-mount')
      .findAll((el) => el.tagName === 'BUTTON' && el.textContent === 'Adjust & History')[0];
    await adjBtn.dispatchEvent('click');

    fakeDoc.getElementById('inventory-adjust-delta-input').value = '10';
    fakeDoc.getElementById('inventory-adjust-reason-input').value = 'Warehouse restock PO-88';
    const invPromise = fakeDoc.getElementById('inventory-adjust-form').dispatchEvent('submit');
    const confirmInv = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'confirm'
    )[0];
    await confirmInv.dispatchEvent('click');
    await invPromise;

    expect(invItem.stockQuantity).toBe(13);
    expect(fakeDoc.getElementById('inventory-detail-card').textContent).toContain('Warehouse restock PO-88');
    expect(fakeDoc.getElementById('inventory-global-history-mount').textContent).toContain('PO-88');

    // Enforce zero browser token persistence across all flows
    expect(globalThis.window.localStorage.setItem).not.toHaveBeenCalled();
    expect(globalThis.window.sessionStorage.setItem).not.toHaveBeenCalled();
  });

  it('renders valid admin product table thumbnails (imageUrl), traps modal Tab focus, and restores admin drawer focus on Escape', async () => {
    mountShellDom(fakeDoc, [
      ['select', 'products-category-filter'],
      ['select', 'products-status-filter'],
      ['input', 'products-search-input'],
      ['form', 'products-filter-form'],
      ['button', 'products-filter-reset'],
      ['button', 'products-create-btn'],
      ['button', 'products-categories-btn'],
      ['div', 'products-table-mount'],
      ['div', 'products-pagination-mount'],
      ['aside', 'products-detail-mount']
    ]);

    renderAdminChrome({
      activePage: 'products',
      pageTitle: 'Products',
      user: { fullName: 'Ada Admin', role: 'ADMIN' },
      onLogout: vi.fn()
    });

    const menuBtn = fakeDoc.getElementById('admin-mobile-menu-btn');
    const sidebar = fakeDoc.getElementById('admin-sidebar');
    menuBtn.focus();
    await menuBtn.dispatchEvent('click');
    expect(sidebar.classList.contains('is-open')).toBe(true);
    expect(menuBtn.getAttribute('aria-expanded')).toBe('true');

    await fakeDoc.dispatchEvent('keydown', { key: 'Escape' });
    expect(sidebar.classList.contains('is-open')).toBe(false);
    expect(menuBtn.getAttribute('aria-expanded')).toBe('false');
    expect(fakeDoc.activeElement).toBe(menuBtn);

    globalThis.fetch = vi.fn(async (url) => {
      if (url === '/api/categories') {
        return createJsonResponse(200, {
          success: true,
          data: { categories: [{ id: 'cat-1', name: 'Furniture', slug: 'furniture' }] }
        });
      }
      if (url.startsWith('/api/admin/inventory')) {
        return createJsonResponse(200, {
          success: true,
          data: {
            items: [
              {
                id: 'prod-thumb-1',
                name: 'Linen Stool',
                slug: 'linen-stool',
                sku: 'LST-10',
                categoryId: 'cat-1',
                categoryName: 'Furniture',
                price: '120.00',
                stockQuantity: 6,
                stockStatus: 'IN_STOCK',
                isActive: true,
                isFeatured: false,
                primaryImageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/linen-stool.webp'
              }
            ],
            pagination: { page: 1, limit: 15, total: 1, totalPages: 1 }
          }
        });
      }
      if (url === '/api/admin/products/prod-thumb-1') {
        return createJsonResponse(200, {
          success: true,
          data: {
            product: {
              id: 'prod-thumb-1',
              name: 'Linen Stool',
              slug: 'linen-stool',
              sku: 'LST-10',
              categoryId: 'cat-1',
              categoryName: 'Furniture',
              price: '120.00',
              stockQuantity: 6,
              stockStatus: 'IN_STOCK',
              isActive: true,
              isFeatured: false,
              images: []
            }
          }
        });
      }
      if (url.startsWith('/api/admin/products/prod-thumb-1/inventory/history')) {
        return createJsonResponse(200, { success: true, data: { history: [] } });
      }
      return createJsonResponse(404, { success: false, message: 'Not found' });
    });

    await initProductsPage({ fetchImpl: globalThis.fetch });

    const thumbImg = fakeDoc
      .getElementById('products-table-mount')
      .findAll((el) => el.classList?.contains('table-product-thumb'))[0];
    expect(thumbImg).toBeDefined();
    expect(thumbImg.getAttribute('src')).toBe(
      'https://res.cloudinary.com/demo/image/upload/v1/linen-stool.webp'
    );
    expect(thumbImg.getAttribute('loading')).toBe('lazy');
    expect(thumbImg.getAttribute('decoding')).toBe('async');

    const createBtn = fakeDoc.getElementById('products-create-btn');
    createBtn.focus();
    await createBtn.dispatchEvent('click');

    const productModal = fakeDoc.body.findAll(
      (el) => el.getAttribute && el.getAttribute('role') === 'dialog'
    )[0];
    expect(productModal.getAttribute('aria-modal')).toBe('true');

    const submitBtn = fakeDoc.getElementById('product-form-submit');
    const closeModalBtn = productModal.findAll((el) => el.tagName === 'BUTTON')[0];
    submitBtn.focus();
    const tabPrevent = vi.fn();
    await fakeDoc.dispatchEvent('keydown', { key: 'Tab', preventDefault: tabPrevent });
    expect(tabPrevent).toHaveBeenCalled();
    expect(fakeDoc.activeElement).toBe(closeModalBtn);

    await fakeDoc.dispatchEvent('keydown', { key: 'Escape' });
    expect(fakeDoc.activeElement).toBe(createBtn);
  });
});
