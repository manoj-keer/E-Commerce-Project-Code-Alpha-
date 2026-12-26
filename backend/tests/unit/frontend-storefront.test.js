import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';

import {
  ApiClientError,
  apiRequest,
  buildApiUrl,
  enforceZeroBrowserTokenStorage,
  getCsrfToken,
  setCsrfToken
} from '../../../frontend/js/api/http-client.js';
import {
  clearChildren,
  createElement,
  resolveProductImage
} from '../../../frontend/js/utils/dom.js';
import {
  debounce,
  formatCurrency,
  formatStockAvailability,
  hasValidCompareAtPrice
} from '../../../frontend/js/utils/formatters.js';
import {
  validateAuthFormInput,
  validatePriceRangeFilter,
  validatePurchaseQuantity
} from '../../../frontend/js/utils/validators.js';
import {
  fetchCatalogProducts,
  fetchCategories,
  fetchProductBySlug
} from '../../../frontend/js/services/catalog.service.js';
import {
  addProductToCart,
  addProductToWishlist,
  getStorefrontCounts,
  resetStorefrontCounts,
  syncCartAndWishlistCounts
} from '../../../frontend/js/services/cart-wishlist.service.js';
import { createProductCard } from '../../../frontend/js/components/product-card.js';
import { renderPagination } from '../../../frontend/js/components/pagination.js';
import {
  renderCategorySkeletons,
  renderEmptyState,
  renderErrorState,
  renderProductGridSkeletons
} from '../../../frontend/js/components/states.js';
import {
  initSharedLayout,
  openAuthModal
} from '../../../frontend/js/components/header-footer.js';
import {
  loadFeaturedProducts,
  loadHomepageCategories,
  loadNewArrivals
} from '../../../frontend/js/pages/home.page.js';
import {
  parseCatalogUrlState,
  syncCatalogStateToUrl
} from '../../../frontend/js/pages/catalog.page.js';
import {
  getRequestedProductSlug,
  renderProductDetailView
} from '../../../frontend/js/pages/product-detail.page.js';

