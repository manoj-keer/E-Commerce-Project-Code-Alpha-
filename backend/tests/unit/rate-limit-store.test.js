import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createRateLimitStore,
  createMemoryRateLimitStore,
  createPostgresRateLimitStore,
  hashRateLimitKey
} from '../../src/utils/rate-limit-store.js';

describe('O-07 rate-limit store — key hashing (no PII in storage)', () => {
  it('hashes scope|key as sha256 hex and never returns the raw key', () => {
    const h1 = hashRateLimitKey('auth', 'login|user@example.com');
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(h1).not.toContain('user@example.com');
    // deterministic + scope-sensitive
    expect(hashRateLimitKey('auth', 'login|user@example.com')).toBe(h1);
    expect(hashRateLimitKey('api', 'login|user@example.com')).not.toBe(h1);
  });
});

describe('O-07 memory store — window semantics (local dev/tests)', () => {
  it('increments per scope|key, isolates scopes/keys, and refills on window expiry', async () => {
    const store = createMemoryRateLimitStore();

    const a1 = await store.increment('auth', 'login|1.2.3.4', 60000);
    expect(a1.count).toBe(1);
    expect(a1.storage).toBe('memory');
    expect(a1.resetAt).toBeGreaterThan(Date.now());

    const a2 = await store.increment('auth', 'login|1.2.3.4', 60000);
    expect(a2.count).toBe(2);

    // same key, different scope → independent
    expect((await store.increment('checkout', 'login|1.2.3.4', 60000)).count).toBe(1);
    // different key, same scope → independent
    expect((await store.increment('auth', 'login|5.6.7.8', 60000)).count).toBe(1);

    // tiny window → next increment after expiry resets to1
    await store.increment('api', 'burst', 1);
    await new Promise((r) => setTimeout(r, 5));
    expect((await store.increment('api', 'burst', 60000)).count).toBe(1);

    await store.cleanup();
  });

  it('reset clears counters, cleanup purges expired entries, size stays bounded', async () => {
    const store = createMemoryRateLimitStore();
    await store.increment('api', 'GET /api/products', 60000);
    await store.increment('api', 'GET /api/products', 60000);
    expect(store.size()).toBe(1);

    // expired entry is pruned by cleanup
    await store.increment('api', 'stale', 1);
    await new Promise((r) => setTimeout(r, 5));
    await store.cleanup();
    expect(store.size()).toBe(1); // only the fresh entry remains

    await store.reset();
    expect(store.size()).toBe(0);
  });

  it('verify() reports healthy', async () => {
    const store = createMemoryRateLimitStore();
    expect(await store.verify()).toEqual({ ok: true, mode: 'memory' });
  });
});

describe('O-07 PostgreSQL store — atomic SQL contract (mock pool)', () => {
  let queryMock;
  let store;

  beforeEach(() => {
    queryMock = vi.fn(async () => ({
      rows: [{ hits: 1, reset_at: new Date() }],
      rowCount: 1
    }));
    store = createPostgresRateLimitStore({
      pool: { query: queryMock },
      cleanupIntervalMs: 60_000_000 // keep the timer out of the test's way
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses one atomic INSERT ... ON CONFLICT upsert with hashed keys (multi-instance safe)', async () => {
    const result = await store.increment('api', 'GET /api/products', 60000);
    expect(queryMock).toHaveBeenCalledTimes(1);
    const [sql, params] = queryMock.mock.calls[0];
    expect(sql).toContain('INSERT INTO rate_limit_counters');
    expect(sql).toContain('ON CONFLICT (scope, key_hash)');
    expect(sql).toContain('RETURNING hits, reset_at');
    // hashed key (params[1]); raw key never appears in SQL or params
    expect(params[0]).toBe('api');
    expect(params[1]).toBe(hashRateLimitKey('api', 'GET /api/products'));
    expect(JSON.stringify(params)).not.toContain('GET /api/products');
    expect(result.count).toBe(1);
    expect(result.storage).toBe('postgres');
  });

  it('degrades to the in-memory fallback on storage error (never throws, never silently unprotected)', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    queryMock.mockRejectedValueOnce(new Error('connection refused'));

    const result = await store.increment('auth', 'login|x', 60000);
    expect(result.count).toBe(1);
    expect(result.storage).toBe('memory-fallback');
    expect(store.isDegraded()).toBe(true);

    // subsequent increments keep using the fallback (no repeated DB attempts)
    queryMock.mockClear();
    const second = await store.increment('auth', 'login|x', 60000);
    expect(second.count).toBe(2);
    expect(queryMock).not.toHaveBeenCalled();

    // recover() re-arms the PostgreSQL path
    store.recover();
    expect(store.isDegraded()).toBe(false);
    queryMock.mockResolvedValueOnce({
      rows: [{ hits: 5, reset_at: new Date() }],
      rowCount: 1
    });
    const afterRecover = await store.increment('auth', 'login|x', 60000);
    expect(afterRecover.storage).toBe('postgres');
    expect(afterRecover.count).toBe(5);

    consoleError.mockRestore();
  });

  it('verify() reports failure details when the table is unreachable', async () => {
    queryMock.mockRejectedValueOnce(new Error('connection refused'));
    const status = await store.verify();
    expect(status.ok).toBe(false);
    expect(status.mode).toBe('postgres');
    expect(status.error).toContain('connection refused');

    queryMock.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    expect((await store.verify()).ok).toBe(true);
  });

  it('cleanup deletes only long-expired rows and reports the removed count', async () => {
    queryMock.mockResolvedValueOnce({ rows: [], rowCount: 3 });
    const removed = await store.cleanup();
    expect(removed).toBe(3);
    const [sql] = queryMock.mock.calls[0];
    expect(sql).toContain('DELETE FROM rate_limit_counters');
    expect(sql).toContain('reset_at < NOW()');

    queryMock.mockRejectedValueOnce(new Error('db down'));
    expect(await store.cleanup()).toBe(0); // warning, never throws
  });

  it('exposes the store mode for startup logging', () => {
    expect(store.mode).toBe('postgres');
  });
});

describe('O-07 store factory — configuration and drop-in interface', () => {
  it('returns a memory store without a pool (never crashes startup)', () => {
    expect(createRateLimitStore({ mode: 'memory' }).mode).toBe('memory');
    expect(createRateLimitStore({}).mode).toBe('memory');
    expect(createRateLimitStore({ mode: 'auto' }).mode).toBe('memory');
    // explicit postgres without pool → memory (documented misconfiguration path)
    expect(createRateLimitStore({ mode: 'postgres' }).mode).toBe('memory');
  });

  it('returns the PostgreSQL store when mode says so and a pool exists', () => {
    const pool = { query: vi.fn() };
    expect(createRateLimitStore({ pool, mode: 'postgres' }).mode).toBe('postgres');
    expect(createRateLimitStore({ pool, mode: 'auto' }).mode).toBe('postgres');
  });

  it('memory and postgres stores expose the same middleware-facing interface', () => {
    const mem = createMemoryRateLimitStore();
    const pg = createPostgresRateLimitStore({
      pool: { query: vi.fn() },
      cleanupIntervalMs: 60_000_000
    });
    for (const s of [mem, pg]) {
      expect(typeof s.increment).toBe('function');
      expect(typeof s.verify).toBe('function');
      expect(typeof s.cleanup).toBe('function');
      expect(typeof s.reset).toBe('function');
      expect(typeof s.mode).toBe('string');
    }
    expect(typeof pg.isDegraded).toBe('function');
    expect(typeof pg.recover).toBe('function');
    expect(typeof mem.size).toBe('function');
  });
});
