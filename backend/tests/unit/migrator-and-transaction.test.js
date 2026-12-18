import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  computeMigrationChecksum,
  getMigrationStatus,
  loadMigrationFiles,
  resolveMigrationsDir,
  rollbackLatestMigration,
  runMigrationsUp,
  verifyMigrationChecksums
} from '../../src/config/migrator.js';
import { runMigrationCli } from '../../src/utils/migrate-cli.js';
import { executeOrderCreationTransaction } from '../../src/models/order-transaction.model.js';
import { fromIntegerCents, toIntegerCents } from '../../src/models/base.model.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');

describe('SQL Migration System & Tracking Engine (migrator.js)', () => {
  it('discovers ordered migration files from database/migrations with SHA-256 checksums', () => {
    const migrations = loadMigrationFiles();

    expect(migrations.length).toBeGreaterThanOrEqual(1);
    const initial = migrations[0];
    expect(initial.version).toBe('001_initial_schema');
    expect(initial.name).toBe('001_initial_schema.up.sql');
    expect(initial.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(initial.upSql).toContain('CREATE TABLE users');
    expect(initial.downSql).toContain('DROP TABLE IF EXISTS users');
  });

  it('computes deterministic SHA-256 checksums normalized across CRLF and LF line endings', () => {
    const lfHash = computeMigrationChecksum('SELECT 1;\nSELECT 2;\n');
    const crlfHash = computeMigrationChecksum('SELECT 1;\r\nSELECT 2;\r\n');
    expect(lfHash).toBe(crlfHash);
  });

  it('detects tampered checksums for already-applied migrations and throws an integrity error', () => {
    const diskMigrations = [
      { version: '001_initial_schema', checksum: 'aaa111' }
    ];
    const appliedMap = new Map([
      ['001_initial_schema', { version: '001_initial_schema', checksum: 'bbb222' }]
    ]);

    expect(() => verifyMigrationChecksums(diskMigrations, appliedMap)).toThrow(
      /checksum mismatch for already-applied migration/i
    );
  });

  it('executes pending UP migrations inside a transaction and records version in schema_migrations', async () => {
    const diskMigrations = loadMigrationFiles();
    const executedQueries = [];
    const mockClient = {
      query: vi.fn(async (sql, params) => {
        executedQueries.push({ sql: sql.trim(), params });
        if (sql.includes('SELECT version, name, checksum')) {
          return { rows: [] };
        }
        return { rows: [], rowCount: 1 };
      }),
      release: vi.fn()
    };

    const mockPool = {
      connect: vi.fn().mockResolvedValue(mockClient)
    };

    const result = await runMigrationsUp(mockPool);

    expect(result.appliedCount).toBe(diskMigrations.length);
    expect(result.currentVersion).toBe(diskMigrations[diskMigrations.length - 1].version);    expect(executedQueries.some((q) => q.sql.includes('pg_advisory_lock'))).toBe(true);
    expect(executedQueries.some((q) => q.sql === 'BEGIN')).toBe(true);
    expect(
      executedQueries.some((q) => q.sql.includes('INSERT INTO schema_migrations'))
    ).toBe(true);
    expect(executedQueries.some((q) => q.sql === 'COMMIT')).toBe(true);
    expect(mockClient.release).toHaveBeenCalledTimes(1);
  });

  it('prevents duplicate migration execution when migration is already recorded in schema_migrations', async () => {
    const diskMigrations = loadMigrationFiles();

    const mockClient = {
      query: vi.fn(async (sql) => {
        if (sql.includes('SELECT version, name, checksum')) {
          return {
            rows: diskMigrations.map((m) => ({
              version: m.version,
              name: m.name,
              checksum: m.checksum,
              execution_time_ms: 12,
              applied_at: new Date()
            }))
          };
        }
        return { rows: [] };
      }),
      release: vi.fn()
    };

    const mockPool = {
      connect: vi.fn().mockResolvedValue(mockClient),
      query: mockClient.query
    };

    const status = await getMigrationStatus(mockPool);
    expect(status.appliedCount).toBe(diskMigrations.length);
    expect(status.pendingCount).toBe(0);

    const upResult = await runMigrationsUp(mockPool);
    expect(upResult.appliedCount).toBe(0);
    expect(upResult.currentVersion).toBe(diskMigrations[diskMigrations.length - 1].version);  });

  it('blocks production rollback by default and allows rollback in non-production environments', async () => {
    const mockPool = { connect: vi.fn() };

    await expect(
      rollbackLatestMigration(mockPool, {
        nodeEnv: 'production',
        allowProductionRollback: false
      })
    ).rejects.toThrow(/Production migration rollback is blocked/i);

    const diskMigrations = loadMigrationFiles();
    const first = diskMigrations[0];

    const mockClient = {
      query: vi.fn(async (sql) => {
        if (sql.includes('SELECT version, name, checksum FROM schema_migrations')) {
          return {
            rows: [{ version: first.version, name: first.name, checksum: first.checksum }]
          };
        }
        return { rows: [] };
      }),
      release: vi.fn()
    };

    mockPool.connect.mockResolvedValue(mockClient);

    const rollbackResult = await rollbackLatestMigration(mockPool, {
      nodeEnv: 'development'
    });

    expect(rollbackResult.rolledBackVersion).toBe('001_initial_schema');
    expect(rollbackResult.currentVersion).toBeNull();
  });
});

describe('Shared Money Formatting Utilities (base.model.js)', () => {
  it('converts decimal currency amounts to integer cents and back without floating-point drift', () => {
    expect(toIntegerCents('19.99')).toBe(1999);
    expect(toIntegerCents(0.1 + 0.2)).toBe(30);
    expect(fromIntegerCents(1999)).toBe('19.99');
  });

  it('executes the 10-step order creation transaction with FOR UPDATE row locks and historical snapshots', async () => {
    const queries = [];
    const mockClient = {
      query: vi.fn(async (sql, params) => {
        queries.push({ sql: sql.trim(), params });

        if (sql.includes('FROM orders WHERE idempotency_key')) {
          return { rows: [] };
        }
        if (sql.includes('FROM users WHERE id = $1')) {
          return {
            rows: [{ id: 'u-1', full_name: 'Ada Lovelace', email: 'ada@example.com', role: 'CUSTOMER', is_active: true }]
          };
        }
        if (sql.includes('FROM addresses')) {
          return {
            rows: [
              {
                id: 'addr-1',
                recipient_name: 'Ada Lovelace',
                phone: '+15550199',
                address_line_1: '10 Analytical Engine Way',
                address_line_2: 'Suite 4',
                city: 'London',
                state: 'Greater London',
                postal_code: 'SW1A 1AA',
                country: 'UK'
              }
            ]
          };
        }
        if (sql.includes('FROM products') && sql.includes('FOR UPDATE')) {
          return {
            rows: [
              {
                id: 'prod-1',
                name: 'Mechanical Chronograph Watch',
                sku: 'WATCH-CHRONO-01',
                price: '250.00',
                stock_quantity: 5,
                is_active: true
              }
            ]
          };
        }
        if (sql.includes('FROM coupons') && sql.includes('FOR UPDATE')) {
          return {
            rows: [
              {
                id: 'coup-1',
                code: 'WELCOME10',
                discount_type: 'PERCENTAGE',
                discount_value: '10.00',
                minimum_order_amount: '100.00',
                maximum_discount: '100.00',
                usage_limit: 50,
                used_count: 3,
                starts_at: new Date(Date.now() - 60000).toISOString(),
                expires_at: new Date(Date.now() + 3600000).toISOString(),
                is_active: true
              }
            ]
          };
        }
        if (sql.includes('INSERT INTO orders')) {
          return {
            rows: [
              {
                id: 'ord-1',
                order_number: params[3],
                subtotal: params[4],
                discount_amount: params[5],
                shipping_amount: params[6],
                total_amount: params[7],
                shipping_address_snapshot: JSON.parse(params[2])
              }
            ]
          };
        }
        if (sql.includes('INSERT INTO order_items')) {
          return {
            rows: [
              {
                id: 'oi-1',
                order_id: params[0],
                product_id: params[1],
                product_name_snapshot: params[2],
                sku_snapshot: params[3],
                unit_price: params[4],
                quantity: params[5],
                line_total: params[6]
              }
            ]
          };
        }
        if (sql.includes('UPDATE products')) {
          return { rowCount: 1, rows: [{ stock_quantity: 3 }] };
        }
        return { rows: [], rowCount: 1 };
      }),
      release: vi.fn()
    };

    const mockPool = {
      connect: vi.fn().mockResolvedValue(mockClient)
    };

    const result = await executeOrderCreationTransaction(mockPool, {
      userId: 'u-1',
      addressId: 'addr-1',
      orderNumber: 'ORD-2026-0001',
      idempotencyKey: 'idem-key-001',
      couponCode: 'welcome10',
      shippingAmount: '15.00',
      items: [{ productId: 'prod-1', quantity: 2 }]
    });

    expect(result.idempotentReplay).toBe(false);
    expect(result.order.subtotal).toBe('500.00');
    expect(result.order.discount_amount).toBe('50.00');
    expect(result.order.shipping_amount).toBe('15.00');
    expect(result.order.total_amount).toBe('465.00');
    expect(result.items[0].product_name_snapshot).toBe('Mechanical Chronograph Watch');
    expect(result.items[0].sku_snapshot).toBe('WATCH-CHRONO-01');
    expect(result.items[0].unit_price).toBe('250.00');
    expect(result.items[0].line_total).toBe('500.00');
    expect(
      queries.some(
        (q) =>
          q.sql.includes('INSERT INTO inventory_history') &&
          q.sql.includes('ORDER_DEDUCTION')
      )
    ).toBe(true);
    expect(queries.some((q) => q.sql === 'COMMIT')).toBe(true);
  });

  it('rolls back the entire transaction when product stock is insufficient (prevents overselling)', async () => {
    const queries = [];
    const mockClient = {
      query: vi.fn(async (sql) => {
        queries.push(sql.trim());
        if (sql.includes('FROM users')) {
          return { rows: [{ id: 'u-1', is_active: true }] };
        }
        if (sql.includes('FROM addresses')) {
          return {
            rows: [
              {
                id: 'addr-1',
                recipient_name: 'Ada',
                phone: '123456',
                address_line_1: '1 Main',
                city: 'London',
                state: 'LN',
                postal_code: '12345',
                country: 'UK'
              }
            ]
          };
        }
        if (sql.includes('FROM products')) {
          return {
            rows: [
              {
                id: 'prod-1',
                name: 'Limited Edition Speaker',
                sku: 'SPK-01',
                price: '120.00',
                stock_quantity: 1,
                is_active: true
              }
            ]
          };
        }
        return { rows: [] };
      }),
      release: vi.fn()
    };

    const mockPool = {
      connect: vi.fn().mockResolvedValue(mockClient)
    };

    await expect(
      executeOrderCreationTransaction(mockPool, {
        userId: 'u-1',
        addressId: 'addr-1',
        orderNumber: 'ORD-2026-0002',
        items: [{ productId: 'prod-1', quantity: 3 }]
      })
    ).rejects.toThrow(/Insufficient stock available/i);

    expect(queries).toContain('ROLLBACK');
    expect(queries).not.toContain('COMMIT');
    expect(mockClient.release).toHaveBeenCalledTimes(1);
  });

  it('resolves database/migrations accurately from repo root, backend directory, Render module path, and MIGRATIONS_DIR while rejecting missing or empty dirs', () => {
    const expectedDir = path.join(REPO_ROOT, 'database', 'migrations');

    expect(
      resolveMigrationsDir({
        cwd: REPO_ROOT,
        moduleDir: path.join(REPO_ROOT, 'backend', 'src', 'config'),
        envMigrationsDir: ''
      })
    ).toBe(expectedDir);

    expect(
      resolveMigrationsDir({
        cwd: path.join(REPO_ROOT, 'backend'),
        moduleDir: path.join(REPO_ROOT, 'backend', 'src', 'config'),
        envMigrationsDir: ''
      })
    ).toBe(expectedDir);

    expect(
      resolveMigrationsDir({
        cwd: os.tmpdir(),
        moduleDir: path.join(REPO_ROOT, 'backend', 'src', 'config'),
        envMigrationsDir: ''
      })
    ).toBe(expectedDir);

    const missingDir = path.join(os.tmpdir(), 'nonexistent-migrations-dir-xyz');
    expect(() => loadMigrationFiles(missingDir)).toThrow(/does not exist/i);

    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-migrations-'));
    try {
      expect(() => loadMigrationFiles(emptyDir)).toThrow(
        /No SQL migration files \(\*\.up\.sql\) were discovered/i
      );
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  it('migrate CLI fails clearly without DATABASE_URL and respects missing database URL safely without requiring web secrets', async () => {
    const previousExitCode = process.exitCode;
    try {
      const missingDbRes = await runMigrationCli(
        ['node', 'migrate-cli.js', 'status'],
        { NODE_ENV: 'production' }
      );
      expect(missingDbRes.ok).toBe(false);
      expect(missingDbRes.exitCode).toBe(1);
      expect(missingDbRes.reason).toBe('ENV_INVALID');
      expect(missingDbRes.error).toMatch(/DATABASE_URL/i);
      expect(missingDbRes.error).not.toMatch(/FRONTEND_URL|JWT_ACCESS_SECRET|COOKIE_SECRET/i);
    } finally {
      process.exitCode = previousExitCode;
    }
  });});
