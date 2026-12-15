# CODEALPHA E-COMMERCE PLATFORM — PRODUCT CATALOG & INVENTORY ARCHITECTURE

## 1. Architectural Overview

The Product Catalog, Category Management, Product Media, and Inventory Management subsystem is implemented inside the modular monolith backend (`backend/src/`) with strict separation of concerns:

| Layer | File | Responsibility |
|---|---|---|
| **SQL Migration** | `database/migrations/003_catalog_and_inventory.up.sql` | Adds `products.is_featured`, `product_images.is_primary` + partial unique index `idx_product_images_single_primary`, and the `inventory_history` audit table. |
| **Validators** | `backend/src/validators/catalog.validator.js` | Strict Zod schemas for categories, products, exact integer-cent monetary values, search/filter/pagination query parameters, inventory adjustments, and image inputs. |
| **Media Boundary** | `backend/src/utils/cloudinary.js` | Binary magic-byte inspection (`FF D8 FF` JPEG, `89 50 4E 47` PNG, `RIFF....WEBP` WEBP), 5 MB size cap, trusted `https://res.cloudinary.com` URL enforcement, and signed server-side upload boundary. |
| **Repository / SQL** | `backend/src/models/catalog.model.js` | Parameterized PostgreSQL queries (`$1, $2...`), allowlisted `ORDER BY` map, batch image loading (`ANY($1::uuid[])`) to prevent N+1 queries, and ACID `withTransaction` + `FOR UPDATE` row locks. |
| **Service Layer** | `backend/src/services/catalog.service.js` | Domain rules, slug derivation, pagination metadata computation, Cloudinary boundary orchestration, and structured audit logging. |
| **Controller & Routes** | `backend/src/controllers/catalog.controller.js`, `backend/src/routes/catalog.routes.js` | Thin HTTP controllers, RBAC middleware (`requireAuth` + `requireRole('ADMIN')`), and route ordering (`/products/search` registered before `/products/:slug`). |

---

## 2. Category Management Rules

- **Unique Normalized Slugs**: Category slugs are normalized to lowercase hyphenated strings (`^[a-z0-9]+(?:-[a-z0-9]+)*$`) and enforced by `uq_categories_slug` in PostgreSQL.
- **Public Visibility**: Public category endpoints (`GET /api/categories`, `GET /api/categories/:slug`) return only active categories (`is_active = TRUE`) along with the count of active products in each category (`productCount`).
- **Soft Deactivation (`DELETE /api/admin/categories/:id`)**: Categories are never hard-deleted via the API when referenced by catalog history; `DELETE` performs a soft deactivation (`is_active = FALSE, updated_at = NOW()`), preserving referential integrity (`ON DELETE RESTRICT` on `products.category_id`) while hiding the category and its products from public storefront queries.

---

## 3. Product Catalog, Search, Filtering, Pagination & Sorting

- **Monetary Precision**: All prices (`price`, `compareAtPrice`, `minPrice`, `maxPrice`) are validated as exact 2-decimal strings and converted through integer cents (`toIntegerCents` / `fromIntegerCents`) to eliminate IEEE-754 floating-point drift. In PostgreSQL, monetary columns use `NUMERIC(12, 2)` with `CHECK (price > 0)` and `CHECK (compare_at_price IS NULL OR compare_at_price >= price)`.
- **Search (`GET /api/products/search` & `GET /api/products?q=...`)**:
  - Performs parameterized case-insensitive search (`ILIKE $n ESCAPE '\'`) across `products.name`, `products.description`, and `products.sku`, escaping wildcard metacharacters (`%`, `_`, `\`) in user queries.
- **Filtering**:
  - `category`: Filters by category slug or category UUID.
  - `minPrice` & `maxPrice`: Validated non-negative currency bounds (`minPrice <= maxPrice`).
  - `inStock`: `true` filters `stock_quantity > 0`; `false` filters `stock_quantity = 0`.
  - `featured`: `true` or `false` filters `is_featured`.
- **Allowlisted Sorting**:
  - User-supplied `sortBy` (`newest`, `price`, `name`) and `sortOrder` (`asc`, `desc`) are mapped against a frozen lookup table (`ALLOWED_SORT_CLAUSES`) with a deterministic tie-breaker (`, p.id ASC`). Raw user input is never interpolated into SQL `ORDER BY`.
- **N+1 Query Prevention**:
  - Product listings fetch the paginated product rows and then batch-fetch all associated images in a single query (`WHERE product_id = ANY($1::uuid[]) ORDER BY is_primary DESC, display_order ASC, created_at ASC`).

---

## 4. Transactional Inventory Management & Audit History

1. **Row-Level Locking**: Every inventory adjustment (`POST /api/admin/products/:id/inventory/adjust`) runs inside `withTransaction(pool, ...)` and locks the target product row using `SELECT id, name, sku, stock_quantity FROM products WHERE id = $1 FOR UPDATE`.
2. **Negative Stock Prevention**:
   - The service computes `newQuantity = previousQuantity + adjustmentAmount`.
   - If `newQuantity < 0`, the transaction rolls back immediately and returns `409 Conflict` (`code: 'NEGATIVE_STOCK_FORBIDDEN'`).
   - Database-level `CHECK (stock_quantity >= 0)` on `products` and `CHECK (new_quantity >= 0 AND new_quantity = previous_quantity + adjustment_amount)` on `inventory_history` provide a second line of defense.
3. **Immutable Audit Trail (`inventory_history`)**:
   - Every stock change (including initial stock > 0 at product creation and manual adjustments) inserts an audit record containing `product_id`, `admin_user_id`, `previous_quantity`, `adjustment_amount`, `new_quantity`, `reason`, `reference_type`, and `created_at`.

---

## 5. Product Image Validation & Cloudinary Boundary

- **Binary Magic-Byte Verification**: When `fileBase64` is submitted for server-side upload, `validateAndDecodeImageBuffer` inspects the raw file header bytes (`FF D8 FF` for JPEG, `89 50 4E 47 0D 0A 1A 0A` for PNG, `RIFF....WEBP` for WEBP) and enforces a strict 5 MB maximum size. Files with spoofed MIME types or invalid magic bytes are rejected with `400 Bad Request`.
- **No Fake Uploads**: If `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, or `CLOUDINARY_API_SECRET` are not configured, binary upload requests fail transparently with `503 CLOUDINARY_NOT_CONFIGURED`.
- **Trusted URL Enforcement**: When attaching an existing Cloudinary asset via `imageUrl` + `publicId`, `validateTrustedCloudinaryUrl` verifies that the URL uses `https://res.cloudinary.com` and ends with `.jpg`, `.jpeg`, `.png`, or `.webp`. Arbitrary external hosts are rejected with `400 UNTRUSTED_IMAGE_HOST`.
- **Single Primary Image Invariant**: A partial unique index (`CREATE UNIQUE INDEX idx_product_images_single_primary ON product_images (product_id) WHERE is_primary = TRUE`) guarantees at most one primary image per product. Promoting a new primary image atomically unsets `is_primary` on existing images for that product inside the same transaction.
