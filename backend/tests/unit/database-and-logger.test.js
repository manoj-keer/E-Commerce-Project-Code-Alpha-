import { describe, expect, it, vi } from 'vitest';
import {
  buildPoolConfig,
  resolveDatabaseSslConfig,
  verifyDatabaseConnectivity
} from '../../src/config/database.js';
import { withTransaction } from '../../src/models/base.model.js';
import { redactSensitiveData, redactString } from '../../src/utils/logger.js';

describe('Database Foundation & SSL Resolution (database.js)', () => {
  it('enables SSL automatically for Neon PostgreSQL hosts and sslmode=require', () => {
    const neonUrl =
      'postgresql://user:pass@ep-cool-forest-123456.us-east-2.aws.neon.tech/neondb?sslmode=require';
    const sslConfig = resolveDatabaseSslConfig(neonUrl, 'development');

    expect(sslConfig).toEqual({ rejectUnauthorized: false });
  });

  it('enables strict certificate verification when sslmode=verify-full is specified', () => {
    const verifyFullUrl =
      'postgresql://user:pass@ep-cool-forest-123456.us-east-2.aws.neon.tech/neondb?sslmode=verify-full';
    const sslConfig = resolveDatabaseSslConfig(verifyFullUrl, 'production');

    expect(sslConfig).toEqual({ rejectUnauthorized: true });
  });

  it('disables SSL for local development when sslmode=disable is set', () => {
    const localUrl = 'postgresql://postgres:postgres@localhost:5432/codealpha_dev?sslmode=disable';
    const sslConfig = resolveDatabaseSslConfig(localUrl, 'development');

    expect(sslConfig).toBe(false);
  });

  it('builds pool configuration with validated pool limits and timeouts', () => {
    const poolConfig = buildPoolConfig({
      DATABASE_URL: 'postgresql://localhost:5432/testdb?sslmode=disable',
      NODE_ENV: 'test',
      DB_POOL_MAX: 15,
      DB_IDLE_TIMEOUT_MS: 20000,
      DB_CONNECTION_TIMEOUT_MS: 4000
    });

    expect(poolConfig.max).toBe(15);
    expect(poolConfig.idleTimeoutMillis).toBe(20000);
    expect(poolConfig.connectionTimeoutMillis).toBe(4000);
  });

  it('verifyDatabaseConnectivity returns connected=true when SELECT 1 succeeds', async () => {
    const mockPool = {
      query: vi.fn().mockResolvedValue({ rows: [{ ready_check: 1 }] })
    };

    const result = await verifyDatabaseConnectivity(mockPool);
    expect(result.connected).toBe(true);
    expect(typeof result.latencyMs).toBe('number');
    expect(mockPool.query).toHaveBeenCalledWith('SELECT 1 AS ready_check');
  });

  it('verifyDatabaseConnectivity returns connected=false cleanly when pool query rejects', async () => {
    const mockPool = {
      query: vi.fn().mockRejectedValue(new Error('ECONNREFUSED'))
    };

    const result = await verifyDatabaseConnectivity(mockPool);
    expect(result.connected).toBe(false);
    expect(typeof result.latencyMs).toBe('number');
  });
});

describe('Transactional Helper (base.model.js)', () => {
  it('commits transaction and releases client when callback succeeds', async () => {
    const mockClient = {
      query: vi.fn().mockResolvedValue({}),
      release: vi.fn()
    };
    const mockPool = {
      connect: vi.fn().mockResolvedValue(mockClient)
    };

    const outcome = await withTransaction(mockPool, async (client) => {
      await client.query('SELECT 1');
      return 'tx-complete';
    });

    expect(outcome).toBe('tx-complete');
    expect(mockClient.query).toHaveBeenNthCalledWith(1, 'BEGIN');
    expect(mockClient.query).toHaveBeenNthCalledWith(2, 'SELECT 1');
    expect(mockClient.query).toHaveBeenNthCalledWith(3, 'COMMIT');
    expect(mockClient.release).toHaveBeenCalledTimes(1);
  });

  it('rolls back transaction and releases client when callback throws', async () => {
    const mockClient = {
      query: vi.fn().mockResolvedValue({}),
      release: vi.fn()
    };
    const mockPool = {
      connect: vi.fn().mockResolvedValue(mockClient)
    };

    await expect(
      withTransaction(mockPool, async () => {
        throw new Error('Stock constraint violation');
      })
    ).rejects.toThrow('Stock constraint violation');

    expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
    expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
    expect(mockClient.release).toHaveBeenCalledTimes(1);
  });
});

describe('Sensitive Data Redaction in Logger (logger.js)', () => {
  it('redacts passwords, tokens, cookies, and embedded PostgreSQL URIs', () => {
    const raw = {
      requestId: 'req-123',
      password: 'PlaintextPassword!',
      accessToken: 'eyJhbGciOiJIUzI1Ni...',
      cookie: 'session=xyz',
      nested: {
        databaseUrl: 'postgresql://admin:secret123@ep-neon.tech/dbname',
        note: 'Failed connecting to postgres://admin:secret123@ep-neon.tech/dbname'
      }
    };

    const sanitized = redactSensitiveData(raw);

    expect(sanitized.requestId).toBe('req-123');
    expect(sanitized.password).toBe('[REDACTED]');
    expect(sanitized.accessToken).toBe('[REDACTED]');
    expect(sanitized.cookie).toBe('[REDACTED]');
    expect(sanitized.nested.databaseUrl).toBe('[REDACTED]');
    expect(sanitized.nested.note).toBe(
      'Failed connecting to postgresql://[REDACTED_CREDENTIALS]'
    );
    expect(redactString('postgresql://user:pass@host:5432/db')).toBe(
      'postgresql://[REDACTED_CREDENTIALS]'
    );
  });
});