/**
 * Lightweight, standards-aligned DOM simulation for running Vanilla ES6+ frontend
 * components inside Vitest (Node.js) without external DOM dependencies.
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
    this.listeners = new Map();
    this.body = new FakeElement('body', this);
    this.activeElement = this.body;
    this.title = 'CodeAlpha E-Commerce Platform';
    this.readyState = 'complete';
  }

  createElement(tag) {
    return new FakeElement(tag, this);
  }

  createTextNode(text) {
    const span = new FakeElement('#text', this);
    span.textContent = text;
    return span;
  }

  registerId(id, el) {
    if (id) {
      this.idMap.set(id, el);
    }
  }

  indexSubtree(el) {
    if (!el) return;
    if (el.id) {
      this.idMap.set(el.id, el);
    }
    if (Array.isArray(el.children)) {
      for (const c of el.children) {
        this.indexSubtree(c);
      }
    }
  }

  getElementById(id) {
    const found = this.body.findAll((node) => node.id === id);
    return found[0] || this.idMap.get(id) || null;
  }

  addEventListener(type, handler) {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, []);
    }
    this.listeners.get(type).push(handler);
  }

  removeEventListener(type, handler) {
    const list = this.listeners.get(type) || [];
    const idx = list.indexOf(handler);
    if (idx !== -1) list.splice(idx, 1);
  }

  async dispatchEvent(type, eventInit = {}) {
    const handlers = [...(this.listeners.get(type) || [])];
    for (const h of handlers) {
      await h({ type, ...eventInit });
    }
  }
}

class FakeStorage {
  constructor() {
    this.store = new Map();
  }
  getItem(k) {
    return this.store.has(k) ? this.store.get(k) : null;
  }
  setItem(k, v) {
    this.store.set(k, String(v));
  }
  removeItem(k) {
    this.store.delete(k);
  }
  clear() {
    this.store.clear();
  }
  get length() {
    return this.store.size;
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

describe('Prompt 09 — Storefront Frontend Architecture & Verification Suite', () => {
  let fakeDoc;
  let fakeLocalStorage;
  let fakeSessionStorage;

  beforeEach(() => {
    fakeDoc = new FakeDocument();
    fakeLocalStorage = new FakeStorage();
    fakeSessionStorage = new FakeStorage();

    globalThis.document = fakeDoc;
    globalThis.localStorage = fakeLocalStorage;
    globalThis.sessionStorage = fakeSessionStorage;
    globalThis.window = {
      location: {
        origin: 'http://localhost:3000',
        pathname: '/pages/products.html',
        search: '',
        assign: vi.fn()
      },
      history: {
        replaceState: vi.fn()
      },
      scrollTo: vi.fn(),
      setTimeout: globalThis.setTimeout.bind(globalThis)
    };

    setCsrfToken(null);
    resetStorefrontCounts();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ---------------------------------------------------------------------------
  // 1. Homepage Loading & HTML Static Route Verification
  // ---------------------------------------------------------------------------
  describe('1. Homepage Loading & Storefront Static HTML Routes', () => {
    const app = createApp({ env: TEST_ENV });

    it('serves GET / (Homepage) with semantic landmarks, skip-link, and zero inline scripts/styles', async () => {
      const res = await request(app).get('/');
      expect(res.status).toBe(200);
      expect(res.text).toContain('CodeAlpha E-Commerce Platform');
      expect(res.text).toContain('data-page="home"');
      expect(res.text).toContain('id="featured-categories-grid"');
      expect(res.text).toContain('id="featured-products-grid"');
      expect(res.text).toContain('id="new-arrivals-grid"');
      expect(res.text).toContain('<script type="module" src="/js/main.js"></script>');
      expect(res.text).not.toContain('style="');
    });

    it('serves GET /pages/products.html (Product Listing Page) with filter sidebar and results grid', async () => {
      const res = await request(app).get('/pages/products.html');
      expect(res.status).toBe(200);
      expect(res.text).toContain('data-page="catalog"');
      expect(res.text).toContain('id="catalog-search-input"');
      expect(res.text).toContain('id="catalog-products-grid"');
      expect(res.text).toContain('id="catalog-pagination"');
    });

    it('serves GET /pages/product.html (Product Details Page) with breadcrumb and detail mount', async () => {
      const res = await request(app).get('/pages/product.html');
      expect(res.status).toBe(200);
      expect(res.text).toContain('data-page="product-detail"');
      expect(res.text).toContain('id="product-detail-mount"');
      expect(res.text).toContain('id="related-products-grid"');
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Category API Integration
  // ---------------------------------------------------------------------------
  describe('2. Category API Integration', () => {
    it('fetches categories from GET /api/categories and renders category cards on homepage', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({
          success: true,
          data: [
            {
              id: 'cat-1',
              name: 'Precision Audio',
              slug: 'precision-audio',
              description: 'Studio headphones and DACs'
            },
            {
              id: 'cat-2',
              name: 'Mechanical Keyboards',
              slug: 'mechanical-keyboards',
              description: 'Tactile desktop instruments'
            }
          ]
        })
      });

      const container = createElement('div');
      const metricEl = createElement('span', {
        attrs: { id: 'hero-metric-categories' }
      });
      fakeDoc.body.append(metricEl, container);

      await loadHomepageCategories(container);

      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(container.children.length).toBe(2);
      expect(container.children[0].textContent).toContain('Precision Audio');
      expect(container.children[0].getAttribute('href')).toBe(
        '/pages/products.html?category=precision-audio'
      );
      expect(metricEl.textContent).toBe('2');
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Product Listing API Integration
  // ---------------------------------------------------------------------------
  describe('3. Product Listing API Integration', () => {
    it('loads featured products and new arrivals from /api/products and renders product cards', async () => {
      const sampleProducts = [
        {
          id: 'prod-101',
          name: 'Reference Monitor Headphones',
          slug: 'reference-monitor-headphones',
          sku: 'AUD-101',
          price: '249.00',
          compareAtPrice: '299.00',
          stockQuantity: 14,
          lowStockThreshold: 5,
          isFeatured: true,
          category: { name: 'Precision Audio', slug: 'precision-audio' }
        }
      ];

      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({
          success: true,
          data: sampleProducts,
          meta: {
            pagination: {
              page: 1,
              limit: 8,
              totalItems: 1,
              totalPages: 1,
              hasNextPage: false,
              hasPreviousPage: false
            }
          }
        })
      });

      const featuredGrid = createElement('div');
      const newArrivalsGrid = createElement('div');
      fakeDoc.body.append(featuredGrid, newArrivalsGrid);

      await loadFeaturedProducts(featuredGrid);
      await loadNewArrivals(newArrivalsGrid);

      expect(featuredGrid.children.length).toBe(1);
      expect(featuredGrid.children[0].textContent).toContain(
        'Reference Monitor Headphones'
      );
      expect(featuredGrid.children[0].textContent).toContain('$249.00');
      expect(featuredGrid.children[0].textContent).toContain('$299.00');
      expect(newArrivalsGrid.children.length).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------
  // 4. Product Detail Loading
  // ---------------------------------------------------------------------------
  describe('4. Product Detail Loading & Gallery Interaction', () => {
    it('extracts slug from URL query and renders full product details, stock badge, and thumbnails', async () => {
      expect(getRequestedProductSlug('?slug=studio-dac-pro')).toBe(
        'studio-dac-pro'
      );

      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({
          success: true,
          data: {
            id: 'prod-202',
            name: 'Studio DAC Pro',
            slug: 'studio-dac-pro',
            sku: 'DAC-202',
            description: 'Balanced 32-bit desktop digital-to-analog converter.',
            price: '399.50',
            compareAtPrice: null,
            stockQuantity: 3,
            lowStockThreshold: 5,
            isActive: true,
            category: { name: 'Precision Audio', slug: 'precision-audio' },
            images: [
              {
                imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/dac1.jpg',
                altText: 'Studio DAC Front'
              },
              {
                imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/dac2.jpg',
                altText: 'Studio DAC Rear Ports'
              }
            ]
          }
        })
      });

      const product = await fetchProductBySlug('studio-dac-pro');
      const mount = createElement('div');
      fakeDoc.body.appendChild(mount);

      renderProductDetailView(mount, product);

      expect(mount.textContent).toContain('Studio DAC Pro');
      expect(mount.textContent).toContain('SKU: DAC-202');
      expect(mount.textContent).toContain('$399.50');
      expect(mount.textContent).toContain('Low Stock · 3 left');

      // Verify thumbnail click updates primary image
      const primaryImg = fakeDoc.getElementById('pdp-primary-image');
      expect(primaryImg.getAttribute('src')).toContain('dac1.jpg');

      const thumbButtons = mount.findAll((el) =>
        el.className?.includes('pdp-thumb-btn')
      );
      expect(thumbButtons.length).toBe(2);

      await thumbButtons[1].dispatchEvent('click');
      expect(primaryImg.getAttribute('src')).toContain('dac2.jpg');
    });
  });

  // ---------------------------------------------------------------------------
  // 5. Search Behavior
  // ---------------------------------------------------------------------------
  describe('5. Search Behavior & Endpoint Routing', () => {
    it('routes keyword queries to /api/products/search and debounces rapid input', async () => {
      const requestedUrls = [];
      globalThis.fetch = vi.fn().mockImplementation(async (url) => {
        requestedUrls.push(url);
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          json: async () => ({
            success: true,
            data: [],
            meta: { pagination: { page: 1, totalPages: 1, totalItems: 0 } }
          })
        };
      });

      await fetchCatalogProducts({
        q: 'wireless mouse',
        category: 'peripherals',
        sort: 'price_asc',
        page: 1
      });

      expect(requestedUrls[0]).toContain('/api/products/search?');
      expect(requestedUrls[0]).toContain('q=wireless+mouse');
      expect(requestedUrls[0]).toContain('category=peripherals');
      expect(requestedUrls[0]).toContain('sort=price_asc');

      // Verify debounce utility
      vi.useFakeTimers();
      const spy = vi.fn();
      const debounced = debounce(spy, 250);
      debounced('w');
      debounced('wi');
      debounced('wir');
      expect(spy).not.toHaveBeenCalled();
      vi.advanceTimersByTime(260);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith('wir');
      vi.useRealTimers();
    });
  });

  // ---------------------------------------------------------------------------
  // 6. Filter Behavior & URL Query Synchronization
  // ---------------------------------------------------------------------------
  describe('6. Filter Behavior & URL Synchronization', () => {
    it('parses URL parameters, validates price range bounds, and syncs state back to URL', () => {
      const parsed = parseCatalogUrlState(
        '?q=keyboard&category=accessories&minPrice=50&maxPrice=200&inStock=true&sort=price_desc&page=2'
      );

      expect(parsed).toEqual({
        q: 'keyboard',
        category: 'accessories',
        minPrice: '50',
        maxPrice: '200',
        inStock: true,
        featured: false,
        sort: 'price_desc',
        page: 2,
        limit: 12
      });

      // Invalid price range (min > max) is rejected before hitting API
      const badRange = validatePriceRangeFilter('300', '100');
      expect(badRange.valid).toBe(false);
      expect(badRange.error).toContain('Minimum price cannot exceed maximum price');

      const goodRange = validatePriceRangeFilter('49.99', '199.99');
      expect(goodRange.valid).toBe(true);
      expect(goodRange.minPrice).toBe(49.99);
      expect(goodRange.maxPrice).toBe(199.99);

      syncCatalogStateToUrl(parsed);
      expect(globalThis.window.history.replaceState).toHaveBeenCalledWith(
        null,
        '',
        '/pages/products.html?q=keyboard&category=accessories&minPrice=50&maxPrice=200&inStock=true&sort=price_desc&page=2'
      );
    });
  });

  // ---------------------------------------------------------------------------
  // 7. Pagination Controls
  // ---------------------------------------------------------------------------
  describe('7. Pagination Controls', () => {
    it('renders accessible pagination buttons and invokes page change callback', async () => {
      const container = createElement('div');
      const onPageChange = vi.fn();

      renderPagination(
        container,
        {
          page: 2,
          limit: 12,
          totalItems: 36,
          totalPages: 3,
          hasNextPage: true,
          hasPreviousPage: true
        },
        onPageChange
      );

      expect(container.textContent).toContain('Page 2 of 3 · 36 items');
      const buttons = container.findAll((el) => el.tagName === 'BUTTON');
      // Prev, 1, 2, 3, Next
      expect(buttons.length).toBe(5);

      const currentBtn = buttons.find(
        (b) => b.getAttribute('aria-current') === 'page'
      );
      expect(currentBtn.textContent).toBe('2');

      // Click Next
      const nextBtn = buttons[buttons.length - 1];
      await nextBtn.dispatchEvent('click');
      expect(onPageChange).toHaveBeenCalledWith(3);
    });
  });

  // ---------------------------------------------------------------------------
  // 8. API Error Handling
  // ---------------------------------------------------------------------------
  describe('8. API Error Handling', () => {
    it('normalizes backend error envelopes into ApiClientError and renders recoverable Error State', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        headers: { get: () => 'application/json' },
        json: async () => ({
          success: false,
          error: {
            code: 'DATABASE_UNAVAILABLE',
            message: 'Catalog database temporarily unreachable.'
          }
        })
      });

      const container = createElement('div');
      await loadFeaturedProducts(container);

      expect(container.textContent).toContain('Failed to Load Featured Products');
      expect(container.textContent).toContain(
        'Catalog database temporarily unreachable.'
      );

      const retryBtn = container.findAll((el) => el.tagName === 'BUTTON')[0];
      expect(retryBtn.textContent).toBe('Try Again');
    });
  });

  // ---------------------------------------------------------------------------
  // 9. Empty States
  // ---------------------------------------------------------------------------
  describe('9. Empty States', () => {
    it('renders informative empty state when catalog returns zero products', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({
          success: true,
          data: [],
          meta: {
            pagination: {
              page: 1,
              limit: 8,
              totalItems: 0,
              totalPages: 0
            }
          }
        })
      });

      const container = createElement('div');
      await loadNewArrivals(container);

      expect(container.textContent).toContain('No Products in Catalog Yet');

      const manualContainer = createElement('div');
      const actionSpy = vi.fn();
      renderEmptyState(manualContainer, {
        title: 'No Matching Products Found',
        message: 'Try clearing your active filters.',
        actionLabel: 'Clear Filters',
        onAction: actionSpy
      });

      const actionBtn = manualContainer.findAll((el) => el.tagName === 'BUTTON')[0];
      await actionBtn.dispatchEvent('click');
      expect(actionSpy).toHaveBeenCalledTimes(1);
    });
  });

  // ---------------------------------------------------------------------------
  // 10. Loading States
  // ---------------------------------------------------------------------------
  describe('10. Loading States (Skeletons)', () => {
    it('renders accessible aria-hidden skeleton placeholders for product and category grids', () => {
      const productContainer = createElement('div');
      renderProductGridSkeletons(productContainer, 4);
      expect(productContainer.children.length).toBe(4);
      expect(productContainer.children[0].getAttribute('aria-hidden')).toBe(
        'true'
      );

      const categoryContainer = createElement('div');
      renderCategorySkeletons(categoryContainer, 3);
      expect(categoryContainer.children.length).toBe(3);
      expect(categoryContainer.children[0].getAttribute('aria-hidden')).toBe(
        'true'
      );
    });
  });

  // ---------------------------------------------------------------------------
  // 11. Safe Rendering of Untrusted Product Content (XSS Resistance)
  // ---------------------------------------------------------------------------
  describe('11. Safe Rendering of Untrusted Product Content (XSS Resistance)', () => {
    it('treats malicious HTML/script payloads as inert textContent and blocks javascript: image URLs', () => {
      const maliciousProduct = {
        id: 'xss-1',
        name: '<script>window.__pwned = true;</script><img src=x onerror=alert(1)>',
        slug: 'xss-product',
        sku: '"><svg onload=alert(2)>',
        description: '<iframe src="javascript:alert(3)"></iframe>',
        price: '99.00',
        compareAtPrice: '50.00', // Invalid compareAtPrice (< price) should be suppressed
        stockQuantity: 10,
        primaryImageUrl: 'javascript:alert(document.cookie)',
        category: {
          name: '<b>Injected Category</b>',
          slug: 'injected'
        }
      };

      const card = createProductCard(maliciousProduct);

      // Verify no script, iframe, or onerror elements were parsed into DOM children
      const scriptNodes = card.findAll(
        (el) => el.tagName === 'SCRIPT' || el.tagName === 'IFRAME' || el.tagName === 'SVG'
      );
      expect(scriptNodes.length).toBe(0);

      // Verify malicious string is preserved strictly as inert textContent
      expect(card.textContent).toContain(
        '<script>window.__pwned = true;</script>'
      );

      // Verify javascript: image URL was rejected and replaced with safe SVG data URI
      const imgNode = card.findAll((el) => el.tagName === 'IMG')[0];
      expect(imgNode.getAttribute('src')).toMatch(/^data:image\/svg\+xml;utf8,/);

      // Verify invalid compareAtPrice ($50.00 < $99.00) was NOT rendered as a fake discount
      expect(hasValidCompareAtPrice('99.00', '50.00')).toBe(false);
      expect(card.textContent).not.toContain('$50.00');
    });
  });

  // ---------------------------------------------------------------------------
  // 12. Responsive Navigation
  // ---------------------------------------------------------------------------
  describe('12. Responsive Navigation & Header Layout', () => {
    it('renders mobile drawer toggle and switches aria-expanded state on click', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({ success: true, data: [] })
      });

      const headerMount = createElement('header', {
        attrs: { id: 'site-header' }
      });
      const footerMount = createElement('footer', {
        attrs: { id: 'site-footer' }
      });
      fakeDoc.body.append(headerMount, footerMount);

      await initSharedLayout({ activePage: 'home' });

      const toggleBtn = headerMount.findAll((el) =>
        el.className?.includes('mobile-menu-toggle')
      )[0];
      const drawer = fakeDoc.getElementById('mobile-navigation-drawer');

      expect(toggleBtn).toBeDefined();
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
      expect(drawer.classList.contains('hidden')).toBe(true);

      await toggleBtn.dispatchEvent('click');
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
      expect(drawer.classList.contains('hidden')).toBe(false);

      await toggleBtn.dispatchEvent('click');
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
      expect(drawer.classList.contains('hidden')).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // 13. Keyboard Accessibility
  // ---------------------------------------------------------------------------
  describe('13. Keyboard Accessibility (Modal Dialog & Escape Handling)', () => {
    it('opens Customer Sign-In dialog with role="dialog", aria-modal="true", and closes on Escape key', async () => {
      const triggerBtn = createElement('button', { text: 'Sign In' });
      fakeDoc.body.appendChild(triggerBtn);
      triggerBtn.focus();

      openAuthModal('Please sign in to continue.');

      const dialogPanel = fakeDoc.body.findAll(
        (el) => el.getAttribute && el.getAttribute('role') === 'dialog'
      )[0];
      expect(dialogPanel).toBeDefined();
      expect(dialogPanel.getAttribute('aria-modal')).toBe('true');

      // Pressing Escape closes the modal and restores focus to triggerBtn
      await fakeDoc.dispatchEvent('keydown', { key: 'Escape' });

      const remainingDialogs = fakeDoc.body.findAll(
        (el) => el.getAttribute && el.getAttribute('role') === 'dialog'
      );
      expect(remainingDialogs.length).toBe(0);
      expect(fakeDoc.activeElement).toBe(triggerBtn);
    });
  });

  // ---------------------------------------------------------------------------
  // 14. Cart & Wishlist Action Error Handling
  // ---------------------------------------------------------------------------
  describe('14. Cart & Wishlist Action Error Handling', () => {
    it('triggers auth prompt on 401 and does not falsely increment cart count when API rejects', async () => {
      // 1st call: GET /api/auth/csrf -> returns csrfToken
      // 2nd call: POST /api/cart/items -> returns 401 AUTHENTICATION_REQUIRED
      globalThis.fetch = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          json: async () => ({
            success: true,
            data: { csrfToken: 'test-csrf-token-123' }
          })
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 401,
          headers: { get: () => 'application/json' },
          json: async () => ({
            success: false,
            error: {
              code: 'AUTHENTICATION_REQUIRED',
              message: 'Please sign in to add items to your cart.'
            }
          })
        });

      const onRequireAuth = vi.fn();
      const card = createProductCard(
        {
          id: 'prod-500',
          name: 'Mechanical Switch Tester',
          slug: 'mechanical-switch-tester',
          price: '29.00',
          stockQuantity: 8
        },
        { onRequireAuth }
      );

      const addToCartBtn = card.findAll(
        (el) => el.tagName === 'BUTTON' && el.textContent === 'Add to Cart'
      )[0];

      await addToCartBtn.dispatchEvent('click');

      expect(onRequireAuth).toHaveBeenCalledTimes(1);
      expect(getStorefrontCounts().cartItemCount).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // 15. Zero Tokens Stored in localStorage or sessionStorage
  // ---------------------------------------------------------------------------
  describe('15. Zero Tokens Stored in localStorage or sessionStorage', () => {
    it('purges any legacy token keys and never writes JWTs or CSRF secrets to Web Storage', async () => {
      fakeLocalStorage.setItem('token', 'leaked-jwt');
      fakeLocalStorage.setItem('ca_access_token', 'leaked-cookie');
      fakeSessionStorage.setItem('jwt', 'leaked-session-jwt');

      enforceZeroBrowserTokenStorage();

      expect(fakeLocalStorage.getItem('token')).toBeNull();
      expect(fakeLocalStorage.getItem('ca_access_token')).toBeNull();
      expect(fakeSessionStorage.getItem('jwt')).toBeNull();

      // Perform an authenticated CSRF-protected request and verify storage remains empty
      setCsrfToken('in-memory-csrf-token');
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: {
          get: (h) =>
            String(h).toLowerCase() === 'content-type'
              ? 'application/json'
              : null
        },
        json: async () => ({
          success: true,
          data: { itemCount: 2, items: [{ quantity: 2 }] }
        })
      });

      await addProductToCart({ productId: 'prod-999', quantity: 2 });

      expect(fakeLocalStorage.length).toBe(0);
      expect(fakeSessionStorage.length).toBe(0);
      expect(getCsrfToken()).toBe('in-memory-csrf-token');
      expect(getStorefrontCounts().cartItemCount).toBe(2);
    });
  });

  // ---------------------------------------------------------------------------
  // 16. Canonical CSRF Bootstrap Endpoint & Mutation Header Propagation
  // ---------------------------------------------------------------------------
  describe('16. Canonical CSRF Bootstrap Endpoint & State-Changing Requests', () => {
    it('bootstraps CSRF token from canonical GET /api/auth/csrf and attaches X-CSRF-Token on POST, PUT, PATCH, and DELETE', async () => {
      const fetchCalls = [];
      const mockFetch = vi.fn().mockImplementation(async (url, init = {}) => {
        fetchCalls.push({ url, init });
        if (url === '/api/auth/csrf') {
          return {
            ok: true,
            status: 200,
            headers: {
              get: (h) => {
                const key = String(h).toLowerCase();
                if (key === 'content-type') return 'application/json';
                if (key === 'x-csrf-token') return 'canonical-csrf-token-xyz';
                return null;
              }
            },
            json: async () => ({
              success: true,
              data: { csrfToken: 'canonical-csrf-token-xyz' }
            })
          };
        }

        return {
          ok: true,
          status: 200,
          headers: {
            get: (h) =>
              String(h).toLowerCase() === 'content-type'
                ? 'application/json'
                : null
          },
          json: async () => ({
            success: true,
            data: { ok: true }
          })
        };
      });

      setCsrfToken(null);

      await apiRequest('/api/addresses', {
        method: 'POST',
        body: { recipientName: 'Ada Lovelace' },
        fetchImpl: mockFetch
      });

      // First request must hit canonical /api/auth/csrf (never /api/auth/csrf-token)
      expect(fetchCalls[0].url).toBe('/api/auth/csrf');
      expect(fetchCalls[0].init.method).toBe('GET');
      expect(fetchCalls[0].init.credentials).toBe('include');

      // POST carries the bootstrapped token in X-CSRF-Token with credentials: 'include'
      expect(fetchCalls[1].url).toBe('/api/addresses');
      expect(fetchCalls[1].init.method).toBe('POST');
      expect(fetchCalls[1].init.credentials).toBe('include');
      expect(fetchCalls[1].init.headers['X-CSRF-Token']).toBe(
        'canonical-csrf-token-xyz'
      );

      // PUT, PATCH, and DELETE reuse the in-memory CSRF token without redundant bootstrap calls
      for (const method of ['PUT', 'PATCH', 'DELETE']) {
        await apiRequest('/api/addresses/11111111-1111-4111-8111-111111111111', {
          method,
          body: method === 'DELETE' ? undefined : { city: 'Seattle' },
          fetchImpl: mockFetch
        });
      }

      const mutationCalls = fetchCalls.slice(1);
      expect(mutationCalls.map((c) => c.init.method)).toEqual([
        'POST',
        'PUT',
        'PATCH',
        'DELETE'
      ]);
      for (const call of mutationCalls) {
        expect(call.init.credentials).toBe('include');
        expect(call.init.headers['X-CSRF-Token']).toBe(
          'canonical-csrf-token-xyz'
        );
      }
      // Only a single bootstrap call was needed
      expect(fetchCalls.filter((c) => c.url === '/api/auth/csrf')).toHaveLength(1);
      expect(
        fetchCalls.filter((c) => c.url.includes('/api/auth/csrf-token'))
      ).toHaveLength(0);
    });
  });

  // ---------------------------------------------------------------------------
  // 17. Prompt 19 — Responsive CSS Alignment, Google Fonts & Accessibility Focus Traps
  // ---------------------------------------------------------------------------
  describe('17. Prompt 19 — Responsive CSS Alignment, Google Fonts & Accessibility', () => {
    const app = createApp({ env: TEST_ENV });

    it('serves storefront HTML with Google Fonts preconnect, aligned CSS selectors, and removes dead api-client.js', async () => {
      for (const route of ['/', '/pages/products.html', '/pages/product.html']) {
        const res = await request(app).get(route);
        expect(res.status).toBe(200);
        expect(res.text).toContain('rel="preconnect" href="https://fonts.googleapis.com"');
        expect(res.text).toContain('rel="preconnect" href="https://fonts.gstatic.com" crossorigin');
        expect(res.text).toContain('fonts.googleapis.com/css2?family=JetBrains+Mono');
        expect(res.text).not.toMatch(/\sstyle="/i);
        expect(res.text).not.toMatch(/<style\b/i);
        expect(res.text).not.toMatch(/<script(?![^>]*src=)/i);
      }

      const cssChecks = [
        ['/css/components.css', ['.products-grid', '.product-card-media-wrap', '.modal-panel']],
        ['/css/layout.css', ['.utility-bar', '.breadcrumb-nav', '.page-section']],
        ['/css/pages/home.css', ['.hero-grid', '.hero-showcase-metrics', '.category-card-cta']],
        ['/css/pages/catalog.css', ['.filter-sidebar', '.category-filter-btn', '.sort-select']],
        ['/css/pages/product-detail.css', ['.pdp-grid', '.pdp-main-image-stage', '.pdp-thumb-btn']],
        ['/css/responsive.css', ['max-width: 860px', 'max-width: 400px', 'min-height: 44px']]
      ];

      for (const [path, tokens] of cssChecks) {
        const res = await request(app).get(path);
        expect(res.status).toBe(200);
        for (const token of tokens) {
          expect(res.text).toContain(token);
        }
      }

      const deadFileRes = await request(app).get('/js/api-client.js');
      expect(deadFileRes.status).toBe(404);
    });

    it('renders non-nested product card interactive controls with aria-pressed and async image decoding', () => {
      const card = createProductCard({
        id: 'prod-p19',
        name: 'Walnut Valet Tray',
        slug: 'walnut-valet-tray',
        price: '68.00',
        stockQuantity: 9,
        primaryImageUrl: 'https://cdn.example.com/valet.webp'
      });

      const mediaLink = card.findAll((el) => el.classList?.contains('product-card-media'))[0];
      const wishBtn = card.findAll((el) => el.classList?.contains('product-card-wishlist-btn'))[0];
      const img = card.findAll((el) => el.classList?.contains('product-card-img'))[0];

      expect(mediaLink).toBeDefined();
      expect(wishBtn).toBeDefined();
      expect(mediaLink.contains(wishBtn)).toBe(false);
      expect(wishBtn.getAttribute('aria-pressed')).toBe('false');
      expect(img.getAttribute('decoding')).toBe('async');
      expect(img.getAttribute('loading')).toBe('lazy');
    });

    it('traps Tab/Shift+Tab focus inside Auth Modal and closes mobile drawer on Escape restoring focus', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({ success: true, data: [] })
      });

      const headerMount = createElement('header', { attrs: { id: 'site-header' } });
      const footerMount = createElement('footer', { attrs: { id: 'site-footer' } });
      fakeDoc.body.append(headerMount, footerMount);

      await initSharedLayout({ activePage: 'home' });

      const toggleBtn = headerMount.findAll((el) =>
        el.className?.includes('mobile-menu-toggle')
      )[0];
      const drawer = fakeDoc.getElementById('mobile-navigation-drawer');
      toggleBtn.focus();

      await toggleBtn.dispatchEvent('click');
      expect(drawer.classList.contains('hidden')).toBe(false);
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');

      // Escape closes mobile drawer and returns focus to toggleBtn
      await fakeDoc.dispatchEvent('keydown', { key: 'Escape' });
      expect(drawer.classList.contains('hidden')).toBe(true);
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
      expect(fakeDoc.activeElement).toBe(toggleBtn);

      // Auth modal sets aria-describedby and traps Tab / Shift+Tab focus
      openAuthModal('Please sign in to save items.');
      const dialogPanel = fakeDoc.body.findAll(
        (el) => el.getAttribute && el.getAttribute('role') === 'dialog'
      )[0];
      expect(dialogPanel.getAttribute('aria-describedby')).toBe('auth-modal-note');

      const closeBtn = dialogPanel.findAll(
        (el) => el.getAttribute?.('aria-label') === 'Close authentication dialog'
      )[0];
      // Google-only sign-in: the single action link starts the backend OAuth flow
      const googleLink = dialogPanel.findAll(
        (el) => el.getAttribute?.('id') === 'auth-google-signin'
      )[0];
      expect(googleLink.getAttribute('href')).toBe('/api/auth/google/start');
      expect(dialogPanel.findAll((el) => el.getAttribute?.('type') === 'password')).toHaveLength(0);

      googleLink.focus();
      const forwardPrevent = vi.fn();
      await fakeDoc.dispatchEvent('keydown', { key: 'Tab', preventDefault: forwardPrevent });
      expect(forwardPrevent).toHaveBeenCalled();
      expect(fakeDoc.activeElement).toBe(closeBtn);

      const backwardPrevent = vi.fn();
      await fakeDoc.dispatchEvent('keydown', {
        key: 'Tab',
        shiftKey: true,
        preventDefault: backwardPrevent
      });
      expect(backwardPrevent).toHaveBeenCalled();
      expect(fakeDoc.activeElement).toBe(googleLink);

      await fakeDoc.dispatchEvent('keydown', { key: 'Escape' });
      expect(fakeDoc.activeElement).toBe(toggleBtn);
    });

    it('updates PDP gallery thumbnail aria-pressed and prioritizes main product hero image', async () => {
      const mount = createElement('div', { attrs: { id: 'product-detail-mount' } });
      fakeDoc.body.appendChild(mount);

      renderProductDetailView(mount, {
        id: 'prod-pdp-1',
        name: 'Architectural Desk Clock',
        slug: 'architectural-desk-clock',
        sku: 'ADC-01',
        price: '145.00',
        stockQuantity: 5,
        description: 'Brushed anodized desk clock.',
        images: [
          { imageUrl: 'https://cdn.example.com/clock-1.webp', altText: 'Front view' },
          { imageUrl: 'https://cdn.example.com/clock-2.webp', altText: 'Side view' }
        ]
      });

      const primaryImg = fakeDoc.getElementById('pdp-primary-image');
      expect(primaryImg.getAttribute('fetchpriority')).toBe('high');
      expect(primaryImg.getAttribute('decoding')).toBe('async');

      const thumbs = mount.findAll((el) => el.classList?.contains('pdp-thumb-btn'));
      expect(thumbs).toHaveLength(2);
      expect(thumbs[0].getAttribute('aria-pressed')).toBe('true');
      expect(thumbs[1].getAttribute('aria-pressed')).toBe('false');

      await thumbs[1].dispatchEvent('click');
      expect(thumbs[0].getAttribute('aria-pressed')).toBe('false');
      expect(thumbs[1].getAttribute('aria-pressed')).toBe('true');
      expect(primaryImg.getAttribute('src')).toBe('https://cdn.example.com/clock-2.webp');
    });
  });
});
