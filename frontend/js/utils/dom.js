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
    <text x="200" y="325" text-anchor="middle" font-family="sans-serif" font-size="11" font-weight="600" letter-spacing="3" fill="#76746F">${safeCat}</text>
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
