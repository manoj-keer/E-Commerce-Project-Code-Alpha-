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
│   ├── checkout.html                 # Customer Checkout & COD Order Placement Page (data-page="checkout")
│   ├── orders.html                   # Customer Order History Page (data-page="orders")
│   ├── order-details.html            # Customer Order Details & Cancellation Page (data-page="order-details")
│   └── wishlist.html                 # Customer Saved Wishlist Page (data-page="wishlist")
├── admin/                            # Role-Protected Admin Console & Analytics (/admin/*.html)
│   ├── README.md                     # Admin Console routes, security model, and limitations
│   ├── index.html                    # Executive Overview & Analytics (data-admin-page="dashboard")
│   ├── orders.html                   # Order Fulfillment & Transitions (data-admin-page="orders")
│   ├── products.html                 # Product Catalog & Image CRUD (data-admin-page="products")
│   ├── customers.html                # Customer Directory & Account Status (data-admin-page="customers")
│   ├── inventory.html                # Inventory Control & Audit History (data-admin-page="inventory")
│   ├── css/
│   │   └── admin.css                 # Sidebar/topbar shell, KPI cards, SVG charts, tables, drawers
│   └── js/
│       ├── admin.js                  # Pre-mount /api/auth/me ADMIN role gate, nav chrome, safe formatters & sanitized audit feed renderer
│       ├── admin-api.service.js      # Strict wrapper over /api/admin/* endpoints + XHR upload progress + CSRF + cookies
│       ├── dashboard.js              # Analytics visualizations (SVG charts, KPI cards, audit feed)
│       ├── orders.page.js            # Order list (search/status/payment/date filters), inspector, state-machine transition workflow & order audit trail
│       ├── products.page.js          # Product CRUD, staged Cloudinary file upload, categories modal, integrated inventory
│       ├── customers.page.js         # Safe customer projection & profile inspector, confirmed suspend/reactivate workflow & customer audit trail
│       └── inventory.page.js         # Low-stock thresholds, confirmed adjustments, audit history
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
│       ├── cart-wishlist.css         # 2-column cart layout, quantity stepper, summary sidebar, wishlist grid
│       ├── checkout.css              # Checkout layout, saved address cards, order summary, confirmation view
│       └── orders.css                # Order history cards, filters, detail layout, status timeline
└── js/
    ├── main.js                       # Universal bootstrapper dispatching by document.body.dataset.page
    ├── config/
    │   └── env.js                    # Centralized API base URL, timeouts, pagination defaults
    ├── api/
    │   └── http-client.js            # Fetch wrapper, credentials: 'include', in-memory CSRF token, error normalization
    ├── services/
    │   ├── auth.service.js           # Session hydration (/api/auth/me), login, register, logout, 401 session clear
    │   ├── catalog.service.js        # Categories, products, search, and product detail fetching
    │   ├── cart-wishlist.service.js  # Full Cart & Wishlist CRUD, safe move-to-cart flow, and live header count sync
    │   ├── address.service.js        # Saved delivery address CRUD (/api/addresses) with strict field allow-listing
    │   └── checkout.service.js       # Checkout validation, idempotent COD placement, order history recovery helpers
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
    │   ├── checkout.page.js          # Checkout controller (address selection/form, validation gate, placement, recovery, confirmation)
    │   ├── orders.page.js            # Order history controller (cards, status/payment filters, pagination, empty/error/auth states)
    │   ├── order-details.page.js     # Order details controller (snapshot items, totals, address, timeline, confirmed cancellation)
    │   └── wishlist.page.js          # Saved wishlist controller (availability states, move-to-cart, remove, clear)
    └── utils/
        ├── dom.js                    # Safe DOM element builders (createElement, textContent) & SVG placeholder generator
        ├── formatters.js             # Currency formatting, stock badge derivation, compare-at validation, debounce
        └── validators.js             # Client-side price range, quantity bounds, auth form, and address form validators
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
- **Server-Validated Checkout & Idempotent Placement**: `/pages/checkout.html` renders the payable amount only from `POST /api/checkout/validate` and the created order response — never from client math. `POST /api/checkout` sends exactly `addressId`, `paymentMethod: 'COD'`, and a per-attempt `idempotencyKey` (body + `X-Idempotency-Key` header); the key is reused for retries of the same unresolved attempt, a synchronous in-flight guard prevents double submission, and the cart is only ever emptied by the backend transaction. Ambiguous network outcomes (`status 0`, timeouts, aborts) surface an "Order Status Is Unknown" recovery panel backed by `GET /api/orders` instead of a false failure claim. Address IDs are accepted only when present in the customer's own `GET /api/addresses` list, and ownership is re-verified server-side on every validate/place call.

