import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';

import { setCsrfToken } from '../../../frontend/js/api/http-client.js';
import { clearAuthSession } from '../../../frontend/js/services/auth.service.js';
import { resetStorefrontCounts } from '../../../frontend/js/services/cart-wishlist.service.js';
import {
  cancelCustomerOrder,
  createAddress,
  fetchAddresses,
  fetchCustomerOrderById,
  fetchCustomerOrders,
  placeOrder,
  validateCheckout
} from '../../../frontend/js/services/checkout-orders.service.js';
import {
  initCheckoutPage,
  selectInitialAddressId
} from '../../../frontend/js/pages/checkout.page.js';
import { initOrdersPage } from '../../../frontend/js/pages/orders.page.js';
import { initOrderDetailPage } from '../../../frontend/js/pages/order.page.js';
import {
  validateAddressFormInput,
  validateCancelOrderReason
} from '../../../frontend/js/utils/validators.js';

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
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent || '').join('');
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
    if (name === 'id' && this.ownerDocument) this.ownerDocument.registerId(strVal, this);
    if (name === 'disabled') this.disabled = true;
    if (name === 'value') this.value = strVal;
  }
  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null;
  }
  removeAttribute(name) {
    this.attrs.delete(name);
    if (name === 'disabled') this.disabled = false;
  }
  appendChild(child) {
    if (!child) return child;
    child.parentNode = this;
    this.children.push(child);
    if (this.ownerDocument) this.ownerDocument.indexSubtree(child);
    return child;
  }
  append(...nodes) {
    for (const n of nodes) {
      if (n && typeof n === 'object') this.appendChild(n);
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
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  findAll(predicate, results = []) {
    if (predicate(this)) results.push(this);
    for (const child of this.children) {
      if (child.findAll) child.findAll(predicate, results);
    }
    return results;
  }
}

class FakeDocument {
  constructor() {
    this.idMap = new Map();
    this.listeners = new Map();
    this.body = new FakeElement('body', this);
    this.activeElement = this.body;
    this.title = 'CodeAlpha E-Commerce Platform';
    this.readyState = 'complete';
  }
  createElement(tag) {
    return new FakeElement(tag, this);
  }
  registerId(id, el) {
    if (id) this.idMap.set(id, el);
  }
  indexSubtree(el) {
    if (!el) return;
    if (el.id) this.idMap.set(el.id, el);
    if (Array.isArray(el.children)) {
      for (const c of el.children) this.indexSubtree(c);
    }
  }
  getElementById(id) {
    const found = this.body.findAll((node) => node.id === id);
    return found[0] || this.idMap.get(id) || null;
  }
  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(handler);
  }
  removeEventListener(type, handler) {
    const list = this.listeners.get(type) || [];
    const idx = list.indexOf(handler);
    if (idx !== -1) list.splice(idx, 1);
  }
  async dispatchEvent(type, eventInit = {}) {
    const handlers = [...(this.listeners.get(type) || [])];
    for (const h of handlers) await h({ type, ...eventInit });
  }
}

function createJsonResponse(status, body, headersMap = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (h) => {
        const lower = String(h).toLowerCase();
        if (lower === 'content-type') return 'application/json';
        return headersMap[lower] || null;
      }
    },
    json: async () => body
  };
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

