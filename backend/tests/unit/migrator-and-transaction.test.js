import { describe, expect, it, vi } from 'vitest';
import {
  computeMigrationChecksum,
  getMigrationStatus,
  loadMigrationFiles,
  rollbackLatestMigration,
  runMigrationsUp,
  verifyMigrationChecksums
} from '../../src/config/migrator.js';
import { fromIntegerCents, toIntegerCents } from '../../src/models/base.model.js';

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
    expect(result.currentVersion).toBe(diskMigrations[diskMigrations.length - 1].version);
    expect(executedQueries.some((q) => q.sql.includes('pg_advisory_lock'))).toBe(true);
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
    expect(upResult.currentVersion).toBe(diskMigrations[diskMigrations.length - 1].version);
  });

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

});
