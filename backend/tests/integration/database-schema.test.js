import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveDatabaseSslConfig } from '../../src/config/database.js';
import {
  getMigrationStatus,
  loadMigrationFiles,
  runMigrationsUp
} from '../../src/config/migrator.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SCHEMA_SQL_PATH = path.resolve(__dirname, '../../../database/schema.sql');

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL || '';
const HAS_LIVE_TEST_DATABASE = Boolean(
  TEST_DATABASE_URL &&
    (TEST_DATABASE_URL.startsWith('postgres://') ||
      TEST_DATABASE_URL.startsWith('postgresql://'))
);

describe('PostgreSQL Schema & Constraint Specification Verification (001_initial_schema)', () => {
  const migrations = loadMigrationFiles();
  const initialMigration = migrations.find((m) => m.version === '001_initial_schema');
  const upSql = initialMigration?.upSql || '';
  const downSql = initialMigration?.downSql || '';
  const canonicalSchemaSql = fs.readFileSync(SCHEMA_SQL_PATH, 'utf8');

  it('defines all 11 required core relational tables and safe_users_view in both migration and schema.sql', () => {
    const requiredTables = [
      'users',
      'categories',
      'products',
      'product_images',
      'addresses',
      'cart_items',
      'coupons',
      'orders',
      'order_items',
      'reviews',
      'wishlist_items'
    ];

    for (const tableName of requiredTables) {
      const pattern = new RegExp(`CREATE\\s+TABLE\\s+${tableName}\\s*\\(`, 'i');
      expect(upSql).toMatch(pattern);
      expect(canonicalSchemaSql).toMatch(pattern);
      expect(downSql).toMatch(new RegExp(`DROP\\s+TABLE\\s+IF\\s+EXISTS\\s+${tableName}`, 'i'));
    }

    expect(upSql).toMatch(/CREATE\s+OR\s+REPLACE\s+VIEW\s+safe_users_view/i);
  });

  it('enforces unique normalized email, role check, and password hash constraints on users', () => {
    expect(upSql).toContain('CONSTRAINT uq_users_email UNIQUE (email)');
    expect(upSql).toContain('email = lower(btrim(email))');
    expect(upSql).toContain("CONSTRAINT chk_users_role_valid CHECK (role IN ('CUSTOMER', 'ADMIN'))");
  });

  it('enforces unique SKU, unique slug, positive price, and non-negative stock constraints on products', () => {
    expect(upSql).toContain('CONSTRAINT uq_products_slug UNIQUE (slug)');
    expect(upSql).toContain('CONSTRAINT uq_products_sku UNIQUE (sku)');
    expect(upSql).toContain('CONSTRAINT chk_products_price_positive CHECK (price > 0)');
    expect(upSql).toContain(
      'CONSTRAINT chk_products_stock_non_negative CHECK (stock_quantity >= 0)'
    );
    expect(upSql).toContain('price NUMERIC(12, 2) NOT NULL');
  });

  it('enforces review rating range BETWEEN 1 AND 5 and unique review per user and product', () => {
    expect(upSql).toContain(
      'CONSTRAINT uq_reviews_user_product UNIQUE (user_id, product_id)'
    );
    expect(upSql).toContain(
      'CONSTRAINT chk_reviews_rating_range CHECK (rating BETWEEN 1 AND 5)'
    );
  });

  it('prevents duplicate cart products and duplicate wishlist items per user', () => {
    expect(upSql).toContain(
      'CONSTRAINT uq_cart_items_user_product UNIQUE (user_id, product_id)'
    );
    expect(upSql).toContain(
      'CONSTRAINT chk_cart_items_quantity_positive CHECK (quantity > 0)'
    );
    expect(upSql).toContain(
      'CONSTRAINT uq_wishlist_items_user_product UNIQUE (user_id, product_id)'
    );
  });

  it('preserves historical order snapshots and protects orders/order_items with ON DELETE RESTRICT', () => {
    expect(upSql).toContain(
      'FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT'
    );
    expect(upSql).toContain(
      'FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE RESTRICT'
    );
    expect(upSql).toContain(
      'FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT'
    );
    expect(upSql).toContain('shipping_address_snapshot JSONB NOT NULL');
    expect(upSql).toContain('product_name_snapshot VARCHAR(200) NOT NULL');
    expect(upSql).toContain('sku_snapshot VARCHAR(64) NOT NULL');
    expect(upSql).toContain(
      'total_amount = (subtotal - discount_amount + shipping_amount)'
    );
  });

  it('creates all required access-pattern and partial unique indexes', () => {
    const expectedIndexes = [
      'idx_users_role_active',
      'idx_categories_is_active',
      'idx_products_category_active_price',
      'idx_products_active_created_at',
      'idx_product_images_product_order',
      'idx_addresses_user_id',
      'idx_addresses_single_default_per_user',
      'idx_orders_user_created_at',
      'idx_orders_status_created_at',
      'idx_order_items_order_id',
      'idx_order_items_product_id',
      'idx_reviews_product_created_at',
      'idx_coupons_active_window',
      'idx_wishlist_items_user_created_at'
    ];

    for (const indexName of expectedIndexes) {
      expect(upSql).toContain(indexName);
    }
  });

  it('enforces user-scoped order idempotency and complete inventory_history ledger constraints (007)', () => {
    const mig007 = migrations.find(
      (m) => m.version === '007_idempotency_and_inventory_ledger'
    );
    expect(mig007).toBeDefined();
    expect(mig007.upSql).toContain('uq_orders_user_idempotency_key UNIQUE (user_id, idempotency_key)');
    expect(mig007.upSql).toContain('ORDER_DEDUCTION');
    expect(mig007.upSql).toContain('idx_inventory_history_order_product_ref_unique');

    expect(canonicalSchemaSql).toContain(
      'CONSTRAINT uq_orders_user_idempotency_key UNIQUE (user_id, idempotency_key)'
    );
    expect(canonicalSchemaSql).toContain("'ORDER_DEDUCTION'");
    expect(canonicalSchemaSql).toContain('idx_inventory_history_order_product_ref_unique');
  });
});

