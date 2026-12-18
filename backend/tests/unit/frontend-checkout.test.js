import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';

import { setCsrfToken } from '../../../frontend/js/api/http-client.js';
import { clearAuthSession } from '../../../frontend/js/services/auth.service.js';
import {
  getStorefrontCounts,
  resetStorefrontCounts
} from '../../../frontend/js/services/cart-wishlist.service.js';
import {
  buildCheckoutFingerprint,
  createIdempotencyAttemptManager,
  findRecoveredOrder,
  generateIdempotencyKey,
  isUnknownOrderOutcomeError,
  placeOrder,
  resolveIdempotencyKey,
  validateCheckout,
  withCheckoutTimeout
} from '../../../frontend/js/services/checkout.service.js';
import {
  createAddress,
  fetchAddresses,
  updateAddress
} from '../../../frontend/js/services/address.service.js';
import {
  createAddressCard,
  createCheckoutItemRow,
  initCheckoutPage
} from '../../../frontend/js/pages/checkout.page.js';

/**
 * Lightweight standards-aligned DOM harness matching `frontend-cart-wishlist.test.js`
 * so the Vanilla ES6+ checkout controller can be tested deterministically inside Vitest.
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

const ADDR_1 = 'a1b2c3d4-0000-4000-8000-000000000001';
const ADDR_2 = 'a1b2c3d4-0000-4000-8000-000000000002';
const ADDR_NEW = 'a1b2c3d4-0000-4000-8000-000000000003';
const ORDER_ID = 'f0a1b2c3-0000-4000-8000-0000000000ff';
const ORDER_NUMBER = 'ORD-20261215-8F3K2Q9Z';

function buildSampleAddresses() {
  return [
    {
      id: ADDR_1,
      recipientName: 'Ada Lovelace',
      phone: '+91 9876543210',
      addressLine1: '12 Lal Bazaar Street',
      addressLine2: 'Flat 4B',
      city: 'Udaipur',
      state: 'Rajasthan',
      postalCode: '313001',
      country: 'India',
      isDefault: true,
      createdAt: '2026-11-01T10:00:00.000Z',
      updatedAt: '2026-11-01T10:00:00.000Z'
    },
    {
      id: ADDR_2,
      recipientName: 'Grace Hopper',
      phone: '+91 9123456780',
      addressLine1: '45 Shipwright Road',
      addressLine2: null,
      city: 'Jaipur',
      state: 'Rajasthan',
      postalCode: '302001',
      country: 'India',
      isDefault: false,
      createdAt: '2026-11-05T10:00:00.000Z',
      updatedAt: '2026-11-05T10:00:00.000Z'
    }
  ];
}

function buildSampleCart(overrides = {}) {
  return {
    items: [
      {
        id: 'ci-1',
        productId: 'prod-1',
        productName: 'Atelier Merino Throw',
        productSlug: 'atelier-merino-throw',
        sku: 'ATH-001',
        primaryImageUrl:
          'https://res.cloudinary.com/demo/image/upload/throw.jpg',
        unitPrice: '120.00',
        addedUnitPrice: '120.00',
        priceChanged: false,
        priceChangeNotice: null,
        quantity: 2,
        lineTotal: '240.00',
        stockQuantity: 10,
        isActive: true,
        availabilityStatus: 'AVAILABLE',
        isAvailable: true
      },
      {
        id: 'ci-2',
        productId: 'prod-2',
        productName: 'Hand-Glazed Ceramic Carafe',
        productSlug: 'ceramic-carafe',
        sku: 'CAR-002',
        primaryImageUrl: null,
        unitPrice: '45.00',
        addedUnitPrice: '45.00',
        priceChanged: false,
        priceChangeNotice: null,
        quantity: 1,
        lineTotal: '45.00',
        stockQuantity: 3,
        isActive: true,
        availabilityStatus: 'AVAILABLE',
        isAvailable: true
      }
    ],
    itemCount: 2,
    totalQuantity: 3,
    subtotal: '285.00',
    availableSubtotal: '285.00',
    hasPriceChanges: false,
    hasUnavailableItems: false,
    checkoutReady: true,
    notices: [],
    ...overrides
  };
}

function buildEmptyCart() {
  return buildSampleCart({
    items: [],
    itemCount: 0,
    totalQuantity: 0,
    subtotal: '0.00',
    availableSubtotal: '0.00',
    checkoutReady: false,
    notices: []
  });
}

function buildValidation(address, overrides = {}) {
  return {
    checkoutReady: true,
    address: {
      id: address.id,
      recipientName: address.recipientName,
      phone: address.phone,
      addressLine1: address.addressLine1,
      addressLine2: address.addressLine2 ?? null,
      city: address.city,
      state: address.state,
      postalCode: address.postalCode,
      country: address.country
    },
    items: [
      {
        cartItemId: 'ci-1',
        productId: 'prod-1',
        productName: 'Atelier Merino Throw',
        productSlug: 'atelier-merino-throw',
        sku: 'ATH-001',
        imageUrl:
          'https://res.cloudinary.com/demo/image/upload/throw.jpg',
        unitPrice: '120.00',
        addedUnitPrice: '120.00',
        priceChanged: false,
        quantity: 2,
        lineTotal: '240.00',
        stockQuantity: 10,
        isActive: true
      },
      {
        cartItemId: 'ci-2',
        productId: 'prod-2',
        productName: 'Hand-Glazed Ceramic Carafe',
        productSlug: 'ceramic-carafe',
        sku: 'CAR-002',
        imageUrl: null,
        unitPrice: '45.00',
        addedUnitPrice: '45.00',
        priceChanged: false,
        quantity: 1,
        lineTotal: '45.00',
        stockQuantity: 3,
        isActive: true
      }
    ],
    summary: {
      itemCount: 2,
      totalQuantity: 3,
      subtotal: '285.00',
      discountAmount: '0.00',
      shippingAmount: '0.00',
      totalAmount: '285.00',
      paymentMethod: 'COD'
    },
    ...overrides
  };
}

function buildConfirmedOrder(overrides = {}) {
  return {
    id: ORDER_ID,
    orderNumber: ORDER_NUMBER,
    userId: 'u-1',
    shippingAddressId: ADDR_1,
    shippingAddressSnapshot: {
      recipientName: 'Ada Lovelace',
      phone: '+91 9876543210',
      addressLine1: '12 Lal Bazaar Street',
      addressLine2: 'Flat 4B',
      city: 'Udaipur',
      state: 'Rajasthan',
      postalCode: '313001',
      country: 'India'
    },
    orderStatus: 'PENDING',
    paymentMethod: 'COD',
    paymentStatus: 'PENDING',
    subtotal: '285.00',
    discountAmount: '0.00',
    shippingAmount: '0.00',
    totalAmount: '285.00',
    itemCount: 2,
    items: [
      {
        id: 'oi-1',
        productId: 'prod-1',
        productNameSnapshot: 'Atelier Merino Throw',
        skuSnapshot: 'ATH-001',
        imageUrlSnapshot:
          'https://res.cloudinary.com/demo/image/upload/throw.jpg',
        unitPrice: '120.00',
        quantity: 2,
        lineTotal: '240.00'
      },
      {
        id: 'oi-2',
        productId: 'prod-2',
        productNameSnapshot: 'Hand-Glazed Ceramic Carafe',
        skuSnapshot: 'CAR-002',
        imageUrlSnapshot: null,
        unitPrice: '45.00',
        quantity: 1,
        lineTotal: '45.00'
      }
    ],
    createdAt: '2026-12-15T09:30:00.000Z',
    updatedAt: '2026-12-15T09:30:00.000Z',
    ...overrides
  };
}

/**
 * In-memory checkout API double routing every endpoint the checkout page uses.
 * Hooks (`validateImpl`, `placeImpl`, `cartImpl`) receive
 * `(url, opts, api)` so tests can simulate failures or mutate server state.
 */