---

## 5. Checkout Page Flow (`/pages/checkout.html`)

1. **Gate & Load**: Guests see a sign-in prompt (no cart/address requests are made). Authenticated sessions load `GET /api/cart` and `GET /api/addresses` in parallel; the default (or first) saved address is pre-selected.
2. **Address Management**: Saved address cards render with selected/default indicators. Add and edit use an accessible, validated form (`validateAddressFormInput` mirrors backend Zod rules for usability only) that posts to `POST /api/addresses` / `PATCH /api/addresses/:addressId`; deletion requires the shared confirm dialog and calls `DELETE /api/addresses/:addressId`. Only IDs returned by the customer's own address list are ever selectable.
3. **Validation Gate**: Selecting an address triggers `POST /api/checkout/validate`. Success renders the server summary (subtotal, discount, delivery charges from `shippingAmount`, total payable). Price/stock/address issues render as review banners and disable **Place Order** until the server validates again; a pre-placement re-validation runs on every click.
4. **Placement**: `POST /api/checkout` with the strict schema and per-attempt idempotency key, disabled button and synchronous in-flight guard while processing. Timeouts/network failures open the unknown-outcome recovery panel (`Check Order Status` → `GET /api/orders` + `GET /api/orders/:orderId`); a retry after "no order found, cart intact" reuses the same key.
5. **Confirmation**: Only a backend-confirmed order renders the confirmation view (order number/ID, status, `paymentMethod · paymentStatus`, total, address snapshot, item snapshots, links to order history and continue shopping). The header cart count is re-synced from `GET /api/cart` only after the backend confirms success.

---

## 6. Order History & Order Details Flow

1. **History (`/pages/orders.html`)**: Authenticated sessions load `GET /api/orders` (newest first). Cards render order number, placement date, order/payment status badges, server total, item count, and a View Details link. Backend-supported `orderStatus` / `paymentStatus` filters and `page` / `limit` pagination are forwarded verbatim via `fetchCustomerOrders`; empty (no orders vs. no filter matches) and API-error states each offer the correct recovery action. Guests see a sign-in gate and no order requests are made.
2. **Details (`/pages/order-details.html?orderId=<uuid>`)**: The `orderId` is parsed from the query string and shape-checked locally (no API call for missing/malformed values); the backend enforces UUID validity, existence, and ownership (`findOrderWithDetails` scopes `WHERE o.user_id = $2`, returning `404` for foreign orders). The view renders purchase-time item snapshots (`productNameSnapshot`, `unitPrice`, `lineTotal`, `imageUrlSnapshot` — never current catalog prices), the server-recorded totals, the immutable `shippingAddressSnapshot`, and the real `statusHistory` timeline (no invented steps).
3. **Cancellation**: The Cancel Order action is offered only for `PENDING`/`CONFIRMED` orders (mirroring `CUSTOMER_CANCELLABLE_ORDER_STATUSES`), always behind the shared confirm dialog, with a synchronous in-flight guard so repeated clicks cannot stack dialogs or duplicate the `POST /api/orders/:orderId/cancel` request (sent with CSRF and a bounded `reason` only — no userId). Success renders only the backend's returned order (status, cancellation reason, new timeline entry); a rejection (e.g. `409 ORDER_ALREADY_CANCELLED` / `ORDER_CANCELLATION_NOT_ALLOWED`) is surfaced as a toast and the real order state is silently re-fetched — the UI never assumes an outcome, never mentions refunds, and the backend remains the authority for eligibility and exactly-once inventory restoration.
4. **Navigation**: `header-footer.js` exposes an Orders action pill, mobile-drawer link, and footer link (active for `orders` and `order-details`), and checkout confirmation/recovery link to `/pages/orders.html` — all routes now resolve with no dead links.
