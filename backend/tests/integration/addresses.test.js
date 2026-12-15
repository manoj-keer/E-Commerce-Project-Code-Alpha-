import crypto from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { validateEnv } from '../../src/config/env.js';
import {
  createPgAddressRepository,
  formatAddressRow
} from '../../src/models/address.model.js';
import { fromIntegerCents, toIntegerCents } from '../../src/models/base.model.js';
import {
  formatOrderRow,
  generateOrderNumber
} from '../../src/models/order.model.js';
import { AppError } from '../../src/utils/app-error.js';
import {
  ACCESS_TOKEN_COOKIE_NAME,
  CSRF_NONCE_COOKIE_NAME
} from '../../src/utils/cookies.js';
import { signAccessToken } from '../../src/utils/tokens.js';

const TEST_ENV = validateEnv({
  NODE_ENV: 'test',
  PORT: '3000',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/codealpha_test',
  FRONTEND_URL: 'http://localhost:3000',
  JWT_ACCESS_SECRET: 'addr_test_access_secret_at_least_32_characters_001',
  JWT_REFRESH_SECRET: 'addr_test_refresh_secret_at_least_32_characters_002',
  COOKIE_SECRET: 'addr_test_cookie_secret_at_least_32_characters_003',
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
  is_active: true
};

const BOB_USER = {
  id: '22222222-2222-4222-8222-222222222222',
  full_name: 'Bob Customer',
  email: 'bob@codealpha.store',
  role: 'CUSTOMER',
  is_active: true
};

const PROD_HEADPHONES_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

/**
 * Isolated stateful transactional test harness sharing the same `addresses` store
 * between `addressRepository` and `orderRepository` to prove end-to-end address
 * CRUD, atomic default switching, concurrency safety, and checkout snapshot integrity.
 */
function createAddressAndCheckoutTestEnv() {
  const users = new Map([
    [ALICE_USER.id, ALICE_USER],
    [BOB_USER.id, BOB_USER]
  ]);

  const sessions = new Map([
    [
      'alice-session-addr-1',
      {
        id: 'alice-session-addr-1',
        user_id: ALICE_USER.id,
        token_family_id: 'fam-alice',
        revoked_at: null,
        expires_at: new Date(Date.now() + 3600000).toISOString()
      }
    ],
    [
      'bob-session-addr-2',
      {
        id: 'bob-session-addr-2',
        user_id: BOB_USER.id,
        token_family_id: 'fam-bob',
        revoked_at: null,
        expires_at: new Date(Date.now() + 3600000).toISOString()
      }
    ]
  ]);

  const addresses = new Map();
  const products = new Map([
    [
      PROD_HEADPHONES_ID,
      {
        id: PROD_HEADPHONES_ID,
        name: 'Studio Reference Headphones',
        slug: 'studio-reference-headphones',
        sku: 'AUDIO-REF-001',
        price: '250.00',
        stock_quantity: 10,
        is_active: true,
        primary_image_url:
          'https://res.cloudinary.com/codealpha/image/upload/v1/headphones.webp'
      }
    ]
  ]);
  const cartItems = new Map();
  const orders = new Map();
  const orderItems = new Map();
  const orderStatusHistory = [];

  let clockOffsetMs = 0;
  function nextIsoNow() {
    clockOffsetMs += 1000;
    return new Date(Date.now() + clockOffsetMs).toISOString();
  }

  let txLock = Promise.resolve();
  async function withSerializedTx(fn) {
    const previous = txLock;
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });
    txLock = previous.then(() => current);
    await previous;

    const addressesBackup = new Map(
      [...addresses.entries()].map(([k, v]) => [k, { ...v }])
    );
    const productsBackup = new Map(
      [...products.entries()].map(([k, v]) => [k, { ...v }])
    );
    const cartBackup = new Map(
      [...cartItems.entries()].map(([k, v]) => [k, { ...v }])
    );
    const ordersBackup = new Map(
      [...orders.entries()].map(([k, v]) => [k, { ...v }])
    );
    const orderItemsBackup = new Map(
      [...orderItems.entries()].map(([k, v]) => [k, { ...v }])
    );

    try {
      const result = await fn();
      // Enforce PostgreSQL partial unique index invariant: at most one default per user
      const defaultsPerUser = new Map();
      for (const addr of addresses.values()) {
        if (addr.is_default) {
          const count = (defaultsPerUser.get(addr.user_id) || 0) + 1;
          if (count > 1) {
            throw new Error(
              'Unique constraint violation: idx_addresses_single_default_per_user'
            );
          }
          defaultsPerUser.set(addr.user_id, count);
        }
      }
      return result;
    } catch (err) {
      addresses.clear();
      for (const [k, v] of addressesBackup) addresses.set(k, v);
      products.clear();
      for (const [k, v] of productsBackup) products.set(k, v);
      cartItems.clear();
      for (const [k, v] of cartBackup) cartItems.set(k, v);
      orders.clear();
      for (const [k, v] of ordersBackup) orders.set(k, v);
      orderItems.clear();
      for (const [k, v] of orderItemsBackup) orderItems.set(k, v);
      throw err;
    } finally {
      release();
    }
  }

  function addCartItemHelper(userId, productId, quantity) {
    const prod = products.get(productId);
    const id = crypto.randomUUID();
    const now = nextIsoNow();
    cartItems.set(id, {
      id,
      user_id: userId,
      product_id: productId,
      quantity,
      added_unit_price: prod.price,
      created_at: now,
      updated_at: now
    });
    return id;
  }

  const authRepository = {
    async findUserById(id) {
      return users.get(id) || null;
    },
    async findSessionById(sessionId) {
      return sessions.get(sessionId) || null;
    }
  };

  const addressRepository = {
    async listAddressesByUserId(userId) {
      return [...addresses.values()]
        .filter((a) => a.user_id === userId)
        .sort((a, b) => {
          if (a.is_default !== b.is_default) return a.is_default ? -1 : 1;
          return (
            new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
          );
        })
        .map(formatAddressRow);
    },

    async findAddressByIdForUser(addressId, userId) {
      const row = addresses.get(addressId);
      if (!row || row.user_id !== userId) return null;
      return formatAddressRow(row);
    },

    async createAddress({
      userId,
      recipientName,
      phone,
      addressLine1,
      addressLine2 = null,
      city,
      state,
      postalCode,
      country,
      isDefault = false
    }) {
      return withSerializedTx(async () => {
        const userAddresses = [...addresses.values()].filter(
          (a) => a.user_id === userId
        );
        const effectiveIsDefault =
          userAddresses.length === 0 ? true : Boolean(isDefault);

        if (effectiveIsDefault && userAddresses.length > 0) {
          for (const existing of userAddresses) {
            if (existing.is_default) {
              existing.is_default = false;
              existing.updated_at = nextIsoNow();
            }
          }
        }

        const now = nextIsoNow();
        const row = {
          id: crypto.randomUUID(),
          user_id: userId,
          recipient_name: recipientName,
          phone,
          address_line_1: addressLine1,
          address_line_2: addressLine2 ?? null,
          city,
          state,
          postal_code: postalCode,
          country,
          is_default: effectiveIsDefault,
          created_at: now,
          updated_at: now
        };
        addresses.set(row.id, row);
        return formatAddressRow(row);
      });
    },

    async updateAddress({ userId, addressId, updates }) {
      return withSerializedTx(async () => {
        const existing = addresses.get(addressId);
        if (!existing || existing.user_id !== userId) {
          throw new AppError('Address not found', 404, {
            code: 'ADDRESS_NOT_FOUND'
          });
        }

        if (updates.isDefault === true && !existing.is_default) {
          for (const other of addresses.values()) {
            if (
              other.user_id === userId &&
              other.is_default &&
              other.id !== addressId
            ) {
              other.is_default = false;
              other.updated_at = nextIsoNow();
            }
          }
        }

        if (updates.recipientName !== undefined)
          existing.recipient_name = updates.recipientName;
        if (updates.phone !== undefined) existing.phone = updates.phone;
        if (updates.addressLine1 !== undefined)
          existing.address_line_1 = updates.addressLine1;
        if (updates.addressLine2 !== undefined)
          existing.address_line_2 = updates.addressLine2;
        if (updates.city !== undefined) existing.city = updates.city;
        if (updates.state !== undefined) existing.state = updates.state;
        if (updates.postalCode !== undefined)
          existing.postal_code = updates.postalCode;
        if (updates.country !== undefined) existing.country = updates.country;
        if (updates.isDefault !== undefined)
          existing.is_default = updates.isDefault;
        existing.updated_at = nextIsoNow();

        return formatAddressRow(existing);
      });
    },

    async deleteAddress({ userId, addressId }) {
      return withSerializedTx(async () => {
        const existing = addresses.get(addressId);
        if (!existing || existing.user_id !== userId) {
          throw new AppError('Address not found', 404, {
            code: 'ADDRESS_NOT_FOUND'
          });
        }

        const wasDefault = existing.is_default;
        addresses.delete(addressId);

        // Mirror PostgreSQL FK `ON DELETE SET NULL` on orders.shipping_address_id
        for (const order of orders.values()) {
          if (order.shipping_address_id === addressId) {
            order.shipping_address_id = null;
          }
        }

        let promotedDefaultAddressId = null;
        if (wasDefault) {
          const remaining = [...addresses.values()]
            .filter((a) => a.user_id === userId)
            .sort(
              (a, b) =>
                new Date(b.updated_at).getTime() -
                new Date(a.updated_at).getTime()
            );
          if (remaining.length > 0) {
            remaining[0].is_default = true;
            remaining[0].updated_at = nextIsoNow();
            promotedDefaultAddressId = remaining[0].id;
          }
        }

        return {
          deletedAddressId: addressId,
          promotedDefaultAddressId
        };
      });
    }
  };

  function hydrateOrder(orderRow) {
    if (!orderRow) return null;
    const user = users.get(orderRow.user_id);
    const items = [...orderItems.values()].filter(
      (oi) => oi.order_id === orderRow.id
    );
    const statusHistory = orderStatusHistory.filter(
      (h) => h.order_id === orderRow.id
    );
    return formatOrderRow(
      {
        ...orderRow,
        customer_full_name: user?.full_name,
        customer_email: user?.email
      },
      { items, statusHistory }
    );
  }

  const orderRepository = {
    async validateCheckoutState({ userId, addressId, paymentMethod = 'COD' }) {
      const addressRow = addresses.get(addressId);
      if (!addressRow || addressRow.user_id !== userId) {
        throw new AppError('Delivery address not found for this customer', 404, {
          code: 'ADDRESS_NOT_FOUND'
        });
      }

      const userCart = [...cartItems.values()].filter(
        (ci) => ci.user_id === userId
      );
      if (userCart.length === 0) {
        throw new AppError('Cannot checkout with an empty shopping cart', 400, {
          code: 'EMPTY_CART'
        });
      }

      let subtotalCents = 0;
      const items = userCart.map((ci) => {
        const p = products.get(ci.product_id);
        const unitCents = toIntegerCents(p.price);
        const lineCents = unitCents * ci.quantity;
        subtotalCents += lineCents;
        return {
          cartItemId: ci.id,
          productId: p.id,
          productName: p.name,
          quantity: ci.quantity,
          unitPrice: fromIntegerCents(unitCents),
          lineTotal: fromIntegerCents(lineCents)
        };
      });

      return {
        checkoutReady: true,
        address: formatAddressRow(addressRow),
        items,
        summary: {
          itemCount: items.length,
          totalQuantity: items.reduce((a, b) => a + b.quantity, 0),
          subtotal: fromIntegerCents(subtotalCents),
          discountAmount: '0.00',
          shippingAmount: '0.00',
          totalAmount: fromIntegerCents(subtotalCents),
          paymentMethod
        }
      };
    },

    async createOrderFromCart({ userId, addressId, paymentMethod = 'COD' }) {
      return withSerializedTx(async () => {
        const addressRow = addresses.get(addressId);
        if (!addressRow || addressRow.user_id !== userId) {
          throw new AppError(
            'Delivery address not found for this customer',
            404,
            { code: 'ADDRESS_NOT_FOUND' }
          );
        }

        const userCart = [...cartItems.values()].filter(
          (ci) => ci.user_id === userId
        );
        if (userCart.length === 0) {
          throw new AppError(
            'Cannot checkout with an empty shopping cart',
            400,
            { code: 'EMPTY_CART' }
          );
        }

        let subtotalCents = 0;
        const lines = [];
        for (const ci of userCart) {
          const prod = products.get(ci.product_id);
          const unitCents = toIntegerCents(prod.price);
          const lineCents = unitCents * ci.quantity;
          subtotalCents += lineCents;
          prod.stock_quantity -= ci.quantity;
          lines.push({
            productId: prod.id,
            productNameSnapshot: prod.name,
            skuSnapshot: prod.sku,
            imageUrlSnapshot: prod.primary_image_url,
            unitPrice: fromIntegerCents(unitCents),
            quantity: ci.quantity,
            lineTotal: fromIntegerCents(lineCents)
          });
        }

        const now = nextIsoNow();
        const orderId = crypto.randomUUID();
        const orderRow = {
          id: orderId,
          user_id: userId,
          shipping_address_id: addressRow.id,
          shipping_address_snapshot: {
            recipient_name: addressRow.recipient_name,
            phone: addressRow.phone,
            address_line_1: addressRow.address_line_1,
            address_line_2: addressRow.address_line_2 || null,
            city: addressRow.city,
            state: addressRow.state,
            postal_code: addressRow.postal_code,
            country: addressRow.country
          },
          order_number: generateOrderNumber(),
          subtotal: fromIntegerCents(subtotalCents),
          discount_amount: '0.00',
          shipping_amount: '0.00',
          total_amount: fromIntegerCents(subtotalCents),
          payment_method: paymentMethod,
          payment_status: 'PENDING',
          order_status: 'PENDING',
          created_at: now,
          updated_at: now
        };
        orders.set(orderId, orderRow);

        for (const line of lines) {
          const itemId = crypto.randomUUID();
          orderItems.set(itemId, {
            id: itemId,
            order_id: orderId,
            product_id: line.productId,
            product_name_snapshot: line.productNameSnapshot,
            sku_snapshot: line.skuSnapshot,
            image_url_snapshot: line.imageUrlSnapshot,
            unit_price: line.unitPrice,
            quantity: line.quantity,
            line_total: line.lineTotal,
            created_at: now
          });
        }

        orderStatusHistory.push({
          id: crypto.randomUUID(),
          order_id: orderId,
          actor_user_id: userId,
          actor_role: 'CUSTOMER',
          previous_order_status: null,
          new_order_status: 'PENDING',
          previous_payment_status: null,
          new_payment_status: 'PENDING',
          note: 'Order created via Cash on Delivery (COD)',
          created_at: now
        });

        for (const [cid, ci] of cartItems.entries()) {
          if (ci.user_id === userId) cartItems.delete(cid);
        }

        return {
          order: hydrateOrder(orderRow),
          idempotentReplay: false
        };
      });
    },

    async findOrderWithDetails(orderId, { userId } = {}) {
      const row = orders.get(orderId);
      if (!row) return null;
      if (userId && row.user_id !== userId) return null;
      return hydrateOrder(row);
    }
  };

  return {
    addresses,
    orders,
    addCartItemHelper,
    authRepository,
    addressRepository,
    orderRepository
  };
}

