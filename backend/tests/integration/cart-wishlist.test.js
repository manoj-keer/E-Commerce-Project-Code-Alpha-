import crypto from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { validateEnv } from '../../src/config/env.js';
import {
  createPgCartWishlistRepository,
  formatCartView,
  formatWishlistView
} from '../../src/models/cart-wishlist.model.js';
import { AppError } from '../../src/utils/app-error.js';
import {
  ACCESS_TOKEN_COOKIE_NAME,
  CSRF_NONCE_COOKIE_NAME
} from '../../src/utils/cookies.js';
import { signAccessToken } from '../../src/utils/tokens.js';
import { MAX_CART_ITEM_QUANTITY } from '../../src/validators/cart-wishlist.validator.js';

const TEST_ENV = validateEnv({
  NODE_ENV: 'test',
  PORT: '3000',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/codealpha_test',
  FRONTEND_URL: 'http://localhost:3000',
  JWT_ACCESS_SECRET: 'test_access_secret_at_least_32_characters_long_001',
  JWT_REFRESH_SECRET: 'test_refresh_secret_at_least_32_characters_long_002',
  COOKIE_SECRET: 'test_cookie_secret_at_least_32_characters_long_003',
  RATE_LIMIT_WINDOW_MS: '60000',
  RATE_LIMIT_MAX_REQUESTS: '500',
  AUTH_RATE_LIMIT_WINDOW_MS: '60000',
  AUTH_RATE_LIMIT_MAX_ATTEMPTS: '100'
});

const ALICE_USER = {
  id: '11111111-1111-4111-8111-111111111111',
  full_name: 'Alice Customer',
  email: 'alice@codealpha.store',
  role: 'CUSTOMER',
  is_active: true,
  email_verified_at: new Date().toISOString(),
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString()
};

const BOB_USER = {
  id: '22222222-2222-4222-8222-222222222222',
  full_name: 'Bob Customer',
  email: 'bob@codealpha.store',
  role: 'CUSTOMER',
  is_active: true,
  email_verified_at: new Date().toISOString(),
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString()
};

const CAT_ELECTRONICS_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PROD_HEADPHONES_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const PROD_KEYBOARD_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const PROD_OUT_OF_STOCK_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const PROD_INACTIVE_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

/**
 * Creates an isolated, stateful relational test environment for Cart and Wishlist tests
 * enforcing PostgreSQL-equivalent constraints (unique `(user_id, product_id)`,
 * positive quantities, foreign keys, ownership checks, and per-user `FOR UPDATE` mutex locks).
 */