describe('Prompt 21 — Frontend Checkout, Address Management, Orders & Order Detail Pages', () => {
  let fakeDoc;
  let assignSpy;

  beforeEach(() => {
    fakeDoc = new FakeDocument();
    assignSpy = vi.fn();
    globalThis.document = fakeDoc;
    globalThis.window = {
      location: {
        origin: 'http://localhost:3000',
        pathname: '/pages/checkout.html',
        search: '',
        assign: assignSpy
      },
      history: { replaceState: vi.fn() },
      scrollTo: vi.fn(),
      setTimeout: globalThis.setTimeout.bind(globalThis)
    };
    setCsrfToken(null);
    clearAuthSession();
    resetStorefrontCounts();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('serves /pages/checkout.html, /pages/orders.html, and /pages/order.html with zero inline scripts or styles', async () => {
    const app = createApp({ env: TEST_ENV });
    const checks = [
      ['/pages/checkout.html', 'data-page="checkout"', 'id="checkout-address-list"'],
      ['/pages/orders.html', 'data-page="orders"', 'id="orders-list-mount"'],
      ['/pages/order.html', 'data-page="order"', 'id="order-detail-mount"']
    ];

    for (const [route, marker1, marker2] of checks) {
      const res = await request(app).get(route);
      expect(res.status).toBe(200);
      expect(res.text).toContain(marker1);
      expect(res.text).toContain(marker2);
      expect(res.text).toContain('<script type="module" src="/js/main.js"></script>');
      expect(res.text).not.toMatch(/\sstyle="/i);
      expect(res.text).not.toMatch(/<style\b/i);
      expect(res.text).not.toMatch(/<script(?![^>]*src=)/i);
    }
  });

  it('validates address forms and order cancellation reasons aligned with backend rules', () => {
    const badAddr = validateAddressFormInput({
      recipientName: 'A',
      phone: '123',
      addressLine1: '1',
      city: 'S',
      state: 'W',
      postalCode: '!',
      country: 'U'
    });
    expect(badAddr.valid).toBe(false);

    const goodAddr = validateAddressFormInput({
      recipientName: '  Ada Lovelace ',
      phone: '+1 (206) 555-0142',
      addressLine1: '742 Evergreen Terrace',
      addressLine2: ' ',
      city: 'Seattle',
      state: 'WA',
      postalCode: '98101',
      country: 'United States',
      isDefault: true
    });
    expect(goodAddr.valid).toBe(true);
    expect(goodAddr.sanitized.addressLine2).toBeNull();
    expect(goodAddr.sanitized.recipientName).toBe('Ada Lovelace');

    expect(validateCancelOrderReason('').valid).toBe(true);
    expect(validateCancelOrderReason('ab').valid).toBe(false);
    expect(validateCancelOrderReason('Ordered the wrong cable length').reason).toBe(
      'Ordered the wrong cable length'
    );

    expect(
      selectInitialAddressId([
        { id: 'a1', isDefault: false },
        { id: 'a2', isDefault: true }
      ])
    ).toBe('a2');
  });

  it('sends X-CSRF-Token and X-Idempotency-Key across checkout, address, and order service mutations', async () => {
    const calls = [];
    const mockFetch = vi.fn(async (url, init = {}) => {
      calls.push({ url, init });
      if (url === '/api/auth/csrf') {
        return createJsonResponse(200, {
          success: true,
          data: { csrfToken: 'csrf-service-key' }
        });
      }
      if (url === '/api/addresses' && init.method === 'GET') {
        return createJsonResponse(200, { success: true, data: { addresses: [] } });
      }
      if (url === '/api/addresses' && init.method === 'POST') {
        return createJsonResponse(201, {
          success: true,
          data: { address: { id: 'addr-1' } }
        });
      }
      if (url === '/api/checkout/validate') {
        return createJsonResponse(200, {
          success: true,
          data: { validation: { checkoutReady: true } }
        });
      }
      if (url === '/api/checkout') {
        return createJsonResponse(201, {
          success: true,
          data: { order: { id: 'ord-1', orderNumber: 'ORD-2026-0001' }, idempotentReplay: false }
        });
      }
      if (url.startsWith('/api/orders?')) {
        return createJsonResponse(200, {
          success: true,
          data: { orders: [{ id: 'ord-1' }], pagination: { page: 1, totalPages: 1, totalItems: 1 } }
        });
      }
      if (url === '/api/orders/ord-1') {
        return createJsonResponse(200, {
          success: true,
          data: { order: { id: 'ord-1', orderNumber: 'ORD-2026-0001' } }
        });
      }
      if (url === '/api/orders/ord-1/cancel') {
        return createJsonResponse(200, {
          success: true,
          data: { order: { id: 'ord-1', orderStatus: 'CANCELLED' } }
        });
      }
      return createJsonResponse(200, { success: true, data: {} });
    });

    await fetchAddresses({ fetchImpl: mockFetch });
    await createAddress(
      {
        recipientName: 'Ada Lovelace',
        phone: '2065550199',
        addressLine1: '101 Analytical Way',
        city: 'Seattle',
        state: 'WA',
        postalCode: '98101',
        country: 'United States'
      },
      { fetchImpl: mockFetch }
    );
    await validateCheckout({ addressId: 'addr-1' }, { fetchImpl: mockFetch });
    const placed = await placeOrder(
      { addressId: 'addr-1', idempotencyKey: 'chk_unit_test_key_01' },
      { fetchImpl: mockFetch }
    );
    await fetchCustomerOrders({ page: 1, orderStatus: 'PENDING' }, { fetchImpl: mockFetch });
    await fetchCustomerOrderById('ord-1', { fetchImpl: mockFetch });
    const cancelled = await cancelCustomerOrder('ord-1', { reason: 'Wrong size' }, { fetchImpl: mockFetch });

    const checkoutCall = calls.find((c) => c.url === '/api/checkout');
    expect(checkoutCall.init.headers['X-CSRF-Token']).toBe('csrf-service-key');
    expect(checkoutCall.init.headers['X-Idempotency-Key']).toBe('chk_unit_test_key_01');
    expect(placed.order.id).toBe('ord-1');
    expect(cancelled.order.orderStatus).toBe('CANCELLED');
  });

  it('mounts Checkout page, validates live COD summary, and redirects to Order Confirmation on Place Order', async () => {
    const mountIds = [
      ['header', 'site-header'],
      ['footer', 'site-footer'],
      ['p', 'checkout-page-subtitle'],
      ['div', 'checkout-state-mount'],
      ['div', 'checkout-workspace'],
      ['button', 'checkout-new-address-btn'],
      ['div', 'checkout-address-form-mount'],
      ['div', 'checkout-address-list'],
      ['aside', 'checkout-summary-mount']
    ];
    for (const [tag, id] of mountIds) {
      const el = fakeDoc.createElement(tag);
      el.id = id;
      fakeDoc.body.appendChild(el);
    }

    globalThis.fetch = vi.fn(async (url, init = {}) => {
      if (url === '/api/categories') {
        return createJsonResponse(200, { success: true, data: { categories: [] } });
      }
      if (url === '/api/auth/session' || url === '/api/auth/me') {
        return createJsonResponse(200, {
          success: true,
          data: { user: { id: 'u-1', fullName: 'Ada Lovelace' }, csrfToken: 'csrf-chk' }
        });
      }
      if (url === '/api/cart') {
        return createJsonResponse(200, {
          success: true,
          data: {
            cart: {
              items: [
                {
                  id: 'ci-1',
                  productId: 'p-1',
                  productName: 'Walnut Stand',
                  unitPrice: '148.00',
                  quantity: 2,
                  lineTotal: '296.00'
                }
              ],
              itemCount: 1,
              totalQuantity: 2,
              subtotal: '296.00',
              checkoutReady: true
            }
          }
        });
      }
      if (url === '/api/wishlist') {
        return createJsonResponse(200, { success: true, data: { wishlist: { items: [], itemCount: 0 } } });
      }
      if (url === '/api/addresses') {
        return createJsonResponse(200, {
          success: true,
          data: {
            addresses: [
              {
                id: 'addr-default',
                recipientName: 'Ada Lovelace',
                phone: '2065550199',
                addressLine1: '101 Analytical Way',
                city: 'Seattle',
                state: 'WA',
                postalCode: '98101',
                country: 'United States',
                isDefault: true
              }
            ]
          }
        });
      }
      if (url === '/api/checkout/validate') {
        return createJsonResponse(200, {
          success: true,
          data: {
            validation: {
              checkoutReady: true,
              items: [
                {
                  productId: 'p-1',
                  productName: 'Walnut Stand',
                  unitPrice: '148.00',
                  quantity: 2,
                  lineTotal: '296.00'
                }
              ],
              summary: {
                subtotal: '296.00',
                discountAmount: '0.00',
                shippingAmount: '0.00',
                totalAmount: '296.00',
                paymentMethod: 'COD'
              }
            }
          }
        });
      }
      if (url === '/api/checkout' && init.method === 'POST') {
        return createJsonResponse(201, {
          success: true,
          data: {
            order: { id: 'ord-confirmed-1', orderNumber: 'ORD-20261218-AAAA1111' },
            idempotentReplay: false
          }
        });
      }
      return createJsonResponse(404, { success: false, message: 'Not found' });
    });

    await initCheckoutPage({ fetchImpl: globalThis.fetch });

    const totalEl = fakeDoc.getElementById('checkout-summary-total');
    expect(totalEl.textContent).toBe('$296.00');

    const placeBtn = fakeDoc.getElementById('checkout-place-order-btn');
    expect(placeBtn.disabled).toBe(false);

    await placeBtn.dispatchEvent('click');
    expect(assignSpy).toHaveBeenCalledWith(
      '/pages/order.html?orderId=ord-confirmed-1&confirmed=true'
    );
  });

  it('mounts Order History and Order Detail pages and handles order cancellation safely without XSS', async () => {
    const ordersMounts = [
      ['header', 'site-header'],
      ['footer', 'site-footer'],
      ['p', 'orders-page-subtitle'],
      ['form', 'orders-filter-form'],
      ['select', 'orders-filter-status'],
      ['select', 'orders-filter-payment'],
      ['button', 'orders-filter-reset-btn'],
      ['div', 'orders-state-mount'],
      ['div', 'orders-list-mount'],
      ['div', 'orders-pagination-mount']
    ];
    for (const [tag, id] of ordersMounts) {
      const el = fakeDoc.createElement(tag);
      el.id = id;
      fakeDoc.body.appendChild(el);
    }

    const orderSample = {
      id: 'ord-detail-99',
      orderNumber: 'ORD-20261218-BBBB2222',
      orderStatus: 'PENDING',
      paymentMethod: 'COD',
      paymentStatus: 'PENDING',
      subtotal: '148.00',
      discountAmount: '0.00',
      shippingAmount: '0.00',
      totalAmount: '148.00',
      itemCount: 1,
      createdAt: '2026-12-18T08:00:00.000Z',
      shippingAddressSnapshot: {
        recipientName: '<script>alert(1)</script>Ada',
        phone: '2065550199',
        addressLine1: '101 Analytical Way',
        city: 'Seattle',
        state: 'WA',
        postalCode: '98101',
        country: 'United States'
      },
      items: [
        {
          id: 'oi-1',
          productNameSnapshot: 'Walnut Stand',
          skuSnapshot: 'WRK-101',
          unitPrice: '148.00',
          quantity: 1,
          lineTotal: '148.00'
        }
      ],
      statusHistory: [
        {
          newOrderStatus: 'PENDING',
          newPaymentStatus: 'PENDING',
          actorRole: 'CUSTOMER',
          note: 'Order created via COD',
          createdAt: '2026-12-18T08:00:00.000Z'
        }
      ]
    };

    globalThis.fetch = vi.fn(async (url) => {
      if (url === '/api/categories') {
        return createJsonResponse(200, { success: true, data: { categories: [] } });
      }
      if (url === '/api/auth/session' || url === '/api/auth/me') {
        return createJsonResponse(200, {
          success: true,
          data: { user: { id: 'u-1', fullName: 'Ada' }, csrfToken: 'csrf-ord' }
        });
      }
      if (url === '/api/cart') {
        return createJsonResponse(200, { success: true, data: { cart: { itemCount: 0, totalQuantity: 0 } } });
      }
      if (url === '/api/wishlist') {
        return createJsonResponse(200, { success: true, data: { wishlist: { itemCount: 0 } } });
      }
      if (url.startsWith('/api/orders?')) {
        return createJsonResponse(200, {
          success: true,
          data: {
            orders: [orderSample],
            pagination: { page: 1, limit: 10, totalItems: 1, totalPages: 1 }
          }
        });
      }
      if (url === '/api/orders/ord-detail-99') {
        return createJsonResponse(200, { success: true, data: { order: orderSample } });
      }
      if (url === '/api/orders/ord-detail-99/cancel') {
        return createJsonResponse(200, {
          success: true,
          data: {
            order: {
              ...orderSample,
              orderStatus: 'CANCELLED',
              cancelledAt: '2026-12-18T08:05:00.000Z',
              cancellationReason: 'Ordered wrong item',
              inventoryRestoredAt: '2026-12-18T08:05:00.000Z'
            }
          }
        });
      }
      return createJsonResponse(404, { success: false, message: 'Not found' });
    });

    await initOrdersPage({ fetchImpl: globalThis.fetch });
    const listMount = fakeDoc.getElementById('orders-list-mount');
    expect(listMount.textContent).toContain('ORD-20261218-BBBB2222');
    expect(listMount.findAll((el) => el.tagName === 'SCRIPT')).toHaveLength(0);

    // Reset DOM for Order Detail + Confirmation page
    fakeDoc = new FakeDocument();
    globalThis.document = fakeDoc;
    for (const [tag, id] of [
      ['header', 'site-header'],
      ['footer', 'site-footer'],
      ['span', 'order-breadcrumb-number'],
      ['h1', 'order-page-heading'],
      ['p', 'order-page-subtitle'],
      ['div', 'order-confirmation-mount'],
      ['div', 'order-state-mount'],
      ['div', 'order-detail-mount']
    ]) {
      const el = fakeDoc.createElement(tag);
      el.id = id;
      fakeDoc.body.appendChild(el);
    }

    await initOrderDetailPage({
      fetchImpl: globalThis.fetch,
      searchString: '?orderId=ord-detail-99&confirmed=true'
    });

    expect(fakeDoc.getElementById('order-confirmation-mount').textContent).toContain(
      'Order #ORD-20261218-BBBB2222 Confirmed'
    );
    expect(fakeDoc.getElementById('order-detail-mount').textContent).toContain('Walnut Stand');

    // Submit cancellation form & confirm modal
    const reasonInput = fakeDoc.getElementById('order-cancel-reason-input');
    reasonInput.value = 'Ordered wrong item';
    const cancelForm = fakeDoc.getElementById('order-cancel-form');
    const submitPromise = cancelForm.dispatchEvent('submit');
    await Promise.resolve();

    const confirmBtn = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'confirm'
    )[0];
    expect(confirmBtn).toBeDefined();
    await confirmBtn.dispatchEvent('click');
    await submitPromise;

    expect(fakeDoc.getElementById('order-detail-status-badge').textContent).toBe('Cancelled');
    expect(fakeDoc.getElementById('order-cancelled-summary').textContent).toContain(
      'Ordered wrong item'
    );
  });
});