describe('Prompt 12 — Customer Address Management API & Checkout Integration Suite', () => {
  let app;
  let testEnv;
  let aliceToken;
  let bobToken;
  let csrfCookie;
  let csrfToken;

  const sampleAddressPayload = {
    recipientName: 'Alice Lovelace',
    phone: '+1 (206) 555-0101',
    addressLine1: '100 Analytical Engine Blvd',
    addressLine2: 'Apt 4B',
    city: 'Seattle',
    state: 'WA',
    postalCode: '98101',
    country: 'United States'
  };

  beforeEach(async () => {
    testEnv = createAddressAndCheckoutTestEnv();
    app = createApp({
      env: TEST_ENV,
      authRepository: testEnv.authRepository,
      addressRepository: testEnv.addressRepository,
      orderRepository: testEnv.orderRepository,
      serveStaticFrontend: false
    });

    aliceToken = signAccessToken(
      {
        userId: ALICE_USER.id,
        role: 'CUSTOMER',
        sessionId: 'alice-session-addr-1'
      },
      TEST_ENV
    );
    bobToken = signAccessToken(
      {
        userId: BOB_USER.id,
        role: 'CUSTOMER',
        sessionId: 'bob-session-addr-2'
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
  // 1. Authentication & CSRF Protection
  // ---------------------------------------------------------------------------
  it('1. rejects unauthenticated requests on all four /api/addresses endpoints (401)', async () => {
    const fakeId = '99999999-9999-4999-8999-999999999999';

    expect((await request(app).get('/api/addresses')).status).toBe(401);
    expect(
      (await request(app).post('/api/addresses').send(sampleAddressPayload))
        .status
    ).toBe(401);
    expect(
      (
        await request(app)
          .patch(`/api/addresses/${fakeId}`)
          .send({ city: 'Tacoma' })
      ).status
    ).toBe(401);
    expect((await request(app).delete(`/api/addresses/${fakeId}`)).status).toBe(
      401
    );
  });

  it('2. rejects authenticated state-changing address requests with missing or invalid CSRF token (403)', async () => {
    const missingTokenRes = await request(app)
      .post('/api/addresses')
      .set('Origin', TEST_ENV.FRONTEND_URL)
      .set('Cookie', [csrfCookie, `${ACCESS_TOKEN_COOKIE_NAME}=${aliceToken}`])
      .send(sampleAddressPayload);
    expect(missingTokenRes.status).toBe(403);
    expect(missingTokenRes.body.message).toMatch(/CSRF/i);

    const invalidTokenRes = await request(app)
      .post('/api/addresses')
      .set('Origin', TEST_ENV.FRONTEND_URL)
      .set('Cookie', [csrfCookie, `${ACCESS_TOKEN_COOKIE_NAME}=${aliceToken}`])
      .set('X-CSRF-Token', `${csrfToken}-corrupted`)
      .send(sampleAddressPayload);
    expect(invalidTokenRes.status).toBe(403);
    expect(invalidTokenRes.body.message).toMatch(/CSRF/i);
  });

  // ---------------------------------------------------------------------------
  // 2. Address CRUD & Strict Input Validation
  // ---------------------------------------------------------------------------
  it('3. creates an address (auto-defaulting the first address) and lists only the authenticated customer addresses', async () => {
    const aliceCreateRes = await withAliceMutation(
      request(app).post('/api/addresses')
    ).send(sampleAddressPayload);

    expect(aliceCreateRes.status).toBe(201);
    expect(aliceCreateRes.body.success).toBe(true);
    expect(aliceCreateRes.body.data.address).toMatchObject({
      recipientName: 'Alice Lovelace',
      phone: '+1 (206) 555-0101',
      addressLine1: '100 Analytical Engine Blvd',
      addressLine2: 'Apt 4B',
      city: 'Seattle',
      state: 'WA',
      postalCode: '98101',
      country: 'United States',
      isDefault: true
    });

    // Bob creates his own address
    const bobCreateRes = await withBobMutation(
      request(app).post('/api/addresses')
    ).send({
      recipientName: 'Bob Babbage',
      phone: '+1 503 555 0202',
      addressLine1: '50 Difference Engine Rd',
      city: 'Portland',
      state: 'OR',
      postalCode: '97201',
      country: 'United States'
    });
    expect(bobCreateRes.status).toBe(201);
    expect(bobCreateRes.body.data.address.isDefault).toBe(true);

    // Alice lists addresses and sees ONLY her own
    const aliceListRes = await withAliceAuth(request(app).get('/api/addresses'));
    expect(aliceListRes.status).toBe(200);
    expect(aliceListRes.body.data.addresses).toHaveLength(1);
    expect(aliceListRes.body.data.addresses[0].recipientName).toBe(
      'Alice Lovelace'
    );

    // Bob lists addresses and sees ONLY his own
    const bobListRes = await withBobAuth(request(app).get('/api/addresses'));
    expect(bobListRes.status).toBe(200);
    expect(bobListRes.body.data.addresses).toHaveLength(1);
    expect(bobListRes.body.data.addresses[0].recipientName).toBe('Bob Babbage');
  });

  it('4. rejects invalid payloads, malformed UUIDs, empty updates, and client-supplied userId injection (400)', async () => {
    // Reject mass-assignment userId
    const userIdInjectRes = await withAliceMutation(
      request(app).post('/api/addresses')
    ).send({
      ...sampleAddressPayload,
      userId: BOB_USER.id
    });
    expect(userIdInjectRes.status).toBe(400);
    expect(userIdInjectRes.body.message).toMatch(/unrecognized or restricted/i);

    // Reject invalid phone and missing required fields
    const invalidPhoneRes = await withAliceMutation(
      request(app).post('/api/addresses')
    ).send({
      ...sampleAddressPayload,
      phone: '123'
    });
    expect(invalidPhoneRes.status).toBe(400);

    // Reject malformed UUID parameter on PATCH & DELETE
    const badPatchUuid = await withAliceMutation(
      request(app).patch('/api/addresses/not-a-uuid')
    ).send({ city: 'Bellevue' });
    expect(badPatchUuid.status).toBe(400);

    const badDeleteUuid = await withAliceMutation(
      request(app).delete('/api/addresses/not-a-uuid')
    );
    expect(badDeleteUuid.status).toBe(400);

    // Create a valid address then send empty PATCH body -> 400
    const created = await withAliceMutation(
      request(app).post('/api/addresses')
    ).send(sampleAddressPayload);
    const emptyPatch = await withAliceMutation(
      request(app).patch(`/api/addresses/${created.body.data.address.id}`)
    ).send({});
    expect(emptyPatch.status).toBe(400);
  });

  // ---------------------------------------------------------------------------
  // 3. Cross-User Ownership Isolation
  // ---------------------------------------------------------------------------
  it('5. prevents cross-user modification or deletion of another customer address (404)', async () => {
    const aliceAddrRes = await withAliceMutation(
      request(app).post('/api/addresses')
    ).send(sampleAddressPayload);
    const aliceAddressId = aliceAddrRes.body.data.address.id;

    // Bob cannot PATCH Alice's address
    const bobPatchRes = await withBobMutation(
      request(app).patch(`/api/addresses/${aliceAddressId}`)
    ).send({ city: 'Hijacked City' });
    expect(bobPatchRes.status).toBe(404);

    // Bob cannot DELETE Alice's address
    const bobDeleteRes = await withBobMutation(
      request(app).delete(`/api/addresses/${aliceAddressId}`)
    );
    expect(bobDeleteRes.status).toBe(404);

    // Alice's address remains intact
    const aliceListRes = await withAliceAuth(request(app).get('/api/addresses'));
    expect(aliceListRes.body.data.addresses).toHaveLength(1);
    expect(aliceListRes.body.data.addresses[0].city).toBe('Seattle');
  });

  // ---------------------------------------------------------------------------
  // 4. Atomic Default-Address Handling & Concurrency
  // ---------------------------------------------------------------------------
  it('6. enforces at most one default address across creation, PATCH switching, concurrent updates, and default deletion promotion', async () => {
    // First address auto-defaults to true even when isDefault=false is passed
    const addr1Res = await withAliceMutation(
      request(app).post('/api/addresses')
    ).send({ ...sampleAddressPayload, isDefault: false });
    expect(addr1Res.status).toBe(201);
    const addr1 = addr1Res.body.data.address;
    expect(addr1.isDefault).toBe(true);

    // Second address created with isDefault=false keeps addr1 as default
    const addr2Res = await withAliceMutation(
      request(app).post('/api/addresses')
    ).send({
      ...sampleAddressPayload,
      recipientName: 'Alice Office',
      addressLine1: '200 Cloud Way',
      addressLine2: '',
      city: 'Bellevue',
      postalCode: '98004',
      isDefault: false
    });
    expect(addr2Res.status).toBe(201);
    const addr2 = addr2Res.body.data.address;
    expect(addr2.isDefault).toBe(false);
    expect(addr2.addressLine2).toBeNull();

    // Switching default via PATCH atomically unsets addr1 and sets addr2
    const switchRes = await withAliceMutation(
      request(app).patch(`/api/addresses/${addr2.id}`)
    ).send({ isDefault: true, city: 'Redmond' });
    expect(switchRes.status).toBe(200);
    expect(switchRes.body.data.address.isDefault).toBe(true);
    expect(switchRes.body.data.address.city).toBe('Redmond');

    let listRes = await withAliceAuth(request(app).get('/api/addresses'));
    expect(
      listRes.body.data.addresses.filter((a) => a.isDefault)
    ).toHaveLength(1);
    expect(listRes.body.data.addresses[0].id).toBe(addr2.id);

    // Creating a third address with isDefault=true atomically switches default to addr3
    const addr3Res = await withAliceMutation(
      request(app).post('/api/addresses')
    ).send({
      ...sampleAddressPayload,
      recipientName: 'Alice Studio',
      addressLine1: '300 Harbor Ave',
      city: 'Tacoma',
      postalCode: '98402',
      isDefault: true
    });
    expect(addr3Res.status).toBe(201);
    const addr3 = addr3Res.body.data.address;
    expect(addr3.isDefault).toBe(true);

    // Concurrent default-switch requests serialize cleanly so exactly 1 default remains
    const [r1, r2] = await Promise.all([
      withAliceMutation(request(app).patch(`/api/addresses/${addr1.id}`)).send({
        isDefault: true
      }),
      withAliceMutation(request(app).patch(`/api/addresses/${addr2.id}`)).send({
        isDefault: true
      })
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);

    listRes = await withAliceAuth(request(app).get('/api/addresses'));
    const currentDefaults = listRes.body.data.addresses.filter(
      (a) => a.isDefault
    );
    expect(currentDefaults).toHaveLength(1);

    // Deleting the active default address promotes a remaining address atomically
    const activeDefaultId = currentDefaults[0].id;
    const deleteDefaultRes = await withAliceMutation(
      request(app).delete(`/api/addresses/${activeDefaultId}`)
    );
    expect(deleteDefaultRes.status).toBe(200);
    expect(deleteDefaultRes.body.data.deletedAddressId).toBe(activeDefaultId);
    expect(deleteDefaultRes.body.data.promotedDefaultAddressId).toBeTruthy();
    expect(deleteDefaultRes.body.data.promotedDefaultAddressId).not.toBe(
      activeDefaultId
    );

    listRes = await withAliceAuth(request(app).get('/api/addresses'));
    expect(listRes.body.data.addresses).toHaveLength(2);
    expect(
      listRes.body.data.addresses.filter((a) => a.isDefault)
    ).toHaveLength(1);
    expect(listRes.body.data.addresses[0].id).toBe(
      deleteDefaultRes.body.data.promotedDefaultAddressId
    );
  });

  // ---------------------------------------------------------------------------
  // 5. Checkout Integration & Historical Order Address Snapshot Preservation
  // ---------------------------------------------------------------------------
  it('7. integrates with checkout: accepts owned address, rejects another user address or deleted address, and preserves order snapshots after address edit/delete', async () => {
    // Create Alice's address and Bob's address via /api/addresses
    const aliceAddrRes = await withAliceMutation(
      request(app).post('/api/addresses')
    ).send(sampleAddressPayload);
    const aliceAddressId = aliceAddrRes.body.data.address.id;

    const bobAddrRes = await withBobMutation(
      request(app).post('/api/addresses')
    ).send({
      recipientName: 'Bob Babbage',
      phone: '+1 503 555 0202',
      addressLine1: '50 Difference Engine Rd',
      city: 'Portland',
      state: 'OR',
      postalCode: '97201',
      country: 'United States'
    });
    const bobAddressId = bobAddrRes.body.data.address.id;

    testEnv.addCartItemHelper(ALICE_USER.id, PROD_HEADPHONES_ID, 2);

    // 7a. Checkout rejects Bob's address ID when Alice checks out
    const crossUserValidateRes = await withAliceMutation(
      request(app).post('/api/checkout/validate')
    ).send({ addressId: bobAddressId });
    expect(crossUserValidateRes.status).toBe(404);

    const crossUserCheckoutRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: bobAddressId });
    expect(crossUserCheckoutRes.status).toBe(404);

    // 7b. Checkout succeeds with Alice's owned address
    const validValidateRes = await withAliceMutation(
      request(app).post('/api/checkout/validate')
    ).send({ addressId: aliceAddressId });
    expect(validValidateRes.status).toBe(200);
    expect(validValidateRes.body.data.validation.checkoutReady).toBe(true);

    const orderRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: aliceAddressId });
    expect(orderRes.status).toBe(201);
    const orderId = orderRes.body.data.order.id;

    // 7c. Alice later edits AND deletes the address -> historical order snapshot stays intact!
    const editRes = await withAliceMutation(
      request(app).patch(`/api/addresses/${aliceAddressId}`)
    ).send({
      addressLine1: '999 New Address Rd',
      city: 'Spokane',
      postalCode: '99201'
    });
    expect(editRes.status).toBe(200);

    const deleteRes = await withAliceMutation(
      request(app).delete(`/api/addresses/${aliceAddressId}`)
    );
    expect(deleteRes.status).toBe(200);
    expect(deleteRes.body.data.promotedDefaultAddressId).toBeNull();

    const orderDetailRes = await withAliceAuth(
      request(app).get(`/api/orders/${orderId}`)
    );
    expect(orderDetailRes.status).toBe(200);
    expect(orderDetailRes.body.data.order.shippingAddressId).toBeNull();
    expect(orderDetailRes.body.data.order.shippingAddressSnapshot).toEqual({
      recipientName: 'Alice Lovelace',
      phone: '+1 (206) 555-0101',
      addressLine1: '100 Analytical Engine Blvd',
      addressLine2: 'Apt 4B',
      city: 'Seattle',
      state: 'WA',
      postalCode: '98101',
      country: 'United States'
    });

    // 7d. Checkout with the now-deleted address is rejected (404)
    testEnv.addCartItemHelper(ALICE_USER.id, PROD_HEADPHONES_ID, 1);
    const deletedValidateRes = await withAliceMutation(
      request(app).post('/api/checkout/validate')
    ).send({ addressId: aliceAddressId });
    expect(deletedValidateRes.status).toBe(404);

    const deletedCheckoutRes = await withAliceMutation(
      request(app).post('/api/checkout')
    ).send({ addressId: aliceAddressId });
    expect(deletedCheckoutRes.status).toBe(404);
  });
});

describe('Prompt 12 — PostgreSQL Address Repository Transaction Rollback & Lock Verification', () => {
  it('rolls back cleanly and releases client if UPDATE fails after clearing previous default address', async () => {
    const executedQueries = [];
    const mockClient = {
      query: vi.fn(async (sql, params) => {
        executedQueries.push({ sql: sql.trim(), params });
        if (sql.includes('SELECT id') && sql.includes('FROM users')) {
          return { rows: [{ id: ALICE_USER.id }] };
        }
        if (sql.includes('FROM addresses') && sql.includes('FOR UPDATE')) {
          return {
            rows: [
              {
                id: 'addr-target',
                user_id: ALICE_USER.id,
                is_default: false
              }
            ]
          };
        }
        if (sql.includes('SET is_default = FALSE')) {
          return { rowCount: 1, rows: [] };
        }
        if (sql.includes('UPDATE addresses') && sql.includes('RETURNING')) {
          throw new Error('Simulated mid-transaction database crash');
        }
        return { rows: [], rowCount: 0 };
      }),
      release: vi.fn()
    };

    const mockPool = {
      connect: vi.fn(async () => mockClient),
      query: vi.fn()
    };

    const repo = createPgAddressRepository(mockPool);

    await expect(
      repo.updateAddress({
        userId: ALICE_USER.id,
        addressId: 'addr-target',
        updates: { isDefault: true, city: 'Seattle' }
      })
    ).rejects.toThrow('Simulated mid-transaction database crash');

    const sqlStatements = executedQueries.map((q) => q.sql);
    expect(sqlStatements[0]).toBe('BEGIN');
    expect(sqlStatements.some((s) => s.includes('FROM users') && s.includes('FOR UPDATE'))).toBe(true);
    expect(sqlStatements.some((s) => s.includes('SET is_default = FALSE'))).toBe(true);
    expect(sqlStatements[sqlStatements.length - 1]).toBe('ROLLBACK');
    expect(sqlStatements).not.toContain('COMMIT');
    expect(mockClient.release).toHaveBeenCalledTimes(1);
  });

  it('rolls back cleanly and translates PG unique violation (23505) into 409 without leaking SQL internals', async () => {
    const executedQueries = [];
    const mockClient = {
      query: vi.fn(async (sql) => {
        executedQueries.push(sql.trim());
        if (sql.includes('SELECT id') && sql.includes('FROM users')) {
          return { rows: [{ id: ALICE_USER.id }] };
        }
        if (sql.includes('COUNT(*)::int')) {
          return { rows: [{ address_count: 1 }] };
        }
        if (sql.includes('INSERT INTO addresses')) {
          const pgErr = new Error(
            'duplicate key value violates unique constraint "idx_addresses_single_default_per_user"'
          );
          pgErr.code = '23505';
          throw pgErr;
        }
        return { rows: [], rowCount: 0 };
      }),
      release: vi.fn()
    };

    const mockPool = {
      connect: vi.fn(async () => mockClient),
      query: vi.fn()
    };

    const repo = createPgAddressRepository(mockPool);

    await expect(
      repo.createAddress({
        userId: ALICE_USER.id,
        recipientName: 'Alice Lovelace',
        phone: '+1 206 555 0101',
        addressLine1: '100 Main St',
        city: 'Seattle',
        state: 'WA',
        postalCode: '98101',
        country: 'USA',
        isDefault: true
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'ADDRESS_DEFAULT_CONFLICT'
    });

    expect(executedQueries[0]).toBe('BEGIN');
    expect(executedQueries[executedQueries.length - 1]).toBe('ROLLBACK');
    expect(mockClient.release).toHaveBeenCalledTimes(1);
  });

  it('rolls back DELETE transaction if promoting the next default address fails', async () => {
    const executedQueries = [];
    const mockClient = {
      query: vi.fn(async (sql) => {
        executedQueries.push(sql.trim());
        if (sql.includes('SELECT id') && sql.includes('FROM users')) {
          return { rows: [{ id: ALICE_USER.id }] };
        }
        if (sql.includes('DELETE FROM addresses')) {
          return { rows: [{ id: 'addr-1', is_default: true }] };
        }
        if (sql.includes('ORDER BY updated_at DESC')) {
          return { rows: [{ id: 'addr-2' }] };
        }
        if (sql.includes('SET is_default = TRUE')) {
          throw new Error('Simulated promotion failure');
        }
        return { rows: [], rowCount: 0 };
      }),
      release: vi.fn()
    };

    const mockPool = {
      connect: vi.fn(async () => mockClient),
      query: vi.fn()
    };

    const repo = createPgAddressRepository(mockPool);

    await expect(
      repo.deleteAddress({ userId: ALICE_USER.id, addressId: 'addr-1' })
    ).rejects.toThrow('Simulated promotion failure');

    expect(executedQueries[0]).toBe('BEGIN');
    expect(executedQueries[executedQueries.length - 1]).toBe('ROLLBACK');
    expect(mockClient.release).toHaveBeenCalledTimes(1);
  });
});