function createStatefulCartWishlistTestEnv() {
  const users = new Map([
    [ALICE_USER.id, ALICE_USER],
    [BOB_USER.id, BOB_USER]
  ]);

  const sessions = new Map([
    [
      'alice-session-001',
      {
        id: 'alice-session-001',
        user_id: ALICE_USER.id,
        token_family_id: 'family-alice-001',
        revoked_at: null,
        expires_at: new Date(Date.now() + 3600000).toISOString()
      }
    ],
    [
      'bob-session-002',
      {
        id: 'bob-session-002',
        user_id: BOB_USER.id,
        token_family_id: 'family-bob-002',
        revoked_at: null,
        expires_at: new Date(Date.now() + 3600000).toISOString()
      }
    ]
  ]);

  const categories = new Map([
    [
      CAT_ELECTRONICS_ID,
      {
        id: CAT_ELECTRONICS_ID,
        name: 'Electronics',
        slug: 'electronics',
        is_active: true
      }
    ]
  ]);

  const products = new Map([
    [
      PROD_HEADPHONES_ID,
      {
        id: PROD_HEADPHONES_ID,
        category_id: CAT_ELECTRONICS_ID,
        name: 'Studio Reference Headphones',
        slug: 'studio-reference-headphones',
        sku: 'AUDIO-REF-001',
        price: '299.99',
        compare_at_price: '349.99',
        stock_quantity: 10,
        is_active: true,
        primary_image_url:
          'https://res.cloudinary.com/codealpha/image/upload/v1/products/headphones.webp'
      }
    ],
    [
      PROD_KEYBOARD_ID,
      {
        id: PROD_KEYBOARD_ID,
        category_id: CAT_ELECTRONICS_ID,
        name: 'Tactile Mechanical Keyboard',
        slug: 'tactile-mechanical-keyboard',
        sku: 'KB-MECH-002',
        price: '149.50',
        compare_at_price: null,
        stock_quantity: 5,
        is_active: true,
        primary_image_url:
          'https://res.cloudinary.com/codealpha/image/upload/v1/products/keyboard.webp'
      }
    ],
    [
      PROD_OUT_OF_STOCK_ID,
      {
        id: PROD_OUT_OF_STOCK_ID,
        category_id: CAT_ELECTRONICS_ID,
        name: 'Braided USB-C Coiled Cable',
        slug: 'braided-usb-c-coiled-cable',
        sku: 'ACC-CABLE-003',
        price: '39.00',
        compare_at_price: '49.00',
        stock_quantity: 0,
        is_active: true,
        primary_image_url: null
      }
    ],
    [
      PROD_INACTIVE_ID,
      {
        id: PROD_INACTIVE_ID,
        category_id: CAT_ELECTRONICS_ID,
        name: 'Archived Legacy Amplifier',
        slug: 'archived-legacy-amplifier',
        sku: 'AMP-LEGACY-999',
        price: '499.00',
        compare_at_price: null,
        stock_quantity: 4,
        is_active: false,
        primary_image_url: null
      }
    ]
  ]);

  const cartItems = new Map();
  const wishlistItems = new Map();

  // Per-user mutex simulating `SELECT id FROM users WHERE id = $1 FOR UPDATE`
  const userLocks = new Map();
  async function withUserLock(userId, fn) {
    const previous = userLocks.get(userId) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });
    userLocks.set(
      userId,
      previous.then(() => current)
    );
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  function buildUserCartRows(userId) {
    return [...cartItems.values()]
      .filter((ci) => ci.user_id === userId)
      .sort(
        (a, b) =>
          new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
      )
      .map((ci) => {
        const p = products.get(ci.product_id);
        const c = categories.get(p?.category_id);
        return {
          ...ci,
          product_name: p.name,
          product_slug: p.slug,
          product_sku: p.sku,
          product_price: p.price,
          stock_quantity: p.stock_quantity,
          product_is_active: p.is_active,
          category_is_active: c?.is_active ?? true,
          primary_image_url: p.primary_image_url
        };
      });
  }

  function buildUserWishlistRows(userId) {
    return [...wishlistItems.values()]
      .filter((wi) => wi.user_id === userId)
      .sort(
        (a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      )
      .map((wi) => {
        const p = products.get(wi.product_id);
        const c = categories.get(p?.category_id);
        return {
          ...wi,
          product_name: p.name,
          product_slug: p.slug,
          product_sku: p.sku,
          product_price: p.price,
          product_compare_at_price: p.compare_at_price,
          stock_quantity: p.stock_quantity,
          product_is_active: p.is_active,
          category_is_active: c?.is_active ?? true,
          primary_image_url: p.primary_image_url
        };
      });
  }

  const authRepository = {
    async findUserById(id) {
      return users.get(id) || null;
    },
    async findSessionById(sessionId) {
      return sessions.get(sessionId) || null;
    }
  };

  const cartWishlistRepository = {
    async getCartByUserId(userId) {
      return formatCartView(buildUserCartRows(userId));
    },

    async addItemToCart({ userId, productId, quantity }) {
      return withUserLock(userId, async () => {
        const product = products.get(productId);
        if (!product) {
          throw new AppError('Product not found', 404, {
            code: 'PRODUCT_NOT_FOUND'
          });
        }

        const cat = categories.get(product.category_id);
        if (!product.is_active || !cat?.is_active) {
          throw new AppError(
            'This product is inactive or unavailable and cannot be added to the cart',
            400,
            { code: 'PRODUCT_INACTIVE' }
          );
        }

        if (product.stock_quantity <= 0) {
          throw new AppError('This product is currently out of stock', 409, {
            code: 'PRODUCT_OUT_OF_STOCK'
          });
        }

        const existing = [...cartItems.values()].find(
          (ci) => ci.user_id === userId && ci.product_id === productId
        );

        const targetQuantity = existing
          ? existing.quantity + quantity
          : quantity;

        if (targetQuantity > MAX_CART_ITEM_QUANTITY) {
          throw new AppError(
            `Cart item quantity cannot exceed ${MAX_CART_ITEM_QUANTITY}`,
            400,
            { code: 'MAX_CART_QUANTITY_EXCEEDED' }
          );
        }

        if (targetQuantity > product.stock_quantity) {
          throw new AppError(
            `Requested quantity (${targetQuantity}) exceeds available stock (${product.stock_quantity}) for "${product.name}"`,
            409,
            { code: 'INSUFFICIENT_STOCK' }
          );
        }

        const now = new Date().toISOString();
        if (existing) {
          existing.quantity = targetQuantity;
          existing.added_unit_price = product.price;
          existing.updated_at = now;
        } else {
          const id = crypto.randomUUID();
          cartItems.set(id, {
            id,
            user_id: userId,
            product_id: productId,
            quantity: targetQuantity,
            added_unit_price: product.price,
            created_at: now,
            updated_at: now
          });
        }

        return formatCartView(buildUserCartRows(userId));
      });
    },

    async updateCartItemQuantity({ userId, itemId, quantity }) {
      return withUserLock(userId, async () => {
        const item = cartItems.get(itemId);
        if (!item || item.user_id !== userId) {
          throw new AppError('Cart item not found', 404, {
            code: 'CART_ITEM_NOT_FOUND'
          });
        }

        const product = products.get(item.product_id);
        const cat = categories.get(product?.category_id);
        if (!product || !product.is_active || !cat?.is_active) {
          throw new AppError(
            'This product is no longer active and cannot be updated. Please remove it from your cart.',
            400,
            { code: 'PRODUCT_INACTIVE' }
          );
        }

        if (product.stock_quantity <= 0) {
          throw new AppError('This product is currently out of stock', 409, {
            code: 'PRODUCT_OUT_OF_STOCK'
          });
        }

        if (quantity > product.stock_quantity) {
          throw new AppError(
            `Requested quantity (${quantity}) exceeds available stock (${product.stock_quantity}) for "${product.name}"`,
            409,
            { code: 'INSUFFICIENT_STOCK' }
          );
        }

        item.quantity = quantity;
        item.added_unit_price = product.price;
        item.updated_at = new Date().toISOString();

        return formatCartView(buildUserCartRows(userId));
      });
    },

    async removeCartItem({ userId, itemId }) {
      return withUserLock(userId, async () => {
        const item = cartItems.get(itemId);
        if (!item || item.user_id !== userId) {
          throw new AppError('Cart item not found', 404, {
            code: 'CART_ITEM_NOT_FOUND'
          });
        }

        cartItems.delete(itemId);
        return formatCartView(buildUserCartRows(userId));
      });
    },

    async clearCartByUserId(userId) {
      for (const [id, item] of cartItems.entries()) {
        if (item.user_id === userId) {
          cartItems.delete(id);
        }
      }
      return formatCartView([]);
    },

    async getWishlistByUserId(userId) {
      return formatWishlistView(buildUserWishlistRows(userId));
    },

    async addWishlistItem({ userId, productId }) {
      const product = products.get(productId);
      if (!product) {
        throw new AppError('Product not found', 404, {
          code: 'PRODUCT_NOT_FOUND'
        });
      }

      const cat = categories.get(product.category_id);
      if (!product.is_active || !cat?.is_active) {
        throw new AppError(
          'Inactive or unavailable products cannot be added to the wishlist',
          400,
          { code: 'PRODUCT_INACTIVE' }
        );
      }

      const duplicate = [...wishlistItems.values()].find(
        (wi) => wi.user_id === userId && wi.product_id === productId
      );
      if (duplicate) {
        throw new AppError('Product is already in your wishlist', 409, {
          code: 'WISHLIST_ITEM_ALREADY_EXISTS'
        });
      }

      const id = crypto.randomUUID();
      wishlistItems.set(id, {
        id,
        user_id: userId,
        product_id: productId,
        created_at: new Date().toISOString()
      });

      return formatWishlistView(buildUserWishlistRows(userId));
    },

    async removeWishlistItem({ userId, productId }) {
      const match = [...wishlistItems.values()].find(
        (wi) => wi.user_id === userId && wi.product_id === productId
      );
      if (!match) {
        throw new AppError('Product not found in your wishlist', 404, {
          code: 'WISHLIST_ITEM_NOT_FOUND'
        });
      }

      wishlistItems.delete(match.id);
      return formatWishlistView(buildUserWishlistRows(userId));
    },

    async clearWishlistByUserId(userId) {
      for (const [id, item] of wishlistItems.entries()) {
        if (item.user_id === userId) {
          wishlistItems.delete(id);
        }
      }
      return formatWishlistView([]);
    }
  };

  return {
    products,
    authRepository,
    cartWishlistRepository
  };
}