function createCheckoutServer(options = {}) {
  const state = {
    authUser:
      options.authUser !== undefined
        ? options.authUser
        : { id: 'u-1', fullName: 'Ada Lovelace', email: 'ada@example.com' },
    cart: options.cart !== undefined ? options.cart : buildSampleCart(),
    addresses:
      options.addresses !== undefined
        ? options.addresses
        : buildSampleAddresses(),
    orders: options.orders || [],
    validateImpl: options.validateImpl || null,
    placeImpl: options.placeImpl || null,
    cartImpl: options.cartImpl || null
  };
  const calls = [];
  const checkoutRequests = [];
  const api = { state, calls, checkoutRequests };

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
        data: { csrfToken: 'csrf-checkout-token' }
      });
    }
    if (url === '/api/auth/me') {
      if (state.authUser) {
        return createJsonResponse(200, {
          success: true,
          data: { user: state.authUser, csrfToken: 'csrf-checkout-token' }
        });
      }
      return createJsonResponse(401, { success: false, message: 'Unauthorized' });
    }
    if (url === '/api/auth/refresh') {
      return createJsonResponse(401, { success: false, message: 'Unauthorized' });
    }

    if (url === '/api/cart' && method === 'GET') {
      if (state.cartImpl) return state.cartImpl(url, opts, api);
      return createJsonResponse(200, {
        success: true,
        data: { cart: state.cart }
      });
    }

    if (url === '/api/addresses' && method === 'GET') {
      return createJsonResponse(200, {
        success: true,
        data: { addresses: state.addresses }
      });
    }
    if (url === '/api/addresses' && method === 'POST') {
      const body = JSON.parse(opts.body);
      const created = {
        id: ADDR_NEW,
        createdAt: '2026-12-15T10:00:00.000Z',
        updatedAt: '2026-12-15T10:00:00.000Z',
        ...body
      };
      state.addresses = [...state.addresses, created];
      return createJsonResponse(201, {
        success: true,
        message: 'Address created successfully.',
        data: { address: created }
      });
    }
    if (url.startsWith('/api/addresses/') && method === 'DELETE') {
      const id = decodeURIComponent(url.split('/').pop());
      state.addresses = state.addresses.filter((a) => a.id !== id);
      return createJsonResponse(200, {
        success: true,
        message: 'Address deleted successfully.',
        data: {
          deletedAddressId: id,
          promotedDefaultAddressId: state.addresses[0]?.id || null
        }
      });
    }
    if (url.startsWith('/api/addresses/') && method === 'PATCH') {
      const id = decodeURIComponent(url.split('/').pop());
      const body = JSON.parse(opts.body);
      state.addresses = state.addresses.map((a) =>
        a.id === id ? { ...a, ...body, updatedAt: '2026-12-15T10:05:00.000Z' } : a
      );
      const updated = state.addresses.find((a) => a.id === id);
      return createJsonResponse(200, {
        success: true,
        message: 'Address updated successfully.',
        data: { address: updated }
      });
    }

    if (url === '/api/checkout/validate' && method === 'POST') {
      if (state.validateImpl) return state.validateImpl(url, opts, api);
      const body = JSON.parse(opts.body);
      const address =
        state.addresses.find((a) => a.id === body.addressId) ||
        state.addresses[0];
      return createJsonResponse(200, {
        success: true,
        message: 'Checkout validated successfully.',
        data: { validation: buildValidation(address) }
      });
    }

    if (url === '/api/checkout' && method === 'POST') {
      const body = JSON.parse(opts.body);
      checkoutRequests.push({ body, headers: opts.headers || {} });
      if (state.placeImpl) return state.placeImpl(url, opts, api);
      // Backend clears the cart only inside the successful order transaction.
      state.cart = buildEmptyCart();
      return createJsonResponse(201, {
        success: true,
        message: 'Order placed successfully.',
        data: { order: buildConfirmedOrder(), idempotentReplay: false }
      });
    }

    if (url.startsWith('/api/orders?') && method === 'GET') {
      return createJsonResponse(200, {
        success: true,
        data: {
          orders: state.orders,
          pagination: {
            page: 1,
            limit: 5,
            totalItems: state.orders.length,
            totalPages: 1
          }
        }
      });
    }
    if (url.startsWith('/api/orders/') && method === 'GET') {
      const id = decodeURIComponent(url.split('/').pop());
      const found = state.orders.find((o) => o.id === id);
      if (found) {
        return createJsonResponse(200, {
          success: true,
          data: { order: found }
        });
      }
      return createJsonResponse(404, {
        success: false,
        message: 'Order not found.'
      });
    }

    return createJsonResponse(404, { success: false, message: 'Not found.' });
  });

  return { ...api, fetch };
}