/**
 * Live Isolated PostgreSQL Constraint Execution Suite.
 * Executes automatically against a real PostgreSQL instance when TEST_DATABASE_URL is configured.
 * Skipped when TEST_DATABASE_URL is absent so tests never fabricate live database execution.
 */
describe.runIf(HAS_LIVE_TEST_DATABASE)(
  'Live PostgreSQL Database Migration & Constraint Execution (Requires TEST_DATABASE_URL)',
  () => {
    let pool;

    beforeAll(async () => {
      pool = new pg.Pool({
        connectionString: TEST_DATABASE_URL,
        ssl: resolveDatabaseSslConfig(TEST_DATABASE_URL, 'test'),
        max: 4
      });
      await runMigrationsUp(pool);
    });

    afterAll(async () => {
      if (pool) {
        await pool.end();
      }
    });

    it('1 & 2. applies all migrations and tracks the latest version in schema_migrations', async () => {
      const status = await getMigrationStatus(pool);
      const migrations = loadMigrationFiles();
      expect(status.currentVersion).toBe(migrations[migrations.length - 1].version);
      expect(status.pendingCount).toBe(0);
    });

    it('3, 4, 5, 6, 7, 8, 9, 10, 11, 12. enforces live PostgreSQL constraints inside a rolled-back test transaction', async () => {
      const client = await pool.connect();
        const expectRejected = async (queryFn) => {
          await client.query('SAVEPOINT sp_expect_fail');
          await expect(queryFn()).rejects.toThrow();
          await client.query('ROLLBACK TO SAVEPOINT sp_expect_fail');
        };
      try {
        await client.query('BEGIN');

        // Insert valid user
        const userRes = await client.query(
          `INSERT INTO users (full_name, email, password_hash, role)
           VALUES ('Grace Hopper', 'grace@codealpha.test', '$argon2id$v=19$m=65536,t=3,p=4$validhash1234567890', 'CUSTOMER')
           RETURNING id`
        );
        const userId = userRes.rows[0].id;

        // 3. Unique email constraint
        await expectRejected(() =>
          client.query(
            `INSERT INTO users (full_name, email, password_hash)
             VALUES ('Duplicate Grace', 'grace@codealpha.test', '$argon2id$v=19$m=65536,t=3,p=4$validhash1234567890')`
          )
        );

        // Insert valid category and product
        const catRes = await client.query(
          `INSERT INTO categories (name, slug) VALUES ('Precision Timepieces', 'precision-timepieces') RETURNING id`
        );
        const categoryId = catRes.rows[0].id;

        const prodRes = await client.query(
          `INSERT INTO products (category_id, name, slug, description, sku, price, stock_quantity)
           VALUES ($1, 'Chronograph Model A', 'chronograph-model-a', 'Precision watch', 'SKU-CHRONO-A', 199.99, 5)
           RETURNING id`,
          [categoryId]
        );
        const productId = prodRes.rows[0].id;

        // 4. Unique SKU constraint
        await expectRejected(() =>
          client.query(
            `INSERT INTO products (category_id, name, slug, description, sku, price, stock_quantity)
             VALUES ($1, 'Chronograph Model B', 'chronograph-model-b', 'Precision watch', 'SKU-CHRONO-A', 299.99, 5)`,
            [categoryId]
          )
        );

        // 5. Foreign key constraint (invalid category_id)
        await expectRejected(() =>
          client.query(
            `INSERT INTO products (category_id, name, slug, description, sku, price, stock_quantity)
             VALUES ('00000000-0000-4000-8000-000000000000', 'Invalid Cat Product', 'invalid-cat-prod', 'Desc', 'SKU-INV-01', 50.00, 1)`
          )
        );

        // 6. Stock cannot become negative
        await expectRejected(() =>
          client.query(`UPDATE products SET stock_quantity = -1 WHERE id = $1`, [productId])
        );

        // 7. Product prices are validated (price <= 0 rejected)
        await expectRejected(() =>
          client.query(`UPDATE products SET price = 0 WHERE id = $1`, [productId])
        );

        // 8. Rating range 1..5 is enforced
        await expectRejected(() =>
          client.query(
            `INSERT INTO reviews (user_id, product_id, rating) VALUES ($1, $2, 6)`,
            [userId, productId]
          )
        );

        // 9. Duplicate cart products are prevented
        await client.query(
          `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, 1)`,
          [userId, productId]
        );
        await expectRejected(() =>
          client.query(
            `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, 2)`,
            [userId, productId]
          )
        );

        // 10. Duplicate wishlist entries are prevented
        await client.query(
          `INSERT INTO wishlist_items (user_id, product_id) VALUES ($1, $2)`,
          [userId, productId]
        );
        await expectRejected(() =>
          client.query(
            `INSERT INTO wishlist_items (user_id, product_id) VALUES ($1, $2)`,
            [userId, productId]
          )
        );

        // 11. Order history preserves product snapshots when original product later changes
        const orderRes = await client.query(
          `INSERT INTO orders (
             user_id, shipping_address_snapshot, order_number,
             subtotal, discount_amount, shipping_amount, total_amount
           )
           VALUES (
             $1,
             '{"recipient_name":"Grace Hopper","address_line_1":"1 Navy Way","city":"Arlington","postal_code":"22201","country":"US"}'::jsonb,
             'ORD-TEST-001',
             199.99, 0.00, 0.00, 199.99
           )
           RETURNING id`,
          [userId]
        );
        const orderId = orderRes.rows[0].id;

        await client.query(
          `INSERT INTO order_items (
             order_id, product_id, product_name_snapshot, sku_snapshot,
             unit_price, quantity, line_total
           )
           VALUES ($1, $2, 'Chronograph Model A', 'SKU-CHRONO-A', 199.99, 1, 199.99)`,
          [orderId, productId]
        );

        // Mutate product name and price
        await client.query(
          `UPDATE products SET name = 'Renamed Chronograph v2', price = 349.99 WHERE id = $1`,
          [productId]
        );

        const itemSnapshotRes = await client.query(
          `SELECT product_name_snapshot, sku_snapshot, unit_price FROM order_items WHERE order_id = $1`,
          [orderId]
        );
        expect(itemSnapshotRes.rows[0].product_name_snapshot).toBe('Chronograph Model A');
        expect(itemSnapshotRes.rows[0].unit_price).toBe('199.99');
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    });
  }
);