describe('Prompt 06 — Shopping Cart & Wishlist System (24 Scenarios)', () => {
  let app;
  let productsMap;
  let aliceToken;
  let bobToken;
  let csrfCookie;
  let csrfToken;

  beforeEach(async () => {
    const testEnv = createStatefulCartWishlistTestEnv();
    productsMap = testEnv.products;

    app = createApp({
      env: TEST_ENV,
      authRepository: testEnv.authRepository,
      cartWishlistRepository: testEnv.cartWishlistRepository
    });

    aliceToken = signAccessToken(
      {
        userId: ALICE_USER.id,
        role: 'CUSTOMER',
        sessionId: 'alice-session-001'
      },
      TEST_ENV
    );

    bobToken = signAccessToken(
      {
        userId: BOB_USER.id,
        role: 'CUSTOMER',
        sessionId: 'bob-session-002'
      },
      TEST_ENV
    );

    const csrfRes = await request(app).get('/api/auth/csrf');
    csrfToken = csrfRes.body.data.csrfToken;
    csrfCookie = csrfRes.headers['set-cookie']
      .find((c) => c.startsWith(`${CSRF_NONCE_COOKIE_NAME}=`))
      .split(';')[0];
  });

  function withAliceAuth(req) {
    return req.set('Cookie', [`${ACCESS_TOKEN_COOKIE_NAME}=${aliceToken}`]);
  }

  function withAliceMutation(req) {
    return req
      .set('Origin', TEST_ENV.FRONTEND_URL)
      .set('Cookie', [csrfCookie, `${ACCESS_TOKEN_COOKIE_NAME}=${aliceToken}`])
      .set('X-CSRF-Token', csrfToken);
  }

  function withBobAuth(req) {
    return req.set('Cookie', [`${ACCESS_TOKEN_COOKIE_NAME}=${bobToken}`]);
  }

  function withBobMutation(req) {
    return req
      .set('Origin', TEST_ENV.FRONTEND_URL)
      .set('Cookie', [csrfCookie, `${ACCESS_TOKEN_COOKIE_NAME}=${bobToken}`])
      .set('X-CSRF-Token', csrfToken);
  }

  // ---------------------------------------------------------------------------
  // 1. Unauthenticated access rejection
  // ---------------------------------------------------------------------------
  it('1. rejects unauthenticated access across all /api/cart and /api/wishlist endpoints with 401', async () => {
    const getCartRes = await request(app).get('/api/cart');
    expect(getCartRes.status).toBe(401);

    const postCartRes = await request(app)
      .post('/api/cart/items')
      .set('Origin', TEST_ENV.FRONTEND_URL)
      .set('Cookie', [csrfCookie])
      .set('X-CSRF-Token', csrfToken)
      .send({ productId: PROD_HEADPHONES_ID, quantity: 1 });
    expect(postCartRes.status).toBe(401);

    const getWishlistRes = await request(app).get('/api/wishlist');
    expect(getWishlistRes.status).toBe(401);

    const postWishlistRes = await request(app)
      .post('/api/wishlist/items')
      .set('Origin', TEST_ENV.FRONTEND_URL)
      .set('Cookie', [csrfCookie])
      .set('X-CSRF-Token', csrfToken)
      .send({ productId: PROD_HEADPHONES_ID });
    expect(postWishlistRes.status).toBe(401);
  });

  // ---------------------------------------------------------------------------
  // 2. Get empty cart
  // ---------------------------------------------------------------------------
  it('2. returns a well-structured empty cart with 0.00 subtotal for an authenticated customer', async () => {
    const res = await withAliceAuth(request(app).get('/api/cart'));

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.cart).toEqual({
      items: [],
      itemCount: 0,
      totalQuantity: 0,
      subtotal: '0.00',
      availableSubtotal: '0.00',
      hasPriceChanges: false,
      hasUnavailableItems: false,
      checkoutReady: false,
      notices: []
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Add a valid product & reject client-supplied price or userId
  // ---------------------------------------------------------------------------
  it('3. adds a valid active product using server catalog price and rejects client-supplied price or userId fields', async () => {
    // Attempt to supply forged price or userId -> rejected by .strict()
    const forgedRes = await withAliceMutation(
      request(app).post('/api/cart/items')
    ).send({
      productId: PROD_HEADPHONES_ID,
      quantity: 1,
      price: '0.01',
      userId: BOB_USER.id
    });
    expect(forgedRes.status).toBe(400);
    expect(forgedRes.body.message).toMatch(/unrecognized or restricted fields/i);

    const addRes = await withAliceMutation(
      request(app).post('/api/cart/items')
    ).send({
      productId: PROD_HEADPHONES_ID,
      quantity: 2
    });

    expect(addRes.status).toBe(200);
    expect(addRes.body.data.cart.itemCount).toBe(1);
    expect(addRes.body.data.cart.totalQuantity).toBe(2);
    expect(addRes.body.data.cart.subtotal).toBe('599.98');
    expect(addRes.body.data.cart.checkoutReady).toBe(true);
    expect(addRes.body.data.cart.items[0]).toMatchObject({
      productId: PROD_HEADPHONES_ID,
      productName: 'Studio Reference Headphones',
      productSlug: 'studio-reference-headphones',
      unitPrice: '299.99',
      quantity: 2,
      lineTotal: '599.98',
      availabilityStatus: 'AVAILABLE',
      isAvailable: true
    });

    // Verify product stock was NOT deducted when added to cart
    expect(productsMap.get(PROD_HEADPHONES_ID).stock_quantity).toBe(10);
  });

  // ---------------------------------------------------------------------------
  // 4. Add the same product again
  // ---------------------------------------------------------------------------
  it('4. increments quantity on the existing cart line when adding the same product again', async () => {
    await withAliceMutation(request(app).post('/api/cart/items')).send({
      productId: PROD_HEADPHONES_ID,
      quantity: 2
    });

    const secondAdd = await withAliceMutation(
      request(app).post('/api/cart/items')
    ).send({
      productId: PROD_HEADPHONES_ID,
      quantity: 3
    });

    expect(secondAdd.status).toBe(200);
    expect(secondAdd.body.data.cart.itemCount).toBe(1);
    expect(secondAdd.body.data.cart.totalQuantity).toBe(5);
    expect(secondAdd.body.data.cart.items[0].quantity).toBe(5);
    expect(secondAdd.body.data.cart.items[0].lineTotal).toBe('1499.95');
    expect(secondAdd.body.data.cart.subtotal).toBe('1499.95');
  });

  // ---------------------------------------------------------------------------
  // 5. Update quantity
  // ---------------------------------------------------------------------------
  it('5. updates cart item quantity and recalculates lineTotal and subtotal on PATCH /api/cart/items/:itemId', async () => {
    const addRes = await withAliceMutation(
      request(app).post('/api/cart/items')
    ).send({
      productId: PROD_KEYBOARD_ID,
      quantity: 1
    });

    const itemId = addRes.body.data.cart.items[0].id;

    const patchRes = await withAliceMutation(
      request(app).patch(`/api/cart/items/${itemId}`)
    ).send({
      quantity: 4
    });

    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.cart.items[0].quantity).toBe(4);
    expect(patchRes.body.data.cart.items[0].lineTotal).toBe('598.00');
    expect(patchRes.body.data.cart.subtotal).toBe('598.00');
  });

  // ---------------------------------------------------------------------------
  // 6. Reject zero quantity
  // ---------------------------------------------------------------------------
  it('6. rejects zero quantity on both add and update cart item endpoints with 400', async () => {
    const addZeroRes = await withAliceMutation(
      request(app).post('/api/cart/items')
    ).send({
      productId: PROD_HEADPHONES_ID,
      quantity: 0
    });
    expect(addZeroRes.status).toBe(400);

    const validAdd = await withAliceMutation(
      request(app).post('/api/cart/items')
    ).send({
      productId: PROD_HEADPHONES_ID,
      quantity: 1
    });
    const itemId = validAdd.body.data.cart.items[0].id;

    const patchZeroRes = await withAliceMutation(
      request(app).patch(`/api/cart/items/${itemId}`)
    ).send({
      quantity: 0
    });
    expect(patchZeroRes.status).toBe(400);
  });

  // ---------------------------------------------------------------------------
  // 7. Reject negative quantity
  // ---------------------------------------------------------------------------
  it('7. rejects negative quantities on both add and update cart item endpoints with 400', async () => {
    const addNegRes = await withAliceMutation(
      request(app).post('/api/cart/items')
    ).send({
      productId: PROD_HEADPHONES_ID,
      quantity: -2
    });
    expect(addNegRes.status).toBe(400);

    const validAdd = await withAliceMutation(
      request(app).post('/api/cart/items')
    ).send({
      productId: PROD_HEADPHONES_ID,
      quantity: 1
    });
    const itemId = validAdd.body.data.cart.items[0].id;

    const patchNegRes = await withAliceMutation(
      request(app).patch(`/api/cart/items/${itemId}`)
    ).send({
      quantity: -1
    });
    expect(patchNegRes.status).toBe(400);
  });

  // ---------------------------------------------------------------------------
  // 8. Reject unavailable / out-of-stock or non-existent product
  // ---------------------------------------------------------------------------
  it('8. rejects out-of-stock products (409) and non-existent products (404) when adding to cart', async () => {
    const outOfStockRes = await withAliceMutation(
      request(app).post('/api/cart/items')
    ).send({
      productId: PROD_OUT_OF_STOCK_ID,
      quantity: 1
    });
    expect(outOfStockRes.status).toBe(409);
    expect(outOfStockRes.body.message).toMatch(/out of stock/i);

    const missingProdRes = await withAliceMutation(
      request(app).post('/api/cart/items')
    ).send({
      productId: '99999999-9999-4999-8999-999999999999',
      quantity: 1
    });
    expect(missingProdRes.status).toBe(404);
    expect(missingProdRes.body.message).toMatch(/Product not found/i);
  });

  // ---------------------------------------------------------------------------
  // 9. Reject inactive product
  // ---------------------------------------------------------------------------
  it('9. rejects adding an inactive product to the cart with 400', async () => {
    const res = await withAliceMutation(
      request(app).post('/api/cart/items')
    ).send({
      productId: PROD_INACTIVE_ID,
      quantity: 1
    });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/inactive or unavailable/i);
  });

  // ---------------------------------------------------------------------------
  // 10. Reject quantity beyond stock
  // ---------------------------------------------------------------------------
  it('10. rejects initial add, cumulative add, and quantity update exceeding available stock with 409', async () => {
    // PROD_KEYBOARD_ID has stock_quantity = 5
    const initialExceed = await withAliceMutation(
      request(app).post('/api/cart/items')
    ).send({
      productId: PROD_KEYBOARD_ID,
      quantity: 6
    });
    expect(initialExceed.status).toBe(409);
    expect(initialExceed.body.message).toMatch(/exceeds available stock/i);

    const validAdd = await withAliceMutation(
      request(app).post('/api/cart/items')
    ).send({
      productId: PROD_KEYBOARD_ID,
      quantity: 4
    });
    expect(validAdd.status).toBe(200);
    const itemId = validAdd.body.data.cart.items[0].id;

    // Cumulative add: 4 + 2 = 6 > 5
    const cumulativeExceed = await withAliceMutation(
      request(app).post('/api/cart/items')
    ).send({
      productId: PROD_KEYBOARD_ID,
      quantity: 2
    });
    expect(cumulativeExceed.status).toBe(409);

    // Update quantity: 7 > 5
    const updateExceed = await withAliceMutation(
      request(app).patch(`/api/cart/items/${itemId}`)
    ).send({
      quantity: 7
    });
    expect(updateExceed.status).toBe(409);
  });

  // ---------------------------------------------------------------------------
  // 11. Remove cart item
  // ---------------------------------------------------------------------------
  it('11. removes a single cart item on DELETE /api/cart/items/:itemId and returns 404 for unknown item IDs', async () => {
    const add1 = await withAliceMutation(
      request(app).post('/api/cart/items')
    ).send({ productId: PROD_HEADPHONES_ID, quantity: 1 });
    await withAliceMutation(request(app).post('/api/cart/items')).send({
      productId: PROD_KEYBOARD_ID,
      quantity: 2
    });

    const firstItemId = add1.body.data.cart.items[0].id;

    const delRes = await withAliceMutation(
      request(app).delete(`/api/cart/items/${firstItemId}`)
    );
    expect(delRes.status).toBe(200);
    expect(delRes.body.data.cart.itemCount).toBe(1);
    expect(delRes.body.data.cart.items[0].productId).toBe(PROD_KEYBOARD_ID);
    expect(delRes.body.data.cart.subtotal).toBe('299.00');

    // Deleting the same item again returns 404
    const delAgain = await withAliceMutation(
      request(app).delete(`/api/cart/items/${firstItemId}`)
    );
    expect(delAgain.status).toBe(404);
  });

  // ---------------------------------------------------------------------------
  // 12. Clear cart
  // ---------------------------------------------------------------------------
  it('12. clears all items from the authenticated user cart without affecting other users', async () => {
    await withAliceMutation(request(app).post('/api/cart/items')).send({
      productId: PROD_HEADPHONES_ID,
      quantity: 1
    });
    await withBobMutation(request(app).post('/api/cart/items')).send({
      productId: PROD_KEYBOARD_ID,
      quantity: 2
    });

    const clearAliceRes = await withAliceMutation(
      request(app).delete('/api/cart')
    );
    expect(clearAliceRes.status).toBe(200);
    expect(clearAliceRes.body.data.cart.itemCount).toBe(0);
    expect(clearAliceRes.body.data.cart.subtotal).toBe('0.00');

    // Bob's cart must remain untouched
    const bobCartRes = await withBobAuth(request(app).get('/api/cart'));
    expect(bobCartRes.body.data.cart.itemCount).toBe(1);
    expect(bobCartRes.body.data.cart.subtotal).toBe('299.00');
  });

  // ---------------------------------------------------------------------------
  // 13. Prevent cross-user cart access
  // ---------------------------------------------------------------------------
  it('13. prevents a customer from viewing, updating, or deleting another customer cart item (IDOR protection)', async () => {
    const aliceAdd = await withAliceMutation(
      request(app).post('/api/cart/items')
    ).send({
      productId: PROD_HEADPHONES_ID,
      quantity: 1
    });
    const aliceItemId = aliceAdd.body.data.cart.items[0].id;

    // Bob attempts to PATCH Alice's cart item
    const bobPatchRes = await withBobMutation(
      request(app).patch(`/api/cart/items/${aliceItemId}`)
    ).send({ quantity: 5 });
    expect(bobPatchRes.status).toBe(404);

    // Bob attempts to DELETE Alice's cart item
    const bobDeleteRes = await withBobMutation(
      request(app).delete(`/api/cart/items/${aliceItemId}`)
    );
    expect(bobDeleteRes.status).toBe(404);

    // Verify Alice's cart item is completely unchanged
    const aliceCart = await withAliceAuth(request(app).get('/api/cart'));
    expect(aliceCart.body.data.cart.items[0].quantity).toBe(1);
  });

  // ---------------------------------------------------------------------------
  // 14. Recalculate totals using current product prices
  // ---------------------------------------------------------------------------
  it('14. calculates multi-item lineTotals and subtotals using exact integer-cent arithmetic', async () => {
    await withAliceMutation(request(app).post('/api/cart/items')).send({
      productId: PROD_HEADPHONES_ID, // 299.99 * 3 = 899.97
      quantity: 3
    });
    const res = await withAliceMutation(
      request(app).post('/api/cart/items')
    ).send({
      productId: PROD_KEYBOARD_ID, // 149.50 * 2 = 299.00
      quantity: 2
    });

    expect(res.status).toBe(200);
    expect(res.body.data.cart.itemCount).toBe(2);
    expect(res.body.data.cart.totalQuantity).toBe(5);
    expect(res.body.data.cart.subtotal).toBe('1198.97');
    expect(res.body.data.cart.availableSubtotal).toBe('1198.97');
  });

  // ---------------------------------------------------------------------------
  // 15. Handle product price changes and post-addition product unavailability
  // ---------------------------------------------------------------------------
  it('15. detects catalog price changes and gracefully reports items that became unavailable after being added', async () => {
    await withAliceMutation(request(app).post('/api/cart/items')).send({
      productId: PROD_HEADPHONES_ID, // added at 299.99
      quantity: 2
    });
    await withAliceMutation(request(app).post('/api/cart/items')).send({
      productId: PROD_KEYBOARD_ID, // added at 149.50
      quantity: 1
    });

    // Simulate catalog price change on Headphones (299.99 -> 279.99)
    // and Keyboard going out of stock (stock_quantity -> 0)
    productsMap.get(PROD_HEADPHONES_ID).price = '279.99';
    productsMap.get(PROD_KEYBOARD_ID).stock_quantity = 0;

    const cartRes = await withAliceAuth(request(app).get('/api/cart'));
    expect(cartRes.status).toBe(200);

    const cart = cartRes.body.data.cart;
    expect(cart.hasPriceChanges).toBe(true);
    expect(cart.hasUnavailableItems).toBe(true);
    expect(cart.checkoutReady).toBe(false);
    expect(cart.subtotal).toBe('709.48'); // (279.99 * 2) + 149.50
    expect(cart.availableSubtotal).toBe('559.98'); // only available item

    const headphonesItem = cart.items.find(
      (i) => i.productId === PROD_HEADPHONES_ID
    );
    expect(headphonesItem).toMatchObject({
      unitPrice: '279.99',
      addedUnitPrice: '299.99',
      priceChanged: true,
      lineTotal: '559.98',
      availabilityStatus: 'AVAILABLE',
      isAvailable: true
    });
    expect(headphonesItem.priceChangeNotice).toMatch(
      /changed from \$299\.99 to \$279\.99/i
    );

    const keyboardItem = cart.items.find(
      (i) => i.productId === PROD_KEYBOARD_ID
    );
    expect(keyboardItem).toMatchObject({
      availabilityStatus: 'OUT_OF_STOCK',
      isAvailable: false
    });
  });

  // ---------------------------------------------------------------------------
  // 16. Handle concurrent cart updates safely
  // ---------------------------------------------------------------------------
  it('16. serializes concurrent add-to-cart requests so combined quantity cannot exceed available stock', async () => {
    // PROD_KEYBOARD_ID has stock_quantity = 5.
    // Fire two concurrent +3 additions for Alice; one must succeed (qty=3) and the other must fail with 409 (3+3=6 > 5).
    const [resA, resB] = await Promise.all([
      withAliceMutation(request(app).post('/api/cart/items')).send({
        productId: PROD_KEYBOARD_ID,
        quantity: 3
      }),
      withAliceMutation(request(app).post('/api/cart/items')).send({
        productId: PROD_KEYBOARD_ID,
        quantity: 3
      })
    ]);

    const statuses = [resA.status, resB.status].sort();
    expect(statuses).toEqual([200, 409]);

    const finalCart = await withAliceAuth(request(app).get('/api/cart'));
    expect(finalCart.body.data.cart.items[0].quantity).toBe(3);
  });

  // ---------------------------------------------------------------------------
  // 17. Get empty wishlist
  // ---------------------------------------------------------------------------
  it('17. returns an empty wishlist on GET /api/wishlist for an authenticated user', async () => {
    const res = await withAliceAuth(request(app).get('/api/wishlist'));

    expect(res.status).toBe(200);
    expect(res.body.data.wishlist).toEqual({
      items: [],
      itemCount: 0
    });
  });

  // ---------------------------------------------------------------------------
  // 18. Add product to wishlist (and reject inactive product)
  // ---------------------------------------------------------------------------
  it('18. adds an active product to the wishlist (201) and rejects inactive products (400)', async () => {
    const inactiveRes = await withAliceMutation(
      request(app).post('/api/wishlist/items')
    ).send({
      productId: PROD_INACTIVE_ID
    });
    expect(inactiveRes.status).toBe(400);

    const addRes = await withAliceMutation(
      request(app).post('/api/wishlist/items')
    ).send({
      productId: PROD_HEADPHONES_ID
    });

    expect(addRes.status).toBe(201);
    expect(addRes.body.data.wishlist.itemCount).toBe(1);
    expect(addRes.body.data.wishlist.items[0]).toMatchObject({
      productId: PROD_HEADPHONES_ID,
      productName: 'Studio Reference Headphones',
      unitPrice: '299.99',
      availabilityStatus: 'AVAILABLE',
      isAvailable: true
    });
  });

  // ---------------------------------------------------------------------------
  // 19. Prevent duplicate wishlist entries
  // ---------------------------------------------------------------------------
  it('19. prevents duplicate entries in a customer wishlist with 409 Conflict', async () => {
    await withAliceMutation(request(app).post('/api/wishlist/items')).send({
      productId: PROD_HEADPHONES_ID
    });

    const dupRes = await withAliceMutation(
      request(app).post('/api/wishlist/items')
    ).send({
      productId: PROD_HEADPHONES_ID
    });

    expect(dupRes.status).toBe(409);
    expect(dupRes.body.message).toMatch(/already in your wishlist/i);
  });

  // ---------------------------------------------------------------------------
  // 20. Remove product from wishlist
  // ---------------------------------------------------------------------------
  it('20. removes a product from the wishlist on DELETE /api/wishlist/items/:productId', async () => {
    await withAliceMutation(request(app).post('/api/wishlist/items')).send({
      productId: PROD_HEADPHONES_ID
    });

    const delRes = await withAliceMutation(
      request(app).delete(`/api/wishlist/items/${PROD_HEADPHONES_ID}`)
    );
    expect(delRes.status).toBe(200);
    expect(delRes.body.data.wishlist.itemCount).toBe(0);

    const delAgain = await withAliceMutation(
      request(app).delete(`/api/wishlist/items/${PROD_HEADPHONES_ID}`)
    );
    expect(delAgain.status).toBe(404);
  });

  // ---------------------------------------------------------------------------
  // 21. Clear wishlist
  // ---------------------------------------------------------------------------
  it('21. clears the authenticated customer wishlist on DELETE /api/wishlist', async () => {
    await withAliceMutation(request(app).post('/api/wishlist/items')).send({
      productId: PROD_HEADPHONES_ID
    });
    await withAliceMutation(request(app).post('/api/wishlist/items')).send({
      productId: PROD_KEYBOARD_ID
    });

    const clearRes = await withAliceMutation(
      request(app).delete('/api/wishlist')
    );
    expect(clearRes.status).toBe(200);
    expect(clearRes.body.data.wishlist.itemCount).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // 22. Prevent cross-user wishlist access
  // ---------------------------------------------------------------------------
  it('22. isolates wishlists between users and prevents cross-user deletion', async () => {
    await withAliceMutation(request(app).post('/api/wishlist/items')).send({
      productId: PROD_HEADPHONES_ID
    });

    // Bob's wishlist is empty
    const bobList = await withBobAuth(request(app).get('/api/wishlist'));
    expect(bobList.body.data.wishlist.itemCount).toBe(0);

    // Bob tries to delete Alice's wishlisted product from his own scope -> 404
    const bobDel = await withBobMutation(
      request(app).delete(`/api/wishlist/items/${PROD_HEADPHONES_ID}`)
    );
    expect(bobDel.status).toBe(404);

    // Alice's wishlist still has the item
    const aliceList = await withAliceAuth(request(app).get('/api/wishlist'));
    expect(aliceList.body.data.wishlist.itemCount).toBe(1);
  });

  // ---------------------------------------------------------------------------
  // 23. Handle unavailable products in wishlist safely
  // ---------------------------------------------------------------------------
  it('23. handles wishlisted products that later become deactivated or out of stock gracefully', async () => {
    await withAliceMutation(request(app).post('/api/wishlist/items')).send({
      productId: PROD_HEADPHONES_ID
    });
    await withAliceMutation(request(app).post('/api/wishlist/items')).send({
      productId: PROD_KEYBOARD_ID
    });

    // Deactivate headphones and set keyboard stock to 0
    productsMap.get(PROD_HEADPHONES_ID).is_active = false;
    productsMap.get(PROD_KEYBOARD_ID).stock_quantity = 0;

    const res = await withAliceAuth(request(app).get('/api/wishlist'));
    expect(res.status).toBe(200);
    expect(res.body.data.wishlist.itemCount).toBe(2);

    const headphonesItem = res.body.data.wishlist.items.find(
      (i) => i.productId === PROD_HEADPHONES_ID
    );
    expect(headphonesItem).toMatchObject({
      isActive: false,
      availabilityStatus: 'INACTIVE',
      isAvailable: false
    });

    const keyboardItem = res.body.data.wishlist.items.find(
      (i) => i.productId === PROD_KEYBOARD_ID
    );
    expect(keyboardItem).toMatchObject({
      isActive: true,
      inStock: false,
      availabilityStatus: 'OUT_OF_STOCK',
      isAvailable: false
    });
  });

  // ---------------------------------------------------------------------------
  // 24. PostgreSQL SQL Repository Verification (createPgCartWishlistRepository)
  // ---------------------------------------------------------------------------
  it('24. executes parameterized SQL queries, FOR UPDATE locks, and 23505 unique constraint mapping in createPgCartWishlistRepository', async () => {
    const executedSql = [];
    const mockClient = {
      query: vi.fn(async (sql, params) => {
        executedSql.push({ sql: sql.trim(), params });
        if (sql.includes('FROM users WHERE id = $1 FOR UPDATE')) {
          return { rows: [{ id: ALICE_USER.id }] };
        }
        if (sql.includes('FROM products p') && sql.includes('FOR UPDATE')) {
          return {
            rows: [
              {
                id: PROD_HEADPHONES_ID,
                name: 'Studio Reference Headphones',
                slug: 'studio-reference-headphones',
                sku: 'AUDIO-REF-001',
                price: '299.99',
                stock_quantity: 8,
                product_is_active: true,
                category_is_active: true
              }
            ]
          };
        }
        if (sql.includes('FROM cart_items') && sql.includes('FOR UPDATE')) {
          return { rows: [] };
        }
        if (sql.includes('FROM cart_items ci')) {
          return {
            rows: [
              {
                id: 'ci-001',
                user_id: ALICE_USER.id,
                product_id: PROD_HEADPHONES_ID,
                quantity: 2,
                added_unit_price: '299.99',
                product_name: 'Studio Reference Headphones',
                product_slug: 'studio-reference-headphones',
                product_sku: 'AUDIO-REF-001',
                product_price: '299.99',
                stock_quantity: 8,
                product_is_active: true,
                category_is_active: true,
                primary_image_url: null
              }
            ]
          };
        }
        if (sql.includes('INSERT INTO wishlist_items')) {
          const dupErr = new Error('duplicate key value');
          dupErr.code = '23505';
          throw dupErr;
        }
        if (sql.includes('FROM products p')) {
          return {
            rows: [
              {
                id: PROD_HEADPHONES_ID,
                product_is_active: true,
                category_is_active: true
              }
            ]
          };
        }
        return { rows: [], rowCount: 1 };
      }),
      release: vi.fn()
    };

    const mockPool = {
      query: mockClient.query,
      connect: vi.fn().mockResolvedValue(mockClient)
    };

    const pgRepo = createPgCartWishlistRepository(mockPool);

    const cart = await pgRepo.addItemToCart({
      userId: ALICE_USER.id,
      productId: PROD_HEADPHONES_ID,
      quantity: 2
    });

    expect(cart.subtotal).toBe('599.98');
    expect(executedSql.some((q) => q.sql.includes('FOR UPDATE'))).toBe(true);
    expect(executedSql.some((q) => q.sql === 'COMMIT')).toBe(true);

    await expect(
      pgRepo.addWishlistItem({
        userId: ALICE_USER.id,
        productId: PROD_HEADPHONES_ID
      })
    ).rejects.toThrow(/already in your wishlist/i);
  });
});
