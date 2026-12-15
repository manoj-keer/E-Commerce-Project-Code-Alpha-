# Frontend Architecture — CodeAlpha E-Commerce Platform

## 1. Architectural Overview

The customer-facing storefront (`/frontend`) is built strictly with **HTML5**, **CSS3**, and **Vanilla JavaScript (ES6+ Modules)** without any frontend frameworks (no React, Vue, Angular, Next.js) or external CSS libraries (no Tailwind, Bootstrap, jQuery).

The Express.js backend serves the static storefront assets directly from `/frontend` while enforcing a strict Content Security Policy (`script-src 'self'`, `style-src 'self' https://fonts.googleapis.com`, zero inline scripts or inline styles).

---

## 2. Directory & Module Structure

```text
frontend/
├── index.html                        # Customer Storefront Homepage (data-page="home")
├── pages/
│   ├── products.html                 # Product Listing & Search Page (data-page="catalog")
│   ├── product.html                  # Product Details Page (data-page="product-detail")
│   ├── cart.html                     # Customer Shopping Cart Page (data-page="cart")
│   └── wishlist.html                 # Customer Saved Wishlist Page (data-page="wishlist")
├── css/
│   ├── styles.css                    # Master stylesheet importing modular layers
│   ├── variables.css                 # Design tokens (palette, typography, spacing, z-index)
│   ├── base.css                      # Reset, semantic defaults, keyboard :focus-visible rings
│   ├── layout.css                    # Header, category bar, container, grid, footer, modal
│   ├── components.css                # Buttons, badges, product cards, skeletons, toasts, pagination, confirm dialog
│   ├── responsive.css                # Breakpoints for mobile (<=540px), tablet (<=860px/<=1080px), desktop (1280px+)
│   └── pages/
│       ├── home.css                  # Editorial hero, category showcase, trust grid, newsletter banner
│       ├── catalog.css               # Filter sidebar, active filter chips, sort toolbar
│       ├── product-detail.css        # 2-column gallery + purchase specification layout
│       └── cart-wishlist.css         # 2-column cart layout, quantity stepper, summary sidebar, wishlist grid
└── js/
    ├── main.js                       # Universal bootstrapper dispatching by document.body.dataset.page
    ├── config/
    │   └── env.js                    # Centralized API base URL, timeouts, pagination defaults
    ├── api/
    │   └── http-client.js            # Fetch wrapper, credentials: 'include', in-memory CSRF token, error normalization
    ├── services/
    │   ├── auth.service.js           # Session hydration (/api/auth/me), login, register, logout, 401 session clear
    │   ├── catalog.service.js        # Categories, products, search, and product detail fetching
    │   └── cart-wishlist.service.js  # Full Cart & Wishlist CRUD, safe move-to-cart flow, and live header count sync
    ├── components/
    │   ├── confirm-dialog.js         # Accessible modal confirmation dialog (role="dialog", Escape, focus restore)
    │   ├── header-footer.js          # Shared header (with Cart/Wishlist links), search bar, category strip, auth modal, footer
    │   ├── product-card.js           # Reusable, XSS-safe product card with stock & compare-at badges
    │   ├── pagination.js             # Accessible pagination bar
    │   ├── states.js                 # Product, category, and cart loading skeletons, empty & error state panels
    │   └── toast.js                  # Accessible aria-live toast notifications
    ├── pages/
    │   ├── home.page.js              # Homepage controller
    │   ├── catalog.page.js           # Catalog listing, debounced search, URL filter sync controller
    │   ├── product-detail.page.js    # Product detail view, thumbnail switcher, quantity stepper, related items
    │   ├── cart.page.js              # Shopping cart controller (live notices, qty stepper, summary, confirm clear)
    │   └── wishlist.page.js          # Saved wishlist controller (availability states, move-to-cart, remove, clear)
    └── utils/
        ├── dom.js                    # Safe DOM element builders (createElement, textContent) & SVG placeholder generator
        ├── formatters.js             # Currency formatting, stock badge derivation, compare-at validation, debounce
        └── validators.js             # Client-side price range, quantity bounds, and auth form validators
```

---

## 3. State Management Strategy

1. **URL-Driven Catalog State (`URLSearchParams`)**:
   - On `/pages/products.html`, all search (`q`), category (`category`), price range (`minPrice`, `maxPrice`), availability (`inStock`), featured (`featured`), sorting (`sort`), and pagination (`page`) states are parsed from `window.location.search` and synchronized back via `window.history.replaceState`.
   - Every filtered or paginated view is bookmarkable and shareable.
2. **Pub/Sub Reactive Storefront State**:
   - `auth.service.js` maintains the current customer profile in memory and notifies subscribed UI components (`subscribeAuthState`).
   - `cart-wishlist.service.js` maintains live `cartItemCount` and `wishlistItemCount` in memory and broadcasts updates to header badges (`subscribeStorefrontCounts`).
3. **In-Memory CSRF Token Management**:
   - `http-client.js` stores the active CSRF token strictly in a private module-scoped variable (`csrfTokenInMemory`) fetched from `GET /api/auth/csrf` and attaches it via the `X-CSRF-Token` header on state-changing requests.

---

## 4. Security & XSS Prevention Design

- **Safe DOM Construction**: Untrusted database fields (`product.name`, `product.description`, `product.sku`, `category.name`, search queries) are rendered exclusively using `document.createElement` and `element.textContent` via `/frontend/js/utils/dom.js`. Unsafe `innerHTML` interpolation is never used.
- **Image URL Sanitization**: `resolveProductImage` inspects image URLs and rejects any `javascript:` or invalid URI scheme, falling back to an inline SVG data URI placeholder.
- **Zero Web Storage Token Policy**: `enforceZeroBrowserTokenStorage()` runs on every page load to ensure `localStorage` and `sessionStorage` never hold access tokens, refresh tokens, or CSRF secrets. Authentication relies exclusively on `HttpOnly` cookies (`ca_access_token`, `ca_refresh_token`, `ca_csrf_nonce`) transmitted via `credentials: 'include'`.
- **Server-Authoritative Pricing & Totals**: The frontend never calculates discounts, cart subtotals, or line totals as authoritative. Cart line totals (`lineTotal`), `subtotal`, `availableSubtotal`, `checkoutReady`, and `notices` are rendered directly from backend responses; failed mutations always revert UI controls to the last confirmed server state. `compareAtPrice` is displayed only when `Number(compareAtPrice) > Number(price)`.