function mountCheckoutPageSkeletonDom(fakeDoc) {
  const ids = [
    ['header', 'site-header'],
    ['p', 'checkout-page-subtitle'],
    ['div', 'checkout-notices-region'],
    ['div', 'checkout-state-mount'],
    ['div', 'checkout-workspace'],
    ['div', 'checkout-addresses-container'],
    ['button', 'checkout-add-address-btn'],
    ['div', 'checkout-address-form-container'],
    ['div', 'checkout-items-container'],
    ['aside', 'checkout-summary-container'],
    ['div', 'checkout-recovery-container'],
    ['div', 'checkout-confirmation-container'],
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
// Static assets & architecture
// ---------------------------------------------------------------------------

describe('Checkout Frontend — Static Assets & Architecture', () => {
  const app = createApp({ env: TEST_ENV });

  it('serves /pages/checkout.html with semantic landmarks and zero inline scripts/styles', async () => {
    const res = await request(app).get('/pages/checkout.html');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.text).toContain('data-page="checkout"');
    expect(res.text).toContain('id="site-header"');
    expect(res.text).toContain('id="main-content"');
    expect(res.text).toContain('id="checkout-workspace"');
    expect(res.text).toContain('id="checkout-addresses-container"');
    expect(res.text).toContain('id="checkout-items-container"');
    expect(res.text).toContain('id="checkout-summary-container"');
    expect(res.text).toContain('id="checkout-recovery-container"');
    expect(res.text).toContain('id="checkout-confirmation-container"');
    expect(res.text).toContain('aria-label="Saved delivery addresses"');
    expect(res.text).toContain('<script type="module" src="/js/main.js"></script>');
    expect(res.text).not.toMatch(/\sstyle="/i);
    expect(res.text).not.toMatch(/<script(?![^>]*src=)/i);
  });

  it('wires checkout.css into styles.css and responsive.css at every breakpoint', async () => {
    const [pageCss, stylesCss, respCss] = await Promise.all([
      request(app).get('/css/pages/checkout.css'),
      request(app).get('/css/styles.css'),
      request(app).get('/css/responsive.css')
    ]);

    expect(pageCss.status).toBe(200);
    expect(pageCss.text).toContain('.checkout-layout');
    expect(pageCss.text).toContain('.checkout-address-card');
    expect(pageCss.text).toContain('.checkout-confirmation');

    expect(stylesCss.status).toBe(200);
    expect(stylesCss.text).toContain("@import url('./pages/checkout.css')");

    expect(respCss.status).toBe(200);
    expect(respCss.text).toContain('@media (max-width: 1080px)');
    expect(respCss.text).toContain('@media (max-width: 860px)');
    expect(respCss.text).toContain('@media (max-width: 540px)');
    const layoutMentions = respCss.text.split('.checkout-layout').length - 1;
    expect(layoutMentions).toBeGreaterThanOrEqual(2);
    expect(respCss.text).toContain('.checkout-address-card');
  });

  it('marks Checkout as an active destination in the shared navigation', async () => {
    const headerJs = await request(app).get('/js/components/header-footer.js');
    expect(headerJs.status).toBe(200);
    expect(headerJs.text).toContain('href: \'/pages/checkout.html\'');
    expect(headerJs.text).toContain("activePage === 'checkout'");
  });
});

// ---------------------------------------------------------------------------
// Services: request contracts, idempotency, recovery, security
// ---------------------------------------------------------------------------

describe('Checkout & Address Services — Contracts, Idempotency & Security', () => {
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

  it('generates backend-valid idempotency keys and reuses a key only for the same unresolved attempt', () => {
    const key = generateIdempotencyKey();
    expect(key).toMatch(/^[A-Za-z0-9:._-]{8,128}$/);

    const deterministic = generateIdempotencyKey({
      randomUUID: () => 'fixed-attempt-key-0001'
    });
    expect(deterministic).toBe('fixed-attempt-key-0001');

    const manager = createIdempotencyAttemptManager();
    const first = manager.getOrCreate('fingerprint-a');
    const retry = manager.getOrCreate('fingerprint-a');
    expect(retry).toBe(first); // network retry of same attempt reuses key

    const changed = manager.getOrCreate('fingerprint-b');
    expect(changed).not.toBe(first); // materially new attempt → new key

    manager.clear(); // only after backend confirms creation
    const afterClear = manager.getOrCreate('fingerprint-b');
    expect(afterClear).not.toBe(changed);

    const resolvedSame = resolveIdempotencyKey({
      existingKey: 'existing-key-1',
      existingFingerprint: 'fp',
      fingerprint: 'fp'
    });
    expect(resolvedSame).toEqual({
      key: 'existing-key-1',
      fingerprint: 'fp',
      reused: true
    });
    const resolvedNew = resolveIdempotencyKey({
      existingKey: 'existing-key-1',
      existingFingerprint: 'fp-old',
      fingerprint: 'fp-new'
    });
    expect(resolvedNew.reused).toBe(false);
    expect(resolvedNew.key).not.toBe('existing-key-1');
  });

  it('builds stable checkout fingerprints that change only with address, items, or server total', () => {
    const base = {
      addressId: ADDR_1,
      paymentMethod: 'COD',
      items: [{ productId: 'prod-1', quantity: 2, lineTotal: '240.00' }],
      summary: { totalAmount: '285.00' }
    };
    const fingerprint = buildCheckoutFingerprint(base);
    expect(buildCheckoutFingerprint({ ...base })).toBe(fingerprint);
    expect(
      buildCheckoutFingerprint({ ...base, addressId: ADDR_2 })
    ).not.toBe(fingerprint);
    expect(
      buildCheckoutFingerprint({
        ...base,
        summary: { totalAmount: '300.00' }
      })
    ).not.toBe(fingerprint);
    expect(
      buildCheckoutFingerprint({
        ...base,
        items: [{ productId: 'prod-1', quantity: 3, lineTotal: '360.00' }]
      })
    ).not.toBe(fingerprint);
  });

  it('classifies unknown order outcomes conservatively (never claims failure on ambiguity)', () => {
    expect(isUnknownOrderOutcomeError({ isNetworkError: true })).toBe(true);
    expect(isUnknownOrderOutcomeError({ status: 0 })).toBe(true);
    expect(isUnknownOrderOutcomeError({ name: 'AbortError' })).toBe(true);
    expect(
      isUnknownOrderOutcomeError({ code: 'CHECKOUT_OUTCOME_UNKNOWN' })
    ).toBe(true);
    expect(
      isUnknownOrderOutcomeError(new Error('The request timed out'))
    ).toBe(true);
    expect(
      isUnknownOrderOutcomeError({ status: 409, message: 'Idempotency conflict' })
    ).toBe(false);
    expect(isUnknownOrderOutcomeError(new Error('Validation failed'))).toBe(false);
    expect(isUnknownOrderOutcomeError(null)).toBe(false);
  });

  it('finds a recovered order only when the cart is empty and the order matches the attempt', () => {
    const order = buildConfirmedOrder();
    expect(
      findRecoveredOrder({
        orders: [order],
        cart: buildEmptyCart(),
        addressId: ADDR_1,
        totalAmount: '285.00'
      })
    ).toEqual(order);

    // Cart still intact → the order was NOT created; never fabricate recovery.
    expect(
      findRecoveredOrder({
        orders: [order],
        cart: buildSampleCart(),
        addressId: ADDR_1,
        totalAmount: '285.00'
      })
    ).toBeNull();

    // Empty history → nothing to recover.
    expect(
      findRecoveredOrder({ orders: [], cart: buildEmptyCart() })
    ).toBeNull();

    // Different address / total → not this attempt's order.
    expect(
      findRecoveredOrder({
        orders: [order],
        cart: buildEmptyCart(),
        addressId: ADDR_2,
        totalAmount: '285.00'
      })
    ).toBeNull();
    expect(
      findRecoveredOrder({
        orders: [order],
        cart: buildEmptyCart(),
        addressId: ADDR_1,
        totalAmount: '999.99'
      })
    ).toBeNull();
  });

  it('converts placement timeouts into explicit unknown-outcome errors', async () => {
    await expect(
      withCheckoutTimeout(new Promise(() => {}), 10)
    ).rejects.toMatchObject({ status: 0, isNetworkError: true });
    await expect(
      withCheckoutTimeout(Promise.resolve('order-created'), 100)
    ).resolves.toBe('order-created');
  });

  it('places orders with cookie auth, CSRF bootstrap, and idempotency key — never prices, totals, or userId', async () => {
    setCsrfToken(null); // force canonical GET /api/auth/csrf bootstrap
    const calls = [];
    const mockFetch = vi.fn(async (url, opts = {}) => {
      calls.push({ url, opts });
      if (url === '/api/auth/csrf') {
        return createJsonResponse(200, {
          success: true,
          data: { csrfToken: 'csrf-service-token' }
        });
      }
      return createJsonResponse(201, {
        success: true,
        message: 'Order placed successfully.',
        data: { order: buildConfirmedOrder(), idempotentReplay: false }
      });
    });

    const result = await placeOrder(
      {
        addressId: ADDR_1,
        paymentMethod: 'COD',
        idempotencyKey: 'attempt-key-12345'
      },
      { fetchImpl: mockFetch }
    );

    expect(result.order.id).toBe(ORDER_ID);
    expect(result.status).toBe(201);
    expect(result.idempotentReplay).toBe(false);

    expect(calls).toHaveLength(2);
    // 1. Canonical CSRF bootstrap over cookie auth
    expect(calls[0].url).toBe('/api/auth/csrf');
    expect(calls[0].opts.method).toBe('GET');
    expect(calls[0].opts.credentials).toBe('include');

    // 2. The actual placement request
    const call = calls[1];
    expect(call.url).toBe('/api/checkout');
    expect(call.opts.method).toBe('POST');
    expect(call.opts.credentials).toBe('include');
    expect(call.opts.headers['X-CSRF-Token']).toBe('csrf-service-token');
    expect(call.opts.headers['X-Idempotency-Key']).toBe('attempt-key-12345');

    const body = JSON.parse(call.opts.body);
    expect(Object.keys(body).sort()).toEqual([
      'addressId',
      'idempotencyKey',
      'paymentMethod'
    ]);
    expect(body.addressId).toBe(ADDR_1);
    expect(body.paymentMethod).toBe('COD');
    expect(body).not.toHaveProperty('userId');
    expect(body).not.toHaveProperty('totalAmount');
    expect(body).not.toHaveProperty('subtotal');
    expect(body).not.toHaveProperty('paymentStatus');
  });

  it('validates checkout server-side with only addressId and COD payment method', async () => {
    setCsrfToken('csrf-service-token');
    const calls = [];
    const mockFetch = vi.fn(async (url, opts = {}) => {
      calls.push({ url, opts });
      return createJsonResponse(200, {
        success: true,
        message: 'Checkout validated successfully.',
        data: { validation: buildValidation(buildSampleAddresses()[0]) }
      });
    });

    const { validation } = await validateCheckout(
      { addressId: ADDR_1, paymentMethod: 'COD' },
      { fetchImpl: mockFetch }
    );

    expect(validation.checkoutReady).toBe(true);
    expect(validation.summary.totalAmount).toBe('285.00');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/checkout/validate');
    expect(calls[0].opts.credentials).toBe('include');
    expect(calls[0].opts.headers['X-CSRF-Token']).toBe('csrf-service-token');
    const body = JSON.parse(calls[0].opts.body);
    expect(Object.keys(body).sort()).toEqual(['addressId', 'paymentMethod']);
    expect(body.paymentMethod).toBe('COD');
  });

  it('sends only customer-owned address fields, never userId, and unwraps list responses', async () => {
    setCsrfToken('csrf-addr-token');
    const calls = [];
    const mockFetch = vi.fn(async (url, opts = {}) => {
      calls.push({ url, opts });
      if ((opts.method || 'GET') === 'POST') {
        return createJsonResponse(201, {
          success: true,
          message: 'Address created successfully.',
          data: { address: { id: ADDR_NEW } }
        });
      }
      return createJsonResponse(200, {
        success: true,
        message: 'Address updated successfully.',
        data: { address: { id: ADDR_1, city: 'Jaipur' } }
      });
    });

    await createAddress(
      {
        recipientName: 'Grace Hopper',
        phone: '9876543210',
        addressLine1: '14 Computing Lane',
        addressLine2: '   ',
        city: 'Udaipur',
        state: 'Rajasthan',
        postalCode: '313001',
        country: 'India',
        isDefault: false,
        userId: 'attacker-controlled-id',
        totalAmount: '0.01'
      },
      { fetchImpl: mockFetch }
    );

    const createBody = JSON.parse(calls[0].opts.body);
    expect(calls[0].url).toBe('/api/addresses');
    expect(calls[0].opts.credentials).toBe('include');
    expect(calls[0].opts.headers['X-CSRF-Token']).toBe('csrf-addr-token');
    expect(createBody.userId).toBeUndefined();
    expect(createBody.totalAmount).toBeUndefined();
    expect(createBody.addressLine2).toBeNull(); // blank optional → null
    expect(Object.keys(createBody).sort()).toEqual([
      'addressLine1',
      'addressLine2',
      'city',
      'country',
      'isDefault',
      'phone',
      'postalCode',
      'recipientName',
      'state'
    ]);

    await updateAddress(ADDR_1, { city: 'Jaipur' }, { fetchImpl: mockFetch });
    expect(calls[1].url).toBe(`/api/addresses/${ADDR_1}`);
    expect(calls[1].opts.method).toBe('PATCH');
    expect(Object.keys(JSON.parse(calls[1].opts.body))).toEqual(['city']);

    const listFetch = vi.fn(async () =>
      createJsonResponse(200, {
        success: true,
        data: { addresses: buildSampleAddresses() }
      })
    );
    const addresses = await fetchAddresses({ fetchImpl: listFetch });
    expect(addresses).toHaveLength(2);
    expect(addresses[0].id).toBe(ADDR_1);
    expect(addresses[0].userId).toBeUndefined();
  });

});

// ---------------------------------------------------------------------------
// Page flows
// ---------------------------------------------------------------------------

describe('Checkout Page — Rendering, Validation & Placement Flows', () => {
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
        href: 'http://localhost:3000/pages/checkout.html',
        origin: 'http://localhost:3000',
        pathname: '/pages/checkout.html',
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
    mountCheckoutPageSkeletonDom(fakeDoc);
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

  it('loads checkout with saved addresses, server-validated totals, and places a real COD order', async () => {
    const server = createCheckoutServer();
    globalThis.fetch = server.fetch;

    await initCheckoutPage({ fetchImpl: server.fetch });

    // Saved address cards with selected + default indicators
    const addrContainer = fakeDoc.getElementById('checkout-addresses-container');
    expect(addrContainer.children.length).toBe(2);
    const selectedCards = addrContainer.findAll(
      (el) => el.getAttribute('data-selected') === 'true'
    );
    expect(selectedCards).toHaveLength(1);
    expect(selectedCards[0].getAttribute('aria-current')).toBe('true');
    expect(addrContainer.textContent).toContain('Selected');
    expect(addrContainer.textContent).toContain('Default');
    expect(addrContainer.textContent).toContain('Ada Lovelace');

    // Header marks checkout as the active page
    expect(
      fakeDoc.getElementById('header-cart-link').getAttribute('aria-current')
    ).toBe('page');

    // Order items rendered from cart
    expect(fakeDoc.getElementById('checkout-items-container').children.length).toBe(2);

    // Authoritative summary comes from POST /api/checkout/validate
    expect(fakeDoc.getElementById('checkout-summary-total').textContent).toBe(
      '$285.00'
    );
    expect(fakeDoc.getElementById('checkout-summary-shipping').textContent).toBe(
      '$0.00'
    );
    const codRadio = fakeDoc.getElementById('checkout-payment-cod');
    expect(codRadio.checked).toBe(true);
    expect(codRadio.disabled).toBe(true); // COD only — no online payments

    const placeBtn = fakeDoc.getElementById('checkout-place-order-btn');
    expect(placeBtn.disabled).toBe(false);

    // No confirmation may exist before the backend confirms an order
    expect(
      fakeDoc.getElementById('checkout-confirmation-container').classList.contains(
        'hidden'
      )
    ).toBe(true);

    await placeBtn.dispatchEvent('click');

    // Exactly one POST /api/checkout with the strict backend schema
    expect(server.checkoutRequests).toHaveLength(1);
    const req = server.checkoutRequests[0];
    expect(Object.keys(req.body).sort()).toEqual([
      'addressId',
      'idempotencyKey',
      'paymentMethod'
    ]);
    expect(req.body.addressId).toBe(ADDR_1);
    expect(req.body.paymentMethod).toBe('COD');
    expect(req.body.idempotencyKey).toMatch(/^[A-Za-z0-9:._-]{8,128}$/);
    expect(req.headers['X-Idempotency-Key']).toBe(req.body.idempotencyKey);

    // Cookie auth + CSRF: token hydrated from GET /api/auth/me (backend
    // contract) and attached to every checkout mutation
    const meCall = server.calls.find((c) => c.url === '/api/auth/me');
    expect(meCall).toBeTruthy();
    expect(meCall.opts.credentials).toBe('include');
    const validateCalls = server.calls.filter(
      (c) => c.url === '/api/checkout/validate'
    );
    expect(validateCalls.length).toBeGreaterThanOrEqual(1); // load + pre-placement
    for (const call of validateCalls) {
      expect(call.opts.credentials).toBe('include');
      expect(call.opts.headers['X-CSRF-Token']).toBe('csrf-checkout-token');
    }
    const checkoutCall = server.calls.find(
      (c) => c.url === '/api/checkout' && c.method === 'POST'
    );
    expect(checkoutCall.opts.credentials).toBe('include');
    expect(checkoutCall.opts.headers['X-CSRF-Token']).toBe('csrf-checkout-token');

    // Real confirmation view backed by the created order
    const confirmEl = fakeDoc.getElementById('checkout-confirmation-container');
    expect(confirmEl.classList.contains('hidden')).toBe(false);
    expect(fakeDoc.getElementById('checkout-workspace').classList.contains('hidden')).toBe(
      true
    );
    expect(fakeDoc.getElementById('checkout-confirmation-order-id').textContent).toBe(
      ORDER_ID
    );
    expect(
      fakeDoc.getElementById('checkout-confirmation-order-number').textContent
    ).toBe(ORDER_NUMBER);
    expect(
      fakeDoc.getElementById('checkout-confirmation-order-status').textContent
    ).toBe('PENDING');
    expect(fakeDoc.getElementById('checkout-confirmation-payment').textContent).toBe(
      'COD · PENDING'
    );
    expect(fakeDoc.getElementById('checkout-confirmation-total').textContent).toBe(
      '$285.00'
    );
    // Address snapshot rendered from the order, not from client state
    expect(confirmEl.textContent).toContain('Ada Lovelace');
    expect(confirmEl.textContent).toContain('12 Lal Bazaar Street');
    expect(confirmEl.textContent).toContain('Udaipur');
    expect(
      fakeDoc.getElementById('checkout-order-history-link').getAttribute('href')
    ).toBe('/pages/orders.html');
    expect(
      fakeDoc.getElementById('checkout-continue-shopping-link').getAttribute('href')
    ).toBe('/pages/products.html');

    // Cart cleared only by the backend; header count synced from the server
    expect(getStorefrontCounts().cartItemCount).toBe(0);

    // Zero browser token storage
    expect(globalThis.window.localStorage.setItem).not.toHaveBeenCalled();
    expect(globalThis.window.sessionStorage.setItem).not.toHaveBeenCalled();
  });

  it('prevents duplicate submission while a placement is in flight', async () => {
    const server = createCheckoutServer();
    globalThis.fetch = server.fetch;

    await initCheckoutPage({ fetchImpl: server.fetch });

    const placeBtn = fakeDoc.getElementById('checkout-place-order-btn');
    // Two synchronous clicks before the first attempt resolves
    const first = placeBtn.dispatchEvent('click');
    const second = placeBtn.dispatchEvent('click');
    await Promise.all([first, second]);

    expect(server.checkoutRequests).toHaveLength(1);
    const validateCalls = server.calls.filter(
      (c) => c.url === '/api/checkout/validate'
    );
    // One validation for page load + exactly one for the single placement attempt
    expect(validateCalls).toHaveLength(2);
    await vi.waitFor(() =>
      expect(
        fakeDoc.getElementById('checkout-confirmation-container').classList.contains(
          'hidden'
        )
      ).toBe(false)
    );
  });

  it('handles an unknown network outcome without claiming failure and retries with the same idempotency key', async () => {
    let placeAttempt = 0;
    const server = createCheckoutServer({
      placeImpl: async () => {
        placeAttempt += 1;
        if (placeAttempt === 1) {
          throw new TypeError('fetch failed');
        }
        return createJsonResponse(201, {
          success: true,
          message: 'Order placed successfully.',
          data: { order: buildConfirmedOrder(), idempotentReplay: false }
        });
      }
    });
    globalThis.fetch = server.fetch;

    await initCheckoutPage({ fetchImpl: server.fetch });
    await fakeDoc.getElementById('checkout-place-order-btn').dispatchEvent('click');

    // Unknown outcome: recovery offered, no fake failure, no fake confirmation
    const recovery = fakeDoc.getElementById('checkout-recovery-container');
    expect(recovery.classList.contains('hidden')).toBe(false);
    expect(recovery.textContent).toContain('Order Status Is Unknown');
    expect(
      fakeDoc.getElementById('checkout-confirmation-container').classList.contains(
        'hidden'
      )
    ).toBe(true);
    expect(
      fakeDoc.getElementById('checkout-state-mount').classList.contains('hidden')
    ).toBe(true);
    const blocker = fakeDoc.getElementById('checkout-place-order-blocker');
    expect(blocker.textContent).toContain('unknown');
    expect(fakeDoc.getElementById('checkout-place-order-btn').disabled).toBe(true);
    expect(server.checkoutRequests).toHaveLength(1);

    // Check order status → no order exists yet, cart intact → safe to retry
    await fakeDoc.getElementById('checkout-check-order-btn').dispatchEvent('click');
    expect(
      fakeDoc.getElementById('checkout-place-order-btn').disabled
    ).toBe(false);

    // Retry reuses the SAME idempotency key for the same unresolved attempt
    await fakeDoc.getElementById('checkout-place-order-btn').dispatchEvent('click');
    expect(server.checkoutRequests).toHaveLength(2);
    expect(server.checkoutRequests[1].body.idempotencyKey).toBe(
      server.checkoutRequests[0].body.idempotencyKey
    );
    expect(server.checkoutRequests[1].headers['X-Idempotency-Key']).toBe(
      server.checkoutRequests[0].headers['X-Idempotency-Key']
    );
    expect(
      fakeDoc.getElementById('checkout-confirmation-container').classList.contains(
        'hidden'
      )
    ).toBe(false);
    expect(fakeDoc.getElementById('checkout-confirmation-order-id').textContent).toBe(
      ORDER_ID
    );
  });

  it('recovers an order created during an unknown outcome via order history', async () => {
    const order = buildConfirmedOrder();
    const server = createCheckoutServer({
      orders: [order],
      placeImpl: async (url, opts, api) => {
        // Server actually created the order and cleared the cart,
        // but the response never reached the client.
        api.state.cart = buildEmptyCart();
        throw new TypeError('fetch failed');
      }
    });
    globalThis.fetch = server.fetch;

    await initCheckoutPage({ fetchImpl: server.fetch });
    await fakeDoc.getElementById('checkout-place-order-btn').dispatchEvent('click');

    expect(
      fakeDoc.getElementById('checkout-recovery-container').classList.contains(
        'hidden'
      )
    ).toBe(false);

    await fakeDoc.getElementById('checkout-check-order-btn').dispatchEvent('click');

    // Real order found via GET /api/orders + GET /api/orders/:orderId
    expect(
      fakeDoc.getElementById('checkout-confirmation-container').classList.contains(
        'hidden'
      )
    ).toBe(false);
    expect(fakeDoc.getElementById('checkout-confirmation-order-id').textContent).toBe(
      ORDER_ID
    );
    expect(
      fakeDoc.getElementById('checkout-confirmation-order-number').textContent
    ).toBe(ORDER_NUMBER);
    expect(
      fakeDoc.getElementById('checkout-recovery-container').classList.contains(
        'hidden'
      )
    ).toBe(true);
  });

  it('blocks placement and surfaces server issues when validation reports price/stock changes', async () => {
    const server = createCheckoutServer({
      validateImpl: async () =>
        createJsonResponse(409, {
          success: false,
          message: 'Prices or availability changed. Please review your checkout.',
          requestId: 'req-price-change',
          details: {
            checkoutReady: false,
            issues: [
              {
                type: 'PRICE_CHANGED',
                message:
                  'Price of Atelier Merino Throw changed from $110.00 to $120.00.'
              },
              {
                type: 'INSUFFICIENT_STOCK',
                message: 'Only 1 unit of Hand-Glazed Ceramic Carafe remains.'
              }
            ],
            items: buildValidation(buildSampleAddresses()[0]).items,
            summary: {
              itemCount: 2,
              totalQuantity: 3,
              subtotal: '300.00',
              discountAmount: '0.00',
              shippingAmount: '0.00',
              totalAmount: '300.00',
              paymentMethod: 'COD'
            }
          }
        })
    });
    globalThis.fetch = server.fetch;

    await initCheckoutPage({ fetchImpl: server.fetch });

    const notices = fakeDoc.getElementById('checkout-notices-region');
    expect(notices.classList.contains('hidden')).toBe(false);
    expect(notices.textContent).toContain(
      'Price of Atelier Merino Throw changed from $110.00 to $120.00.'
    );
    expect(notices.textContent).toContain(
      'Only 1 unit of Hand-Glazed Ceramic Carafe remains.'
    );

    // Server-provided summary only — never client math
    expect(fakeDoc.getElementById('checkout-summary-total').textContent).toBe(
      '$300.00'
    );

    const placeBtn = fakeDoc.getElementById('checkout-place-order-btn');
    expect(placeBtn.disabled).toBe(true);
    expect(placeBtn.getAttribute('aria-disabled')).toBe('true');
    const blocker = fakeDoc.getElementById('checkout-place-order-blocker');
    expect(blocker.textContent).toContain(
      'Review the price or availability changes above'
    );

    // No order placement attempt while blocked
    expect(server.checkoutRequests).toHaveLength(0);
  });

  it('shows the empty address state and disables ordering until an address is saved', async () => {
    const server = createCheckoutServer({ addresses: [] });
    globalThis.fetch = server.fetch;

    await initCheckoutPage({ fetchImpl: server.fetch });

    const addrContainer = fakeDoc.getElementById('checkout-addresses-container');
    expect(addrContainer.textContent).toContain('No delivery addresses saved yet');
    expect(addrContainer.textContent).toContain('saved on your own account');

    expect(fakeDoc.getElementById('checkout-place-order-btn').disabled).toBe(true);
    expect(fakeDoc.getElementById('checkout-place-order-blocker').textContent).toContain(
      'Add a delivery address'
    );

    // No validation or placement is attempted without an address
    expect(
      server.calls.filter((c) => c.url === '/api/checkout/validate')
    ).toHaveLength(0);
    expect(server.checkoutRequests).toHaveLength(0);
  });

  it('rejects invalid address form input client-side and creates valid addresses via POST /api/addresses', async () => {
    const server = createCheckoutServer();
    globalThis.fetch = server.fetch;

    await initCheckoutPage({ fetchImpl: server.fetch });

    await fakeDoc.getElementById('checkout-add-address-btn').dispatchEvent('click');
    const form = fakeDoc.getElementById('checkout-address-form');
    expect(form).toBeTruthy();
    expect(form.getAttribute('aria-label')).toBe('Add delivery address');

    // 1. Invalid input → field errors, zero API calls
    await form.dispatchEvent('submit');
    expect(
      fakeDoc.getElementById('checkout-address-recipientName-error').textContent
    ).toContain('Recipient name must be 2 to 150 characters.');
    expect(
      fakeDoc.getElementById('checkout-address-recipientName').getAttribute(
        'aria-invalid'
      )
    ).toBe('true');
    expect(
      server.calls.filter((c) => c.url === '/api/addresses' && c.method === 'POST')
    ).toHaveLength(0);

    // 2. Valid input → POST /api/addresses with only backend-allowed fields
    const fill = (id, value) => {
      fakeDoc.getElementById(id).value = value;
    };
    fill('checkout-address-recipientName', 'Grace Hopper');
    fill('checkout-address-phone', '9876543210');
    fill('checkout-address-addressLine1', '14 Computing Lane');
    fill('checkout-address-addressLine2', '');
    fill('checkout-address-city', 'Udaipur');
    fill('checkout-address-state', 'Rajasthan');
    fill('checkout-address-postalCode', '313001');
    fill('checkout-address-country', 'India');
    await form.dispatchEvent('submit');

    await vi.waitFor(() => {
      const posts = server.calls.filter(
        (c) => c.url === '/api/addresses' && c.method === 'POST'
      );
      expect(posts).toHaveLength(1);
    });
    const post = server.calls.find(
      (c) => c.url === '/api/addresses' && c.method === 'POST'
    );
    const body = JSON.parse(post.opts.body);
    expect(body.userId).toBeUndefined();
    expect(body.recipientName).toBe('Grace Hopper');
    expect(body.addressLine2).toBeNull();
    expect(post.opts.credentials).toBe('include');
    expect(post.opts.headers['X-CSRF-Token']).toBe('csrf-checkout-token');

    // Form closes, the new address is selected, and server validation reruns
    await vi.waitFor(() => {
      expect(fakeDoc.getElementById('checkout-address-form')).toBeNull();
      const validateCalls = server.calls.filter(
        (c) => c.url === '/api/checkout/validate'
      );
      const lastBody = JSON.parse(validateCalls[validateCalls.length - 1].opts.body);
      expect(lastBody.addressId).toBe(ADDR_NEW);
      expect(
        fakeDoc.getElementById('checkout-addresses-container').children.length
      ).toBe(3);
    });
    expect(fakeDoc.getElementById('checkout-place-order-btn').disabled).toBe(false);
  });

  it('deletes an owned address through the confirm dialog and revalidates the fallback selection', async () => {
    const server = createCheckoutServer();
    globalThis.fetch = server.fetch;

    await initCheckoutPage({ fetchImpl: server.fetch });
    expect(
      fakeDoc.getElementById('checkout-addresses-container').children.length
    ).toBe(2);

    const deleteBtns = fakeDoc
      .getElementById('checkout-addresses-container')
      .findAll((el) => el.getAttribute('data-action') === 'delete-address');
    const deletePromise = deleteBtns[0].dispatchEvent('click');

    const confirmBtn = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'confirm'
    )[0];
    expect(confirmBtn).toBeTruthy();
    await confirmBtn.dispatchEvent('click');
    await deletePromise;

    expect(
      server.calls.some(
        (c) => c.method === 'DELETE' && c.url === `/api/addresses/${ADDR_1}`
      )
    ).toBe(true);
    await vi.waitFor(() => {
      expect(
        fakeDoc.getElementById('checkout-addresses-container').children.length
      ).toBe(1);
    });

    // Selection falls back to the remaining owned address and revalidates
    await vi.waitFor(() => {
      const validateCalls = server.calls.filter(
        (c) => c.url === '/api/checkout/validate'
      );
      const lastBody = JSON.parse(validateCalls[validateCalls.length - 1].opts.body);
      expect(lastBody.addressId).toBe(ADDR_2);
    });
    expect(fakeDoc.getElementById('checkout-place-order-btn').disabled).toBe(false);
  });

  it('switches the selected address and revalidates against the server', async () => {
    const server = createCheckoutServer();
    globalThis.fetch = server.fetch;

    await initCheckoutPage({ fetchImpl: server.fetch });

    const radios = fakeDoc
      .getElementById('checkout-addresses-container')
      .findAll(
        (el) => el.tagName === 'INPUT' && el.getAttribute('type') === 'radio'
      );
    expect(radios).toHaveLength(2);

    await radios[1].dispatchEvent('change');

    await vi.waitFor(() => {
      const validateCalls = server.calls.filter(
        (c) => c.url === '/api/checkout/validate'
      );
      expect(validateCalls.length).toBe(2);
      const lastBody = JSON.parse(validateCalls[1].opts.body);
      expect(lastBody.addressId).toBe(ADDR_2);
      expect(lastBody.paymentMethod).toBe('COD');
    });
    await vi.waitFor(() =>
      expect(fakeDoc.getElementById('checkout-place-order-btn').disabled).toBe(false)
    );

    const cards = fakeDoc
      .getElementById('checkout-addresses-container')
      .findAll((el) => el.classList.contains('checkout-address-card'));
    expect(cards[0].getAttribute('data-selected')).toBe('false');
    expect(cards[1].getAttribute('data-selected')).toBe('true');
  });

  it('blocks checkout when the selected address is rejected by the server (ownership check)', async () => {
    const server = createCheckoutServer({
      validateImpl: async () =>
        createJsonResponse(404, {
          success: false,
          message: 'Delivery address not found for this customer.',
          requestId: 'req-foreign-address'
        })
    });
    globalThis.fetch = server.fetch;

    await initCheckoutPage({ fetchImpl: server.fetch });

    const notices = fakeDoc.getElementById('checkout-notices-region');
    expect(notices.textContent).toContain(
      'Delivery address not found for this customer.'
    );
    expect(fakeDoc.getElementById('checkout-place-order-btn').disabled).toBe(true);
    expect(server.checkoutRequests).toHaveLength(0);

    // Stale selection was refreshed from the customer's own address list
    await vi.waitFor(() => {
      const validateCalls = server.calls.filter(
        (c) => c.url === '/api/checkout/validate'
      );
      expect(validateCalls.length).toBeGreaterThanOrEqual(1);
    });
    const addressFetches = server.calls.filter((c) => c.url === '/api/addresses');
    expect(addressFetches.length).toBeGreaterThanOrEqual(2); // initial + refresh
  });

  it('shows the empty cart state and never calls checkout APIs', async () => {
    const server = createCheckoutServer({ cart: buildEmptyCart() });
    globalThis.fetch = server.fetch;

    await initCheckoutPage({ fetchImpl: server.fetch });

    expect(
      fakeDoc.getElementById('checkout-state-mount').textContent
    ).toContain('Your Cart Is Empty');
    expect(fakeDoc.getElementById('checkout-workspace').classList.contains('hidden')).toBe(
      true
    );
    expect(
      server.calls.filter((c) => c.url === '/api/checkout/validate')
    ).toHaveLength(0);
    expect(server.checkoutRequests).toHaveLength(0);
  });

  it('gates guests behind a sign-in prompt with a working auth modal', async () => {
    const server = createCheckoutServer({ authUser: null });
    globalThis.fetch = server.fetch;

    await initCheckoutPage({ fetchImpl: server.fetch });

    expect(
      fakeDoc.getElementById('checkout-state-mount').textContent
    ).toContain('Sign In to Checkout');
    expect(fakeDoc.getElementById('checkout-workspace').classList.contains('hidden')).toBe(
      true
    );
    expect(server.calls.some((c) => c.url === '/api/cart')).toBe(false);
    expect(server.calls.some((c) => c.url === '/api/checkout/validate')).toBe(false);

    await fakeDoc.getElementById('checkout-signin-btn').dispatchEvent('click');
    const dialogs = fakeDoc.body.findAll(
      (el) => el.getAttribute('role') === 'dialog'
    );
    expect(dialogs.length).toBeGreaterThan(0);
  });

  it('recovers cleanly when the session expires during checkout load (401)', async () => {
    const server = createCheckoutServer({
      cartImpl: async () =>
        createJsonResponse(401, { success: false, message: 'Unauthorized' })
    });
    globalThis.fetch = server.fetch;

    await initCheckoutPage({ fetchImpl: server.fetch });

    expect(
      fakeDoc.getElementById('checkout-state-mount').textContent
    ).toContain('Sign In to Checkout');
    expect(server.checkoutRequests).toHaveLength(0);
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

  it('renders address cards and order items with safe textContent only (XSS)', () => {
    const xss = '<img src=x onerror=alert(1)> Ceramic Mug';

    const card = createAddressCard(
      {
        id: ADDR_1,
        recipientName: xss,
        phone: '+91 9876543210',
        addressLine1: '12 Lal Bazaar Street',
        city: 'Udaipur',
        state: 'Rajasthan',
        postalCode: '313001',
        country: 'India',
        isDefault: false
      },
      { selected: true }
    );
    expect(card.findAll((el) => el.tagName === 'IMG')).toHaveLength(0);
    expect(card.findAll((el) => el.tagName === 'SCRIPT')).toHaveLength(0);
    expect(card.textContent).toContain(xss);

    const row = createCheckoutItemRow({
      productId: 'prod-xss',
      productName: xss,
      sku: 'XSS-1',
      unitPrice: '25.00',
      quantity: 1,
      lineTotal: '25.00'
    });
    const imgs = row.findAll((el) => el.tagName === 'IMG');
    expect(imgs).toHaveLength(1); // only the legitimate product thumbnail
    const src = String(imgs[0].getAttribute('src') || '');
    expect(src.startsWith('data:') || src.startsWith('https://')).toBe(true);
    expect(row.textContent).toContain(xss);
  });
});
