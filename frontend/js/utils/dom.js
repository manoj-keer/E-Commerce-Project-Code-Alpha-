/**
 * Safe DOM Construction Utilities (Zero `innerHTML` for untrusted data).
 *
 * Security Invariant:
 * - All user-controlled or API-sourced strings (product names, descriptions, SKUs,
 *   category names, search terms, error messages) MUST be inserted via `textContent`
 *   or `createElement({ text })` to structurally prevent DOM-based XSS.
 */

/**
 * Creates a DOM element with safe attributes, textContent, and child nodes.
 *
 * @param {string} tagName
 * @param {object} [options={}]
 * @param {string} [options.className]
 * @param {string} [options.text]
 * @param {Record<string, string | number | boolean | null | undefined>} [options.attrs]
 * @param {Record<string, string>} [options.dataset]
 * @param {Array<Node | null | undefined | false>} [options.children]
 * @returns {HTMLElement}
 */
export function createElement(tagName, options = {}) {
  const el = document.createElement(tagName);

  if (options.className) {
    el.className = options.className;
  }

  if (options.text !== undefined && options.text !== null) {
    el.textContent = String(options.text);
  }

  if (options.attrs && typeof options.attrs === 'object') {
    for (const [key, value] of Object.entries(options.attrs)) {
      if (value === undefined || value === null || value === false) {
        continue;
      }
      if (value === true) {
        el.setAttribute(key, '');
      } else {
        el.setAttribute(key, String(value));
      }
    }
  }

  if (options.dataset && typeof options.dataset === 'object') {
    for (const [key, value] of Object.entries(options.dataset)) {
      if (value !== undefined && value !== null) {
        el.dataset[key] = String(value);
      }
    }
  }

  if (Array.isArray(options.children)) {
    for (const child of options.children) {
      if (
        child &&
        typeof child === 'object' &&
        (typeof Node === 'undefined' || child instanceof Node)
      ) {
        el.appendChild(child);
      }
    }
  }

  return el;
}

/**
 * Safely removes all child nodes from a container element.
 *
 * @param {Element | null} container
 */
export function clearChildren(container) {
  if (!container) return;
  while (container.firstChild) {
    container.removeChild(container.firstChild);
  }
}

/**
 * Generates a clean, deterministic SVG data-URI product placeholder image
 * permitted by Helmet's `img-src 'self' data: https://res.cloudinary.com` CSP.
 * Uses only safe encoded characters for an SVG monogram.
 *
 * @param {string} productName
 * @param {string} [categoryName='Catalog']
 * @returns {string}
 */
export function generateProductPlaceholderDataUrl(productName = 'Product', categoryName = 'Atelier') {
  const safeInitials = String(productName || 'CA')
    .replace(/[^a-zA-Z0-9\s]/g, '')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => (w[0] || '').toUpperCase())
    .join('') || 'CA';

  const safeCat = String(categoryName || 'COLLECTION')
    .replace(/[^a-zA-Z0-9\s-]/g, '')
    .trim()
    .slice(0, 18)
    .toUpperCase();

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 500" width="400" height="500">
    <rect width="400" height="500" fill="#F3F1EC"/>
    <rect x="28" y="28" width="344" height="444" fill="none" stroke="#E6E4DD" stroke-width="1.5"/>
    <circle cx="200" cy="220" r="54" fill="#FAF9F6" stroke="#C8C5BC" stroke-width="1.5"/>
    <text x="200" y="232" text-anchor="middle" font-family="Georgia, serif" font-size="32" font-weight="700" fill="#141413">${safeInitials}</text>
    <text x="200" y="325" text-anchor="middle" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="3" fill="#5F5D58">${safeCat}</text>
  </svg>`;

  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/**
 * Resolves the primary display image URL and alt text for a product record.
 *
 * @param {object} product
 * @returns {{ imageUrl: string, altText: string }}
 */
export function resolveProductImage(product) {
  const productName = product?.name || 'Product';
  const categoryName = product?.category?.name || product?.categoryName || 'Catalog';

  let candidateUrl = product?.primaryImageUrl || null;
  let altText = `${productName} product image`;

  if (Array.isArray(product?.images) && product.images.length > 0) {
    const primary = product.images.find((img) => img.isPrimary) || product.images[0];
    if (primary?.imageUrl) {
      candidateUrl = primary.imageUrl;
    }
    if (primary?.altText) {
      altText = primary.altText;
    }
  }

  const isAllowedUrl =
    typeof candidateUrl === 'string' &&
    (candidateUrl.startsWith('/') ||
      candidateUrl.startsWith('data:image/') ||
      candidateUrl.startsWith('https://res.cloudinary.com/'));

  return {
    imageUrl: isAllowedUrl
      ? candidateUrl
      : generateProductPlaceholderDataUrl(productName, categoryName),
    altText
  };
}

/**
 * Returns keyboard-focusable descendant elements in DOM order using recursive
 * `.children` traversal (works in both browser DOM and unit-test FakeElement DOM).
 *
 * @param {Element | null} container
 * @returns {Array<Element>}
 */
export function getFocusableElements(container) {
  const results = [];
  if (!container) return results;

  function isElementHidden(el) {
    if (el.classList?.contains('hidden')) return true;
    if (el.getAttribute?.('aria-hidden') === 'true') return true;
    return false;
  }

  function isFocusable(el) {
    if (!el || typeof el !== 'object') return false;
    const tabIndexAttr = el.getAttribute?.('tabindex');
    if (tabIndexAttr === '-1') return false;

    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
      if (el.disabled || el.getAttribute?.('disabled') !== null) return false;
      if (tag === 'INPUT' && el.getAttribute?.('type') === 'hidden') return false;
      return true;
    }

    if (tag === 'A' && el.getAttribute?.('href') !== null) {
      return true;
    }

    if (tabIndexAttr !== null && tabIndexAttr !== undefined) {
      const parsed = Number.parseInt(tabIndexAttr, 10);
      return Number.isInteger(parsed) && parsed >= 0;
    }

    return false;
  }

  function visit(node) {
    const children = node?.children || [];
    for (const child of children) {
      if (!child || isElementHidden(child)) continue;
      if (isFocusable(child)) {
        results.push(child);
      }
      visit(child);
    }
  }

  visit(container);
  return results;
}

/**
 * Constrains `Tab` / `Shift+Tab` keyboard focus inside an open modal or drawer.
 *
 * @param {Element | null} container
 * @param {KeyboardEvent} event
 * @returns {boolean} True if focus was wrapped
 */
export function trapFocusInContainer(container, event) {
  if (!container || !event || event.key !== 'Tab') return false;
  const focusables = getFocusableElements(container);
  if (focusables.length === 0) return false;

  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = typeof document !== 'undefined' ? document.activeElement : null;

  if (event.shiftKey) {
    if (active === first || !focusables.includes(active)) {
      event.preventDefault?.();
      last.focus?.();
      return true;
    }
    return false;
  }

  if (active === last || !focusables.includes(active)) {
    event.preventDefault?.();
    first.focus?.();
    return true;
  }
  return false;
}
