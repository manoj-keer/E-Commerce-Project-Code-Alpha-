import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { setDatabasePool, verifyDatabaseConnectivity } from '../../src/config/database.js';
import { runMigrationsUp } from '../../src/config/migrator.js';
import {
  createEmbeddedPreviewPgPool,
  seedPreviewCatalogIfEmpty
} from '../../src/config/preview-database.js';
import { createPgAddressRepository } from '../../src/models/address.model.js';
import { createPgAdminRepository } from '../../src/models/admin.model.js';
import { createPgAuthRepository } from '../../src/models/auth.model.js';
import { createPgCartWishlistRepository } from '../../src/models/cart-wishlist.model.js';
import { createPgCatalogRepository } from '../../src/models/catalog.model.js';
import { createPgOrderRepository } from '../../src/models/order.model.js';
import { hashPassword } from '../../src/utils/password.js';

const E2E_ENV = {
  NODE_ENV: 'test',
  PORT: 3000,
  APP_NAME: 'CodeAlpha E-Commerce Platform',
  API_PREFIX: '/api',
  FRONTEND_URL: 'http://localhost:3000',
  CORS_ALLOWED_ORIGINS: ['http://localhost:3000'],
  RATE_LIMIT_WINDOW_MS: 60000,
  RATE_LIMIT_MAX_REQUESTS: 500,
  AUTH_RATE_LIMIT_MAX_REQUESTS: 100,
  LOG_LEVEL: 'silent',
  TRUST_PROXY: false,
  JWT_ACCESS_SECRET: 'e2e-test-access-secret-minimum-32-chars',
  JWT_REFRESH_SECRET: 'e2e-test-refresh-secret-minimum-32-chars',
  COOKIE_SECRET: 'e2e-test-cookie-secret-minimum-32-chars',
  PASSWORD_AUTH_ENABLED: 'true',
  JWT_ACCESS_EXPIRY: '15m',
  JWT_REFRESH_EXPIRY: '7d',
  JWT_ISSUER: 'codealpha-ecommerce-e2e',
  JWT_AUDIENCE: 'codealpha-ecommerce-users'
};

