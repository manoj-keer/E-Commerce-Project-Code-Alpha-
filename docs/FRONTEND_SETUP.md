# Frontend Setup & Verification Guide — CodeAlpha E-Commerce Platform

## 1. Serving the Frontend

In development and production, the Express.js server (`/backend/src/app.js`) serves the `/frontend` directory as static files at the root path (`/`) on port `3000`, alongside the `/api` REST endpoints.

### Start the Full-Stack Server

```bash
npm run dev
```

### Storefront Routes

| Route | File | Purpose |
|---|---|---|
| `http://localhost:3000/` | `/frontend/index.html` | Customer Storefront Homepage |
| `http://localhost:3000/pages/products.html` | `/frontend/pages/products.html` | Product Catalog, Search, Filters, Sorting & Pagination |
| `http://localhost:3000/pages/product.html?slug=<product-slug>` | `/frontend/pages/product.html` | Product Details Page & Related Products |

---

## 2. Environment Configuration

Frontend configuration is centralized in `/frontend/js/config/env.js`:

- **`apiBaseUrl`**: `/api` (same-origin relative path; works seamlessly across local development and hosted deployments without hardcoded ports).
- **`requestTimeoutMs`**: `12000` (12 seconds via `AbortController`).
- **`defaultPageSize`**: `12` items per catalog page.
- **`searchDebounceMs`**: `320` milliseconds for keyword search input.

---

## 3. Running Automated Tests & Build Verification

### Run All Backend & Frontend Automated Tests

```bash
npm test
```

The automated test suite includes `/backend/tests/unit/frontend-storefront.test.js`, which verifies all 15 storefront requirements:
1. Homepage and static HTML route loading (`GET /`, `GET /pages/products.html`, `GET /pages/product.html`)
2. Category API integration (`GET /api/categories`)
3. Product listing API integration (`GET /api/products`)
4. Product detail loading & thumbnail gallery (`GET /api/products/:slug`)
5. Debounced keyword search (`GET /api/products/search`)
6. Filter validation & URL query synchronization (`URLSearchParams`)
7. Accessible pagination controls
8. API error envelope normalization & retryable Error States
9. Empty states
10. Loading skeleton states
11. XSS resistance on untrusted product fields & `javascript:` image URL blocking
12. Responsive mobile navigation drawer (`aria-expanded`)
13. Keyboard accessibility (`Escape` key modal dismissal & focus restoration)
14. Cart & Wishlist 401/error handling without false badge increments
15. Zero tokens stored in `localStorage` or `sessionStorage`

### Run Syntax & Lint Verification

```bash
npm run lint
npm run build
```
