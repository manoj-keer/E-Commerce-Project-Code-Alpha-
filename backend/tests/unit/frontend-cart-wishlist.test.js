import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';

import { setCsrfToken } from '../../../frontend/js/api/http-client.js';
import { openConfirmDialog } from '../../../frontend/js/components/confirm-dialog.js';
import { renderCartSkeletons } from '../../../frontend/js/components/states.js';
import { clearAuthSession } from '../../../frontend/js/services/auth.service.js';
import {
  clearCart,
  clearWishlist,
  fetchCart,
  fetchWishlist,
  getStorefrontCounts,
  moveWishlistItemToCart,
  removeCartItem,
  removeProductFromWishlist,
  resetStorefrontCounts,
  updateCartItemQuantity
} from '../../../frontend/js/services/cart-wishlist.service.js';
import {
  createCartItemRow,
  describeCartItemAvailability,
  initCartPage,
  renderCartNotices,
  renderCartSummary,
  renderCartView
} from '../../../frontend/js/pages/cart.page.js';
import {
  createWishlistCard,
  describeWishlistItemAvailability,
  initWishlistPage,
  renderWishlistView
} from '../../../frontend/js/pages/wishlist.page.js';

/**
 * Lightweight standards-aligned DOM harness matching `frontend-storefront.test.js`
 * so Vanilla ES6+ page controllers can be tested deterministically inside Vitest.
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

function buildSampleCart(overrides = {}) {
  return {
    items: [
      {
        id: 'ci-1',
        productId: 'prod-1',
        productName: 'Atelier Merino Throw',
        productSlug: 'atelier-merino-throw',
        sku: 'ATH-001',
        primaryImageUrl: 'https://res.cloudinary.com/demo/image/upload/throw.jpg',
        unitPrice: '120.00',
        addedUnitPrice: '110.00',
        priceChanged: true,
        priceChangeNotice: 'Price updated from $110.00 to $120.00.',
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
    hasPriceChanges: true,
    hasUnavailableItems: false,
    checkoutReady: true,
    notices: ['Price updated from $110.00 to $120.00.'],
    ...overrides
  };
}

function buildSampleWishlist(overrides = {}) {
  return {
    items: [
      {
        id: 'wi-1',
        productId: 'prod-1',
        productName: 'Atelier Merino Throw',
        productSlug: 'atelier-merino-throw',
        sku: 'ATH-001',
        primaryImageUrl: 'https://res.cloudinary.com/demo/image/upload/throw.jpg',
        unitPrice: '120.00',
        compareAtPrice: '150.00',
        stockQuantity: 8,
        inStock: true,
        isActive: true,
        availabilityStatus: 'AVAILABLE',
        isAvailable: true
      },
      {
        id: 'wi-2',
        productId: 'prod-3',
        productName: 'Sold-Out Linen Lamp',
        productSlug: 'linen-lamp',
        sku: 'LMP-003',
        primaryImageUrl: null,
        unitPrice: '90.00',
        compareAtPrice: null,
        stockQuantity: 0,
        inStock: false,
        isActive: true,
        availabilityStatus: 'OUT_OF_STOCK',
        isAvailable: false
      },
      {
        id: 'wi-3',
        productId: 'prod-4',
        productName: 'Archived Stoneware Bowl',
        productSlug: 'stoneware-bowl',
        sku: 'BWL-004',
        primaryImageUrl: null,
        unitPrice: '38.00',
        compareAtPrice: null,
        stockQuantity: 5,
        inStock: true,
        isActive: false,
        availabilityStatus: 'INACTIVE',
        isAvailable: false
      }
    ],
    itemCount: 3,
    ...overrides
  };
}

function mountCartPageSkeletonDom(fakeDoc) {
  const ids = [
    ['header', 'site-header'],
    ['p', 'cart-page-subtitle'],
    ['button', 'cart-clear-btn'],
    ['div', 'cart-notices-region'],
    ['div', 'cart-state-mount'],
    ['div', 'cart-workspace'],
    ['div', 'cart-items-container'],
    ['aside', 'cart-summary-container'],
    ['footer', 'site-footer']
  ];
  for (const [tag, id] of ids) {
    const el = fakeDoc.createElement(tag);
    el.setAttribute('id', id);
    fakeDoc.body.appendChild(el);
  }
}

function mountWishlistPageSkeletonDom(fakeDoc) {
  const ids = [
    ['header', 'site-header'],
    ['p', 'wishlist-page-subtitle'],
    ['button', 'wishlist-clear-btn'],
    ['div', 'wishlist-state-mount'],
    ['div', 'wishlist-grid-container'],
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

describe('Customer Cart & Wishlist Frontend — Static Assets & Architecture', () => {
  const app = createApp({ env: TEST_ENV });

  it('serves /pages/cart.html with semantic landmarks and zero inline scripts/styles', async () => {
    const res = await request(app).get('/pages/cart.html');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.text).toContain('data-page="cart"');
    expect(res.text).toContain('id="site-header"');
    expect(res.text).toContain('id="main-content"');
    expect(res.text).toContain('id="cart-items-container"');
    expect(res.text).toContain('id="cart-summary-container"');
    expect(res.text).toContain('id="cart-clear-btn"');
    expect(res.text).toContain('<script type="module" src="/js/main.js"></script>');
    expect(res.text).not.toMatch(/\sstyle="/i);
    expect(res.text).not.toMatch(/<script(?![^>]*src=)/i);
  });

  it('serves /pages/wishlist.html with semantic landmarks and zero inline scripts/styles', async () => {
    const res = await request(app).get('/pages/wishlist.html');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.text).toContain('data-page="wishlist"');
    expect(res.text).toContain('id="site-header"');
    expect(res.text).toContain('id="main-content"');
    expect(res.text).toContain('id="wishlist-grid-container"');
    expect(res.text).toContain('id="wishlist-clear-btn"');
    expect(res.text).toContain('<script type="module" src="/js/main.js"></script>');
    expect(res.text).not.toMatch(/\sstyle="/i);
    expect(res.text).not.toMatch(/<script(?![^>]*src=)/i);
  });

  it('serves cart-wishlist.css and responsive.css with desktop, tablet, and mobile breakpoints', async () => {
    const [pageCss, respCss] = await Promise.all([
      request(app).get('/css/pages/cart-wishlist.css'),
      request(app).get('/css/responsive.css')
    ]);

    expect(pageCss.status).toBe(200);
    expect(pageCss.text).toContain('.cart-layout');
    expect(pageCss.text).toContain('.cart-item-row');
    expect(pageCss.text).toContain('.wishlist-grid');

    expect(respCss.status).toBe(200);
    expect(respCss.text).toContain('@media (max-width: 1080px)');
    expect(respCss.text).toContain('@media (max-width: 860px)');
    expect(respCss.text).toContain('@media (max-width: 540px)');
    expect(respCss.text).toContain('.cart-layout');
    expect(respCss.text).toContain('.cart-item-row');
    expect(respCss.text).toContain('.wishlist-grid');
  });
});

describe('Customer Cart & Wishlist Frontend — Services, CSRF & Interactive Flows', () => {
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
        href: 'http://localhost:3000/pages/cart.html',
        origin: 'http://localhost:3000',
        pathname: '/pages/cart.html',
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

  it('bootstraps canonical /api/auth/csrf token and sends X-CSRF-Token + credentials on cart & wishlist mutations', async () => {
    const calls = [];
    const mockFetch = vi.fn(async (url, opts = {}) => {
      calls.push({ url, method: opts.method || 'GET', opts });
      if (url === '/api/auth/csrf') {
        return createJsonResponse(200, {
          success: true,
          data: { csrfToken: 'csrf-live-token-123' }
        });
      }
      if (url === '/api/cart/items/ci-1' && opts.method === 'PATCH') {
        return createJsonResponse(200, {
          success: true,
          message: 'Cart item quantity updated.',
          data: {
            cart: buildSampleCart({ totalQuantity: 4, subtotal: '405.00' })
          }
        });
      }
      if (url === '/api/cart/items/ci-1' && opts.method === 'DELETE') {
        return createJsonResponse(200, {
          success: true,
          message: 'Item removed from cart.',
          data: {
            cart: buildSampleCart({ items: [], itemCount: 0, totalQuantity: 0, subtotal: '0.00' })
          }
        });
      }
      if (url === '/api/wishlist/items/prod-1' && opts.method === 'DELETE') {
        return createJsonResponse(200, {
          success: true,
          message: 'Item removed from wishlist.',
          data: {
            wishlist: buildSampleWishlist({ items: [], itemCount: 0 })
          }
        });
      }
      return createJsonResponse(404, { success: false, message: 'Not found' });
    });

    const patchResult = await updateCartItemQuantity(
      { itemId: 'ci-1', quantity: 3 },
      { fetchImpl: mockFetch }
    );
    expect(patchResult.cart.totalQuantity).toBe(4);
    expect(getStorefrontCounts().cartItemCount).toBe(4);

    // First call must bootstrap CSRF via canonical GET /api/auth/csrf
    expect(calls[0].url).toBe('/api/auth/csrf');
    expect(calls[0].opts.credentials).toBe('include');

    // PATCH call must include X-CSRF-Token and credentials: 'include'
    expect(calls[1].url).toBe('/api/cart/items/ci-1');
    expect(calls[1].method).toBe('PATCH');
    expect(calls[1].opts.credentials).toBe('include');
    expect(calls[1].opts.headers['X-CSRF-Token']).toBe('csrf-live-token-123');

    await removeCartItem({ itemId: 'ci-1' }, { fetchImpl: mockFetch });
    expect(getStorefrontCounts().cartItemCount).toBe(0);

    await removeProductFromWishlist({ productId: 'prod-1' }, { fetchImpl: mockFetch });
    expect(getStorefrontCounts().wishlistItemCount).toBe(0);

    // Zero browser token storage enforced
    expect(globalThis.window.localStorage.setItem).not.toHaveBeenCalled();
    expect(globalThis.window.sessionStorage.setItem).not.toHaveBeenCalled();
  });

  it('does not remove wishlist item when moveWishlistItemToCart fails on POST /api/cart/items', async () => {
    setCsrfToken('csrf-ok');
    const calledUrls = [];
    const mockFetch = vi.fn(async (url, opts = {}) => {
      calledUrls.push(`${opts.method || 'GET'} ${url}`);
      if (url === '/api/cart/items' && opts.method === 'POST') {
        return createJsonResponse(409, {
          success: false,
          message: 'Product is out of stock.'
        });
      }
      return createJsonResponse(200, { success: true, data: {} });
    });

    await expect(
      moveWishlistItemToCart({ productId: 'prod-1', quantity: 1 }, { fetchImpl: mockFetch })
    ).rejects.toThrow('Product is out of stock.');

    expect(calledUrls).toEqual(['POST /api/cart/items']);
  });

  it('renders cart items, price-change notices, authoritative totals, and disables checkout for unavailable items', () => {
    const itemsContainer = fakeDoc.createElement('div');
    const summaryContainer = fakeDoc.createElement('aside');
    const noticesContainer = fakeDoc.createElement('div');
    const clearBtn = fakeDoc.createElement('button');
    const subtitleEl = fakeDoc.createElement('p');
    const workspaceEl = fakeDoc.createElement('div');
    const stateMountEl = fakeDoc.createElement('div');
    fakeDoc.body.append(
      workspaceEl,
      stateMountEl,
      itemsContainer,
      summaryContainer,
      noticesContainer,
      clearBtn,
      subtitleEl
    );

    // 1. Checkout-ready cart with price change notice
    const readyCart = buildSampleCart();
    renderCartView({
      workspaceEl,
      stateMountEl,
      itemsContainer,
      summaryContainer,
      noticesContainer,
      clearBtn,
      subtitleEl,
      cart: readyCart,
      handlers: { inFlightIds: new Set() }
    });

    expect(itemsContainer.children.length).toBe(2);
    expect(noticesContainer.classList.contains('hidden')).toBe(false);
    expect(noticesContainer.textContent).toContain('Price updated from $110.00 to $120.00.');
    expect(summaryContainer.textContent).toContain('$285.00');
    const checkoutCta = fakeDoc.getElementById('cart-checkout-cta');
    expect(checkoutCta.tagName).toBe('A');
    expect(checkoutCta.getAttribute('href')).toBe('/pages/checkout.html');
    expect(clearBtn.classList.contains('hidden')).toBe(false);

    // 2. Cart with unavailable / insufficient stock disables checkout
    const blockedCart = buildSampleCart({
      items: [
        {
          id: 'ci-unavail',
          productId: 'prod-9',
          productName: 'Discontinued Vase',
          productSlug: 'discontinued-vase',
          sku: 'VAS-009',
          primaryImageUrl: null,
          unitPrice: '50.00',
          addedUnitPrice: '50.00',
          priceChanged: false,
          quantity: 1,
          lineTotal: '50.00',
          stockQuantity: 0,
          isActive: false,
          availabilityStatus: 'INACTIVE',
          isAvailable: false
        }
      ],
      itemCount: 1,
      totalQuantity: 1,
      subtotal: '50.00',
      availableSubtotal: '0.00',
      hasUnavailableItems: true,
      checkoutReady: false,
      notices: ['Discontinued Vase is no longer available.']
    });

    renderCartView({
      workspaceEl,
      stateMountEl,
      itemsContainer,
      summaryContainer,
      noticesContainer,
      clearBtn,
      subtitleEl,
      cart: blockedCart,
      handlers: { inFlightIds: new Set() }
    });

    const disabledCta = fakeDoc.getElementById('cart-checkout-cta');
    expect(disabledCta.tagName).toBe('BUTTON');
    expect(disabledCta.disabled).toBe(true);
    expect(summaryContainer.textContent).toContain('Resolve unavailable or over-stock items');

    // 3. Empty cart renders empty state & hides Clear Cart
    renderCartView({
      workspaceEl,
      stateMountEl,
      itemsContainer,
      summaryContainer,
      noticesContainer,
      clearBtn,
      subtitleEl,
      cart: { items: [], itemCount: 0, totalQuantity: 0, subtotal: '0.00', notices: [] },
      handlers: { inFlightIds: new Set() }
    });

    expect(workspaceEl.classList.contains('hidden')).toBe(true);
    expect(stateMountEl.classList.contains('hidden')).toBe(false);
    expect(stateMountEl.textContent).toContain('Your Shopping Cart Is Empty');
    expect(clearBtn.classList.contains('hidden')).toBe(true);
  });

  it('escapes XSS payloads in cart and wishlist product names safely via textContent', () => {
    const xssName = '<img src=x onerror=alert(1)> Ceramic Mug';
    const cartRow = createCartItemRow(
      {
        id: 'ci-xss',
        productId: 'p-xss',
        productName: xssName,
        productSlug: 'ceramic-mug',
        sku: 'MUG-XSS',
        primaryImageUrl: null,
        unitPrice: '25.00',
        addedUnitPrice: '25.00',
        priceChanged: false,
        quantity: 1,
        lineTotal: '25.00',
        stockQuantity: 10,
        isActive: true,
        availabilityStatus: 'AVAILABLE',
        isAvailable: true
      },
      {}
    );

    const imgs = cartRow.findAll((el) => el.tagName === 'IMG');
    expect(imgs.length).toBe(1); // Only the legitimate product thumbnail image
    expect(cartRow.textContent).toContain(xssName);

    const wishCard = createWishlistCard(
      {
        id: 'wi-xss',
        productId: 'p-xss',
        productName: xssName,
        productSlug: 'ceramic-mug',
        sku: 'MUG-XSS',
        primaryImageUrl: null,
        unitPrice: '25.00',
        compareAtPrice: null,
        stockQuantity: 5,
        inStock: true,
        isActive: true,
        availabilityStatus: 'AVAILABLE',
        isAvailable: true
      },
      {}
    );

    expect(wishCard.findAll((el) => el.tagName === 'IMG').length).toBe(1);
    expect(wishCard.textContent).toContain(xssName);
  });

  it('handles full Cart page lifecycle: load, quantity update, failed update revert, item removal, and confirm-dialog Clear Cart', async () => {
    mountCartPageSkeletonDom(fakeDoc);
    let serverCart = buildSampleCart();
    let failNextPatch = false;

    globalThis.fetch = vi.fn(async (url, opts = {}) => {
      const method = opts.method || 'GET';
      if (url === '/api/categories') {
        return createJsonResponse(200, { success: true, data: { categories: [] } });
      }
      if (url === '/api/auth/session' || url === '/api/auth/me') {
        return createJsonResponse(200, {
          success: true,
          data: {
            user: { id: 'u-1', fullName: 'Ada Lovelace', email: 'ada@example.com' },
            csrfToken: 'csrf-cart-test'
          }
        });
      }
      if (url === '/api/cart' && method === 'GET') {
        return createJsonResponse(200, { success: true, data: { cart: serverCart } });
      }
      if (url === '/api/wishlist' && method === 'GET') {
        return createJsonResponse(200, {
          success: true,
          data: { wishlist: { items: [], itemCount: 2 } }
        });
      }
      if (url === '/api/cart/items/ci-1' && method === 'PATCH') {
        if (failNextPatch) {
          return createJsonResponse(409, {
            success: false,
            message: 'Requested quantity exceeds current stock.'
          });
        }
        const body = JSON.parse(opts.body);
        serverCart = buildSampleCart({
          items: serverCart.items.map((it) =>
            it.id === 'ci-1'
              ? { ...it, quantity: body.quantity, lineTotal: (120 * body.quantity).toFixed(2) }
              : it
          ),
          totalQuantity: body.quantity + 1,
          subtotal: (120 * body.quantity + 45).toFixed(2),
          availableSubtotal: (120 * body.quantity + 45).toFixed(2)
        });
        return createJsonResponse(200, {
          success: true,
          message: 'Cart updated.',
          data: { cart: serverCart }
        });
      }
      if (url === '/api/cart/items/ci-2' && method === 'DELETE') {
        serverCart = buildSampleCart({
          items: serverCart.items.filter((it) => it.id !== 'ci-2'),
          itemCount: 1,
          totalQuantity: 3,
          subtotal: '360.00',
          availableSubtotal: '360.00'
        });
        return createJsonResponse(200, {
          success: true,
          message: 'Removed.',
          data: { cart: serverCart }
        });
      }
      if (url === '/api/cart' && method === 'DELETE') {
        serverCart = {
          items: [],
          itemCount: 0,
          totalQuantity: 0,
          subtotal: '0.00',
          availableSubtotal: '0.00',
          hasPriceChanges: false,
          hasUnavailableItems: false,
          checkoutReady: false,
          notices: []
        };
        return createJsonResponse(200, {
          success: true,
          message: 'Cart cleared.',
          data: { cart: serverCart }
        });
      }
      return createJsonResponse(404, { success: false, message: 'Unknown route' });
    });

    await initCartPage({ fetchImpl: globalThis.fetch });

    // Verify header link has aria-current="page" and live badge count
    const headerCartLink = fakeDoc.getElementById('header-cart-link');
    expect(headerCartLink.getAttribute('href')).toBe('/pages/cart.html');
    expect(headerCartLink.getAttribute('aria-current')).toBe('page');
    expect(fakeDoc.getElementById('header-cart-count').textContent).toBe('3');

    // 1. Increment quantity on ci-1 (2 -> 3)
    const incBtn = fakeDoc
      .getElementById('cart-items-container')
      .findAll((el) => el.getAttribute('data-action') === 'increment')[0];
    await incBtn.dispatchEvent('click');

    expect(fakeDoc.getElementById('cart-summary-subtotal').textContent).toBe('$405.00');
    expect(fakeDoc.getElementById('header-cart-count').textContent).toBe('4');

    // 2. Failed quantity mutation reverts UI to authoritative quantity (3) and never fakes success
    failNextPatch = true;
    const incBtnAfter = fakeDoc
      .getElementById('cart-items-container')
      .findAll((el) => el.getAttribute('data-action') === 'increment')[0];
    await incBtnAfter.dispatchEvent('click');

    const qtyInputAfterFail = fakeDoc
      .getElementById('cart-items-container')
      .findAll((el) => el.getAttribute('data-action') === 'quantity-input')[0];
    expect(qtyInputAfterFail.value).toBe('3');
    expect(fakeDoc.getElementById('cart-summary-subtotal').textContent).toBe('$405.00');
    failNextPatch = false;

    // 3. Remove ci-2
    const removeButtons = fakeDoc
      .getElementById('cart-items-container')
      .findAll((el) => el.getAttribute('data-action') === 'remove');
    await removeButtons[1].dispatchEvent('click');
    expect(fakeDoc.getElementById('cart-items-container').children.length).toBe(1);
    expect(fakeDoc.getElementById('cart-summary-subtotal').textContent).toBe('$360.00');

    // 4. Clear Cart — first cancel dialog, verify cart remains intact
    const clearBtn = fakeDoc.getElementById('cart-clear-btn');
    const clearCancelPromise = clearBtn.dispatchEvent('click');
    const cancelDialogBtn = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'cancel'
    )[0];
    expect(cancelDialogBtn).toBeTruthy();
    await cancelDialogBtn.dispatchEvent('click');
    await clearCancelPromise;
    expect(fakeDoc.getElementById('cart-items-container').children.length).toBe(1);

    // 5. Clear Cart — confirm dialog, verify empty state
    const clearConfirmPromise = clearBtn.dispatchEvent('click');
    const confirmDialogBtn = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'confirm'
    )[0];
    await confirmDialogBtn.dispatchEvent('click');
    await clearConfirmPromise;
    expect(fakeDoc.getElementById('cart-state-mount').textContent).toContain(
      'Your Shopping Cart Is Empty'
    );
    expect(fakeDoc.getElementById('header-cart-count').textContent).toBe('0');
  });

  it('handles Wishlist page lifecycle: load, unavailable items, move-to-cart, remove, and clear confirmation', async () => {
    mountWishlistPageSkeletonDom(fakeDoc);
    let serverWishlist = buildSampleWishlist();
    let cartTotal = 1;

    globalThis.fetch = vi.fn(async (url, opts = {}) => {
      const method = opts.method || 'GET';
      if (url === '/api/categories') {
        return createJsonResponse(200, { success: true, data: { categories: [] } });
      }
      if (url === '/api/auth/session' || url === '/api/auth/me') {
        return createJsonResponse(200, {
          success: true,
          data: {
            user: { id: 'u-1', fullName: 'Ada Lovelace', email: 'ada@example.com' },
            csrfToken: 'csrf-wish-test'
          }
        });
      }
      if (url === '/api/wishlist' && method === 'GET') {
        return createJsonResponse(200, {
          success: true,
          data: { wishlist: serverWishlist }
        });
      }
      if (url === '/api/cart' && method === 'GET') {
        return createJsonResponse(200, {
          success: true,
          data: { cart: { items: [], totalQuantity: cartTotal, itemCount: cartTotal } }
        });
      }
      if (url === '/api/cart/items' && method === 'POST') {
        cartTotal += 1;
        return createJsonResponse(200, {
          success: true,
          message: 'Added to cart.',
          data: { cart: { items: [], totalQuantity: cartTotal, itemCount: cartTotal } }
        });
      }
      if (url.startsWith('/api/wishlist/items/') && method === 'DELETE') {
        const productId = decodeURIComponent(url.split('/').pop());
        const remaining = serverWishlist.items.filter((i) => i.productId !== productId);
        serverWishlist = { items: remaining, itemCount: remaining.length };
        return createJsonResponse(200, {
          success: true,
          message: 'Removed from wishlist.',
          data: { wishlist: serverWishlist }
        });
      }
      if (url === '/api/wishlist' && method === 'DELETE') {
        serverWishlist = { items: [], itemCount: 0 };
        return createJsonResponse(200, {
          success: true,
          message: 'Wishlist cleared.',
          data: { wishlist: serverWishlist }
        });
      }
      return createJsonResponse(404, { success: false, message: 'Not found' });
    });

    await initWishlistPage({ fetchImpl: globalThis.fetch });

    const headerWishLink = fakeDoc.getElementById('header-wishlist-link');
    expect(headerWishLink.getAttribute('href')).toBe('/pages/wishlist.html');
    expect(headerWishLink.getAttribute('aria-current')).toBe('page');
    expect(fakeDoc.getElementById('header-wishlist-count').textContent).toBe('3');

    const grid = fakeDoc.getElementById('wishlist-grid-container');
    expect(grid.children.length).toBe(3);

    // Out-of-stock & inactive items have disabled Move to Cart buttons
    const moveBtns = grid.findAll((el) => el.getAttribute('data-action') === 'move-to-cart');
    expect(moveBtns[0].disabled).toBe(false);
    expect(moveBtns[1].disabled).toBe(true);
    expect(moveBtns[2].disabled).toBe(true);

    // Move first item to cart -> adds to cart + removes from wishlist + updates both header counts
    await moveBtns[0].dispatchEvent('click');
    expect(grid.children.length).toBe(2);
    expect(fakeDoc.getElementById('header-cart-count').textContent).toBe('2');
    expect(fakeDoc.getElementById('header-wishlist-count').textContent).toBe('2');

    // Remove second item directly
    const removeBtns = grid.findAll(
      (el) => el.getAttribute('data-action') === 'remove-wishlist'
    );
    await removeBtns[0].dispatchEvent('click');
    expect(grid.children.length).toBe(1);
    expect(fakeDoc.getElementById('header-wishlist-count').textContent).toBe('1');

    // Clear wishlist via confirmation dialog
    const clearBtn = fakeDoc.getElementById('wishlist-clear-btn');
    const clearPromise = clearBtn.dispatchEvent('click');
    const confirmBtn = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'confirm'
    )[0];
    await confirmBtn.dispatchEvent('click');
    await clearPromise;

    expect(fakeDoc.getElementById('wishlist-state-mount').textContent).toContain(
      'Your Wishlist Is Empty'
    );
    expect(fakeDoc.getElementById('header-wishlist-count').textContent).toBe('0');
  });

  it('handles unauthenticated guests, 401 session expiration, and 500 API error recovery', async () => {
    mountCartPageSkeletonDom(fakeDoc);

    // 1. Guest visitor sees Sign-In Required prompt instead of broken empty cart
    globalThis.fetch = vi.fn(async (url) => {
      if (url === '/api/categories') {
        return createJsonResponse(200, { success: true, data: { categories: [] } });
      }
      if (url === '/api/auth/session') {
        return createJsonResponse(200, {
          success: true,
          data: { authenticated: false, user: null, csrfToken: 'csrf-guest' }
        });
      }
      if (url === '/api/auth/me') {
        return createJsonResponse(401, { success: false, message: 'Unauthorized' });
      }
      return createJsonResponse(401, { success: false, message: 'Unauthorized' });
    });

    await initCartPage({ fetchImpl: globalThis.fetch });
    expect(fakeDoc.getElementById('cart-state-mount').textContent).toContain(
      'Sign In to Access Your Cart'
    );

    // 2. Server 500 error on Cart load displays recoverable error panel with Try Again button
    fakeDoc = new FakeDocument();
    globalThis.document = fakeDoc;
    mountCartPageSkeletonDom(fakeDoc);

    let cartFail = true;
    globalThis.fetch = vi.fn(async (url) => {
      if (url === '/api/categories') {
        return createJsonResponse(200, { success: true, data: { categories: [] } });
      }
      if (url === '/api/auth/session' || url === '/api/auth/me') {
        return createJsonResponse(200, {
          success: true,
          data: { user: { id: 'u-1', fullName: 'Ada' }, csrfToken: 'csrf-retry' }
        });
      }
      if (url === '/api/cart') {
        if (cartFail) {
          return createJsonResponse(500, {
            success: false,
            message: 'Database temporarily unavailable.'
          });
        }
        return createJsonResponse(200, {
          success: true,
          data: { cart: buildSampleCart() }
        });
      }
      if (url === '/api/wishlist') {
        return createJsonResponse(200, {
          success: true,
          data: { wishlist: { items: [], itemCount: 0 } }
        });
      }
      return createJsonResponse(404, { success: false, message: 'Not found' });
    });

    await initCartPage({ fetchImpl: globalThis.fetch });
    expect(fakeDoc.getElementById('cart-state-mount').textContent).toContain(
      'Unable to Load Your Cart'
    );

    // Clicking Try Again recovers cleanly
    cartFail = false;
    const retryBtn = fakeDoc
      .getElementById('cart-state-mount')
      .findAll((el) => el.tagName === 'BUTTON' && el.textContent === 'Try Again')[0];
    await retryBtn.dispatchEvent('click');
    expect(fakeDoc.getElementById('cart-items-container').children.length).toBe(2);

    // 3. 401 session expiration during mutation opens Auth Modal and resets header counts
    globalThis.fetch = vi.fn(async () =>
      createJsonResponse(401, { success: false, message: 'Session expired.' })
    );
    // Re-init with expired mutation
    fakeDoc = new FakeDocument();
    globalThis.document = fakeDoc;
    mountWishlistPageSkeletonDom(fakeDoc);

    let expireNext = false;
    globalThis.fetch = vi.fn(async (url, opts = {}) => {
      if (url === '/api/categories') {
        return createJsonResponse(200, { success: true, data: { categories: [] } });
      }
      if (url === '/api/auth/session' || url === '/api/auth/me') {
        return createJsonResponse(200, {
          success: true,
          data: { user: { id: 'u-1', fullName: 'Ada' }, csrfToken: 'csrf-exp' }
        });
      }
      if (url === '/api/wishlist' && (opts.method || 'GET') === 'GET') {
        return createJsonResponse(200, {
          success: true,
          data: { wishlist: buildSampleWishlist() }
        });
      }
      if (url === '/api/cart' && (opts.method || 'GET') === 'GET') {
        return createJsonResponse(200, {
          success: true,
          data: { cart: { items: [], totalQuantity: 1, itemCount: 1 } }
        });
      }
      if (expireNext) {
        return createJsonResponse(401, { success: false, message: 'Session expired' });
      }
      return createJsonResponse(200, { success: true, data: {} });
    });

    await initWishlistPage({ fetchImpl: globalThis.fetch });
    expireNext = true;
    const removeBtn = fakeDoc
      .getElementById('wishlist-grid-container')
      .findAll((el) => el.getAttribute('data-action') === 'remove-wishlist')[0];
    await removeBtn.dispatchEvent('click');

    expect(getStorefrontCounts()).toEqual({ cartItemCount: 0, wishlistItemCount: 0 });
    expect(fakeDoc.getElementById('wishlist-state-mount').textContent).toContain(
      'Sign In to Access Your Wishlist'
    );
    // Auth modal dialog rendered
    const dialogs = fakeDoc.body.findAll((el) => el.getAttribute('role') === 'dialog');
    expect(dialogs.length).toBeGreaterThan(0);
  });

  it('supports accessible Escape key dismissal on confirmation dialog and renders cart skeletons', async () => {
    const skelContainer = fakeDoc.createElement('div');
    renderCartSkeletons(skelContainer, 3);
    expect(skelContainer.children.length).toBe(3);

    const dialogPromise = openConfirmDialog({
      title: 'Clear Cart?',
      message: 'Are you sure?',
      confirmLabel: 'Yes',
      cancelLabel: 'No'
    });

    await fakeDoc.dispatchEvent('keydown', { key: 'Escape' });
    const resolved = await dialogPromise;
    expect(resolved).toBe(false);
    expect(
      fakeDoc.body.findAll((el) => el.getAttribute('data-dialog') === 'confirm').length
    ).toBe(0);
  });

  it('classifies cart and wishlist availability statuses accurately', () => {
    expect(
      describeCartItemAvailability({ availabilityStatus: 'INSUFFICIENT_STOCK', stockQuantity: 2, quantity: 5 }).isUnavailable
    ).toBe(true);
    expect(
      describeCartItemAvailability({ availabilityStatus: 'OUT_OF_STOCK', stockQuantity: 0, quantity: 1 }).isHardUnavailable
    ).toBe(true);
    expect(
      describeWishlistItemAvailability({ availabilityStatus: 'AVAILABLE', stockQuantity: 12, inStock: true, isActive: true }).canMoveToCart
    ).toBe(true);
    expect(
      describeWishlistItemAvailability({ availabilityStatus: 'INACTIVE', stockQuantity: 10, inStock: true, isActive: false }).canMoveToCart
    ).toBe(false);
  });

  it('links Cart Checkout CTA directly to /pages/checkout.html and traps Tab focus inside confirm dialogs', async () => {
    mountCartPageSkeletonDom(fakeDoc);
    globalThis.fetch = vi.fn(async (url) => {
      if (url === '/api/categories') {
        return createJsonResponse(200, { success: true, data: { categories: [] } });
      }
      if (url === '/api/auth/session' || url === '/api/auth/me') {
        return createJsonResponse(200, {
          success: true,
          data: { user: { id: 'u-1', fullName: 'Ada' }, csrfToken: 'csrf-checkout' }
        });
      }
      if (url === '/api/cart') {
        return createJsonResponse(200, {
          success: true,
          data: { cart: buildSampleCart() }
        });
      }
      if (url === '/api/wishlist') {
        return createJsonResponse(200, {
          success: true,
          data: { wishlist: { items: [], itemCount: 0 } }
        });
      }
      return createJsonResponse(404, { success: false, message: 'Not found' });
    });

    await initCartPage({ fetchImpl: globalThis.fetch });

    const checkoutCta = fakeDoc.getElementById('cart-checkout-cta');
    expect(checkoutCta.tagName).toBe('A');
    expect(checkoutCta.getAttribute('href')).toBe('/pages/checkout.html');

    // Verify confirm dialog opens from Clear Cart CTA and traps Tab focus
    const clearBtn = fakeDoc.getElementById('cart-clear-btn');
    clearBtn.focus();
    const clearDialogPromise = clearBtn.dispatchEvent('click');
    await Promise.resolve();

    const confirmBackdrops = fakeDoc.body.findAll(
      (el) => el.getAttribute('data-dialog') === 'confirm'
    );
    expect(confirmBackdrops).toHaveLength(1);
    const confirmPanel = confirmBackdrops[0].findAll(
      (el) => el.getAttribute('role') === 'dialog'
    )[0];
    expect(confirmPanel).toBeDefined();
    expect(confirmPanel.getAttribute('aria-modal')).toBe('true');

    // Tab wraps between last button (confirmBtn) and first focusable control (closeBtn)
    const closeBtn = confirmPanel.findAll(
      (el) => el.getAttribute('aria-label') === 'Close confirmation dialog'
    )[0];
    const cancelBtn = confirmPanel.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'cancel'
    )[0];
    const confirmBtn = confirmPanel.findAll(
      (el) => el.getAttribute('data-confirm-action') === 'confirm'
    )[0];

    confirmBtn.focus();
    const tabPrevent = vi.fn();
    await fakeDoc.dispatchEvent('keydown', { key: 'Tab', preventDefault: tabPrevent });
    expect(tabPrevent).toHaveBeenCalled();
    expect(fakeDoc.activeElement).toBe(closeBtn);

    await cancelBtn.dispatchEvent('click');
    await clearDialogPromise;
    expect(
      fakeDoc.body.findAll((el) => el.getAttribute('data-dialog') === 'confirm')
    ).toHaveLength(0);
    expect(fakeDoc.activeElement).toBe(clearBtn);
  });
});