describe('Prompt 21 — Real PostgreSQL End-to-End Customer & Admin Workflows (A–F)', () => {
  let pool;
  let app;
  let adminUserId;
  const adminEmail = 'e2e-admin@codealpha.store';
  const adminPassword = 'AdminStrongPassword!2026';

  beforeAll(async () => {
    pool = await createEmbeddedPreviewPgPool({ inMemory: true });
    await runMigrationsUp(pool);
    await seedPreviewCatalogIfEmpty(pool);
    setDatabasePool(pool);

    const passwordHash = await hashPassword(adminPassword);
    const adminInsert = await pool.query(
      `INSERT INTO users (full_name, email, password_hash, role, is_active)
       VALUES ($1, $2, $3, 'ADMIN', TRUE)
       RETURNING id`,
      ['E2E Store Admin', adminEmail, passwordHash]
    );
    adminUserId = adminInsert.rows[0].id;

    app = createApp({
      env: E2E_ENV,
      checkDatabase: () => verifyDatabaseConnectivity(pool),
      authRepository: createPgAuthRepository(pool),
      addressRepository: createPgAddressRepository(pool),
      catalogRepository: createPgCatalogRepository(pool),
      cartWishlistRepository: createPgCartWishlistRepository(pool),
      orderRepository: createPgOrderRepository(pool),
      adminRepository: createPgAdminRepository(pool)
    });
  });

  afterAll(async () => {
    setDatabasePool(null);
    if (pool) {
      await pool.end();
    }
  });

  async function bootstrapCsrf(agent) {
    const res = await agent
      .get('/api/auth/csrf')
      .set('Origin', 'http://localhost:3000');
    expect(res.status).toBe(200);
    return res.body.data.csrfToken;
  }

  // -------------------------------------------------------------------------
  // Workflow A: Customer Registration -> Login -> Browse -> Wishlist & Cart Persistence
  // -------------------------------------------------------------------------
  it('Workflow A: Customer registration, login, catalog browsing, wishlist/cart persistence across sessions', async () => {
    const customerAgent = request.agent(app);
    const customerEmail = 'workflow-a@codealpha.store';
    const customerPassword = 'CustomerStrongPassword!1';

    let csrf = await bootstrapCsrf(customerAgent);

    // 1. Register customer
    const regRes = await customerAgent
      .post('/api/auth/register')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({
        fullName: 'Ada Lovelace',
        email: customerEmail,
        password: customerPassword
      });
    expect(regRes.status).toBe(201);
    expect(regRes.body.data.user.email).toBe(customerEmail);
    expect(regRes.body.data.user.role).toBe('CUSTOMER');
    csrf = regRes.body.data.csrfToken;

    // 2. Verify /api/auth/me
    const meRes = await customerAgent.get('/api/auth/me');
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.user.email).toBe(customerEmail);

    // 3. Browse categories and products
    const catRes = await customerAgent.get('/api/categories');
    expect(catRes.status).toBe(200);
    expect(catRes.body.data.categories.length).toBeGreaterThanOrEqual(4);

    const prodRes = await customerAgent.get('/api/products?limit=4');
    expect(prodRes.status).toBe(200);
    const firstProduct = prodRes.body.data.products[0];
    expect(firstProduct).toBeDefined();

    // 4. Add product to wishlist and cart
    const wishAddRes = await customerAgent
      .post('/api/wishlist/items')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ productId: firstProduct.id });
    expect(wishAddRes.status).toBe(201);
    expect(wishAddRes.body.data.wishlist.itemCount).toBe(1);

    const cartAddRes = await customerAgent
      .post('/api/cart/items')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ productId: firstProduct.id, quantity: 2 });
    expect(cartAddRes.status).toBe(200);
    expect(cartAddRes.body.data.cart.totalQuantity).toBe(2);

    // 5. Logout and start fresh session
    const logoutRes = await customerAgent
      .post('/api/auth/logout')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf);
    expect(logoutRes.status).toBe(200);

    const afterLogoutMe = await customerAgent.get('/api/auth/me');
    expect(afterLogoutMe.status).toBe(401);

    // 6. Log back in with a clean agent & confirm cart + wishlist persisted in PostgreSQL
    const freshAgent = request.agent(app);
    const freshCsrf = await bootstrapCsrf(freshAgent);
    const loginRes = await freshAgent
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', freshCsrf)
      .send({
        email: customerEmail,
        password: customerPassword
      });
    expect(loginRes.status).toBe(200);

    const persistedWishlist = await freshAgent.get('/api/wishlist');
    expect(persistedWishlist.status).toBe(200);
    expect(persistedWishlist.body.data.wishlist.itemCount).toBe(1);

    const persistedCart = await freshAgent.get('/api/cart');
    expect(persistedCart.status).toBe(200);
    expect(persistedCart.body.data.cart.totalQuantity).toBe(2);
    expect(persistedCart.body.data.cart.items[0].productId).toBe(firstProduct.id);
  });

  // -------------------------------------------------------------------------
  // Workflow B: Search/PDP -> Cart Updates -> Address CRUD -> Checkout & Idempotent COD Order -> Orders
  // -------------------------------------------------------------------------
  it('Workflow B: Catalog search, PDP, cart mutations, address management, checkout validation, and idempotent COD order placement', async () => {
    const agent = request.agent(app);
    let csrf = await bootstrapCsrf(agent);

    const regRes = await agent
      .post('/api/auth/register')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({
        fullName: 'Grace Hopper',
        email: 'workflow-b@codealpha.store',
        password: 'CustomerStrongPassword!2'
      });
    expect(regRes.status).toBe(201);
    csrf = regRes.body.data.csrfToken;

    // 1. Search catalog & inspect PDP by slug
    const searchRes = await agent.get('/api/products/search?q=Walnut');
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.data.products.length).toBeGreaterThanOrEqual(1);
    const walnutProduct = searchRes.body.data.products[0];

    const pdpRes = await agent.get(`/api/products/${walnutProduct.slug}`);
    expect(pdpRes.status).toBe(200);
    expect(pdpRes.body.data.product.sku).toBe(walnutProduct.sku);

    const secondListRes = await agent.get('/api/products?limit=5');
    const secondProduct = secondListRes.body.data.products.find(
      (p) => p.id !== walnutProduct.id
    );
    const initialWalnutStock = Number(pdpRes.body.data.product.stockQuantity);

    // 2. Add two items to cart, update qty on first, remove second
    const add1 = await agent
      .post('/api/cart/items')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ productId: walnutProduct.id, quantity: 1 });
    expect(add1.status).toBe(200);

    const add2 = await agent
      .post('/api/cart/items')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ productId: secondProduct.id, quantity: 1 });
    expect(add2.status).toBe(200);

    const firstCartItem = add2.body.data.cart.items.find(
      (i) => i.productId === walnutProduct.id
    );
    const secondCartItem = add2.body.data.cart.items.find(
      (i) => i.productId === secondProduct.id
    );

    const patchCartRes = await agent
      .patch(`/api/cart/items/${firstCartItem.id}`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ quantity: 2 });
    expect(patchCartRes.status).toBe(200);
    expect(patchCartRes.body.data.cart.totalQuantity).toBe(3);

    const removeCartRes = await agent
      .delete(`/api/cart/items/${secondCartItem.id}`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf);
    expect(removeCartRes.status).toBe(200);
    expect(removeCartRes.body.data.cart.items).toHaveLength(1);
    expect(removeCartRes.body.data.cart.totalQuantity).toBe(2);

    // 3. Address CRUD (Create two, update, set default, delete first)
    const addr1Res = await agent
      .post('/api/addresses')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({
        recipientName: 'Grace Hopper',
        phone: '+1 206 555 0101',
        addressLine1: '101 Compiler Way',
        city: 'Seattle',
        state: 'WA',
        postalCode: '98101',
        country: 'United States',
        isDefault: true
      });
    expect(addr1Res.status).toBe(201);
    const addr1Id = addr1Res.body.data.address.id;

    const addr2Res = await agent
      .post('/api/addresses')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({
        recipientName: 'Grace Hopper Studio',
        phone: '+1 206 555 0199',
        addressLine1: '404 Debug Blvd',
        addressLine2: 'Suite 9',
        city: 'Bellevue',
        state: 'WA',
        postalCode: '98004',
        country: 'United States',
        isDefault: false
      });
    expect(addr2Res.status).toBe(201);
    const addr2Id = addr2Res.body.data.address.id;

    const updateAddrRes = await agent
      .patch(`/api/addresses/${addr2Id}`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ city: 'Redmond', isDefault: true });
    expect(updateAddrRes.status).toBe(200);
    expect(updateAddrRes.body.data.address.city).toBe('Redmond');
    expect(updateAddrRes.body.data.address.isDefault).toBe(true);

    const delAddrRes = await agent
      .delete(`/api/addresses/${addr1Id}`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf);
    expect(delAddrRes.status).toBe(200);

    // 4. Checkout validation (`POST /api/checkout/validate`)
    const validateRes = await agent
      .post('/api/checkout/validate')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ addressId: addr2Id, paymentMethod: 'COD' });
    expect(validateRes.status).toBe(200);
    expect(validateRes.body.data.validation.checkoutReady).toBe(true);

    // 5. Place COD order with Idempotency Key (`POST /api/checkout`)
    const idempotencyKey = 'chk_workflow_b_order_0001';
    const orderRes = await agent
      .post('/api/checkout')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .set('X-Idempotency-Key', idempotencyKey)
      .send({
        addressId: addr2Id,
        paymentMethod: 'COD',
        idempotencyKey
      });
    expect(orderRes.status).toBe(201);
    expect(orderRes.body.data.idempotentReplay).toBe(false);
    const placedOrder = orderRes.body.data.order;
    expect(placedOrder.orderStatus).toBe('PENDING');
    expect(placedOrder.paymentMethod).toBe('COD');
    expect(placedOrder.paymentStatus).toBe('PENDING');
    expect(placedOrder.shippingAddressSnapshot.city).toBe('Redmond');

    // Replay with exact same idempotency key returns same order without double-charging/double-deducting
    const replayRes = await agent
      .post('/api/checkout')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .set('X-Idempotency-Key', idempotencyKey)
      .send({
        addressId: addr2Id,
        paymentMethod: 'COD',
        idempotencyKey
      });
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.data.idempotentReplay).toBe(true);
    expect(replayRes.body.data.order.id).toBe(placedOrder.id);

    // 6. Verify cart is empty, stock deducted by 2, and order appears in /api/orders & /api/orders/:orderId
    const postCartRes = await agent.get('/api/cart');
    expect(postCartRes.body.data.cart.items).toHaveLength(0);

    const postPdpRes = await agent.get(`/api/products/${walnutProduct.slug}`);
    expect(Number(postPdpRes.body.data.product.stockQuantity)).toBe(initialWalnutStock - 2);

    const ordersListRes = await agent.get('/api/orders');
    expect(ordersListRes.status).toBe(200);
    expect(ordersListRes.body.data.orders.some((o) => o.id === placedOrder.id)).toBe(true);

    const orderDetailRes = await agent.get(`/api/orders/${placedOrder.id}`);
    expect(orderDetailRes.status).toBe(200);
    expect(orderDetailRes.body.data.order.orderNumber).toBe(placedOrder.orderNumber);
    expect(orderDetailRes.body.data.order.statusHistory.length).toBeGreaterThanOrEqual(1);
  });

  // -------------------------------------------------------------------------
  // Workflow C: Customer Cancellation & Inventory Restoration
  // -------------------------------------------------------------------------
  it('Workflow C: Customer order cancellation restores inventory once and blocks duplicate cancellation', async () => {
    const agent = request.agent(app);
    let csrf = await bootstrapCsrf(agent);

    const regRes = await agent
      .post('/api/auth/register')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({
        fullName: 'Alan Turing',
        email: 'workflow-c@codealpha.store',
        password: 'CustomerStrongPassword!3'
      });
    expect(regRes.status).toBe(201);
    csrf = regRes.body.data.csrfToken;

    const prodRes = await agent.get('/api/products?limit=2');
    const product = prodRes.body.data.products[0];
    const stockBefore = Number(product.stockQuantity);

    await agent
      .post('/api/cart/items')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ productId: product.id, quantity: 3 });

    const addrRes = await agent
      .post('/api/addresses')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({
        recipientName: 'Alan Turing',
        phone: '+44 20 7946 0958',
        addressLine1: 'Bletchley Park 1',
        city: 'Milton Keynes',
        state: 'Buckinghamshire',
        postalCode: 'MK3 6EB',
        country: 'United Kingdom'
      });

    const checkoutRes = await agent
      .post('/api/checkout')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({
        addressId: addrRes.body.data.address.id,
        paymentMethod: 'COD',
        idempotencyKey: 'chk_workflow_c_cancel_01'
      });
    expect(checkoutRes.status).toBe(201);
    const orderId = checkoutRes.body.data.order.id;

    const midProduct = await agent.get(`/api/products/${product.slug}`);
    expect(Number(midProduct.body.data.product.stockQuantity)).toBe(stockBefore - 3);

    // Cancel eligible PENDING order
    const cancelRes = await agent
      .post(`/api/orders/${orderId}/cancel`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ reason: 'Changed my studio desk layout' });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.order.orderStatus).toBe('CANCELLED');
    expect(cancelRes.body.data.order.inventoryRestoredAt).toBeTruthy();

    // Confirm stock restored exactly once
    const afterProduct = await agent.get(`/api/products/${product.slug}`);
    expect(Number(afterProduct.body.data.product.stockQuantity)).toBe(stockBefore);

    // Duplicate cancel attempt must fail without restoring stock a second time
    const dupCancelRes = await agent
      .post(`/api/orders/${orderId}/cancel`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ reason: 'Duplicate cancel' });
    expect([400, 409]).toContain(dupCancelRes.status);

    const verifyNoDoubleRestore = await agent.get(`/api/products/${product.slug}`);
    expect(Number(verifyNoDoubleRestore.body.data.product.stockQuantity)).toBe(stockBefore);
  });

  // -------------------------------------------------------------------------
  // Workflow D: Admin Product Management, Image Attachment & Inventory Adjustment -> Storefront Visibility
  // -------------------------------------------------------------------------
  it('Workflow D: Admin creates/edits product, attaches image, adjusts stock, and storefront reflects live updates', async () => {
    const adminAgent = request.agent(app);
    let csrf = await bootstrapCsrf(adminAgent);

    const loginRes = await adminAgent
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ email: adminEmail, password: adminPassword });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.data.user.role).toBe('ADMIN');
    csrf = loginRes.body.data.csrfToken;

    const overviewRes = await adminAgent.get('/api/admin/dashboard/overview');
    expect(overviewRes.status).toBe(200);

    const catRes = await adminAgent.get('/api/categories');
    const categoryId = catRes.body.data.categories[0].id;

    // 1. Create product
    const createProdRes = await adminAgent
      .post('/api/admin/products')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({
        categoryId,
        name: 'Architect Drafting Lamp E2E',
        sku: 'E2E-LAMP-01',
        description: 'Counterweighted anodized aluminum architectural desk lamp.',
        price: '185.00',
        compareAtPrice: '220.00',
        stockQuantity: 10,
        isActive: true,
        isFeatured: true
      });
    expect(createProdRes.status).toBe(201);
    const createdProd = createProdRes.body.data.product;

    // 2. Edit product
    const patchProdRes = await adminAgent
      .patch(`/api/admin/products/${createdProd.id}`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({
        name: 'Architect Drafting Lamp Pro',
        price: '199.00'
      });
    expect(patchProdRes.status).toBe(200);
    expect(patchProdRes.body.data.product.price).toBe('199.00');

    // 3. Attach image
    const imgRes = await adminAgent
      .post(`/api/admin/products/${createdProd.id}/images`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({
        imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/e2e-lamp.webp',
        publicId: 'codealpha/products/e2e-lamp',
        altText: 'Architect Drafting Lamp Pro studio angle',
        isPrimary: true
      });
    expect(imgRes.status).toBe(201);

    // 4. Adjust inventory (+5 restock)
    const invRes = await adminAgent
      .post(`/api/admin/products/${createdProd.id}/inventory/adjust`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({
        adjustmentAmount: 5,
        reason: 'E2E initial warehouse restock',
        referenceType: 'RESTOCK'
      });
    expect(invRes.status).toBe(200);

    // 5. Verify storefront reflects updated product name, price, image, and stock=15
    const publicAgent = request.agent(app);
    const pdpRes = await publicAgent.get(`/api/products/${createdProd.slug}`);
    expect(pdpRes.status).toBe(200);
    expect(pdpRes.body.data.product.name).toBe('Architect Drafting Lamp Pro');
    expect(pdpRes.body.data.product.price).toBe('199.00');
    expect(Number(pdpRes.body.data.product.stockQuantity)).toBe(15);
    expect(pdpRes.body.data.product.images[0].imageUrl).toContain('e2e-lamp.webp');
  });

  // -------------------------------------------------------------------------
  // Workflow E: Admin Order Lifecycle Progression + Audit Logs + Analytics Revenue
  // -------------------------------------------------------------------------
  it('Workflow E: Admin progresses order through state machine to DELIVERED+PAID and audit logs & analytics update', async () => {
    // Locate the non-cancelled order created in Workflow B
    const adminAgent = request.agent(app);
    let csrf = await bootstrapCsrf(adminAgent);
    const loginRes = await adminAgent
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ email: adminEmail, password: adminPassword });
    csrf = loginRes.body.data.csrfToken;

    const adminOrdersRes = await adminAgent.get('/api/admin/orders?orderStatus=PENDING');
    expect(adminOrdersRes.status).toBe(200);
    const targetOrder = adminOrdersRes.body.data.orders[0];
    expect(targetOrder).toBeDefined();

    // Progress PENDING -> CONFIRMED -> PROCESSING -> SHIPPED -> DELIVERED (with PAID)
    const transitions = [
      { orderStatus: 'CONFIRMED', note: 'Verified address' },
      { orderStatus: 'PROCESSING', note: 'Packed at fulfillment center' },
      { orderStatus: 'SHIPPED', note: 'Dispatched via courier' },
      { orderStatus: 'DELIVERED', paymentStatus: 'PAID', note: 'COD collected upon delivery' }
    ];

    for (const step of transitions) {
      const patchRes = await adminAgent
        .patch(`/api/admin/orders/${targetOrder.id}/status`)
        .set('Origin', 'http://localhost:3000')
        .set('X-CSRF-Token', csrf)
        .send(step);
      expect(patchRes.status).toBe(200);
      expect(patchRes.body.data.order.orderStatus).toBe(step.orderStatus);
    }

    const finalDetail = await adminAgent.get(`/api/admin/orders/${targetOrder.id}`);
    expect(finalDetail.status).toBe(200);
    expect(finalDetail.body.data.order.orderStatus).toBe('DELIVERED');
    expect(finalDetail.body.data.order.paymentStatus).toBe('PAID');

    // Audit log recorded order updates
    const auditRes = await adminAgent.get(
      '/api/admin/audit-logs?targetEntityType=ORDER&limit=10'
    );
    expect(auditRes.status).toBe(200);
    expect(auditRes.body.data.auditLogs.length).toBeGreaterThanOrEqual(4);

    // Sales analytics reflects delivered revenue
    const analyticsRes = await adminAgent.get('/api/admin/analytics/sales?period=30d');
    expect(analyticsRes.status).toBe(200);
    expect(Number(analyticsRes.body.data.summary.completedRevenue)).toBeGreaterThan(0);
  });

  // -------------------------------------------------------------------------
  // Workflow F: Admin Customer Governance, RBAC Isolation & Account Suspension Enforcement
  // -------------------------------------------------------------------------
  it('Workflow F: Admin inspects/suspends/reactivates customer without exposing password hashes and enforces RBAC isolation', async () => {
    // 1. Register a dedicated customer and verify RBAC blocks customer from admin routes
    const customerAgent = request.agent(app);
    const customerEmail = 'workflow-f@codealpha.store';
    const customerPassword = 'CustomerStrongPassword!6';
    let customerCsrf = await bootstrapCsrf(customerAgent);

    const regRes = await customerAgent
      .post('/api/auth/register')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', customerCsrf)
      .send({
        fullName: 'Margaret Hamilton',
        email: customerEmail,
        password: customerPassword
      });
    expect(regRes.status).toBe(201);
    const customerId = regRes.body.data.user.id;

    const rbacCheck = await customerAgent.get('/api/admin/dashboard/overview');
    expect(rbacCheck.status).toBe(403);

    // 2. Admin lists & inspects customer without any sensitive hash leakage
    const adminAgent = request.agent(app);
    let adminCsrf = await bootstrapCsrf(adminAgent);
    const adminLogin = await adminAgent
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', adminCsrf)
      .send({ email: adminEmail, password: adminPassword });
    adminCsrf = adminLogin.body.data.csrfToken;

    const searchCustomersRes = await adminAgent.get(
      `/api/admin/customers?search=${encodeURIComponent(customerEmail)}`
    );
    expect(searchCustomersRes.status).toBe(200);
    expect(searchCustomersRes.body.data.customers).toHaveLength(1);
    expect(searchCustomersRes.body.data.customers[0].passwordHash).toBeUndefined();
    expect(searchCustomersRes.body.data.customers[0].password_hash).toBeUndefined();

    const detailRes = await adminAgent.get(`/api/admin/customers/${customerId}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data.customer.id).toBe(customerId);
    expect(detailRes.body.data.customer.passwordHash).toBeUndefined();

    // 3. Suspend customer -> existing session is invalidated & login fails cleanly
    const suspendRes = await adminAgent
      .patch(`/api/admin/customers/${customerId}/status`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', adminCsrf)
      .send({
        isActive: false,
        reason: 'Automated security suspension check'
      });
    expect(suspendRes.status).toBe(200);
    expect(suspendRes.body.data.customer.isActive).toBe(false);

    const blockedMeRes = await customerAgent.get('/api/auth/me');
    expect([401, 403]).toContain(blockedMeRes.status);

    const retryLoginAgent = request.agent(app);
    const retryCsrf = await bootstrapCsrf(retryLoginAgent);
    const blockedLogin = await retryLoginAgent
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', retryCsrf)
      .send({ email: customerEmail, password: customerPassword });
    expect([401, 403]).toContain(blockedLogin.status);

    // 4. Reactivate customer -> customer can authenticate again cleanly
    const reactivateRes = await adminAgent
      .patch(`/api/admin/customers/${customerId}/status`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', adminCsrf)
      .send({
        isActive: true,
        reason: 'Account verified and reinstated'
      });
    expect(reactivateRes.status).toBe(200);
    expect(reactivateRes.body.data.customer.isActive).toBe(true);

    const restoredLogin = await retryLoginAgent
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', retryCsrf)
      .send({ email: customerEmail, password: customerPassword });
    expect(restoredLogin.status).toBe(200);
    expect(restoredLogin.body.data.user.email).toBe(customerEmail);
  });
});
