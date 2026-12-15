import { describe, expect, it } from 'vitest';
import { validateEnv } from '../../src/config/env.js';

const VALID_TEST_ENV = {
  NODE_ENV: 'test',
  PORT: '4000',
  DATABASE_URL:
    'postgresql://test_user:test_pass@ep-unit-test.us-east-2.aws.neon.tech/codealpha_test?sslmode=require',
  FRONTEND_URL: 'https://store.codealpha.dev,http://localhost:3000',
  JWT_ACCESS_SECRET: 'a_very_strong_access_secret_with_at_least_32_characters_01',
  JWT_REFRESH_SECRET: 'a_very_strong_refresh_secret_with_at_least_32_characters_02',
  COOKIE_SECRET: 'a_very_strong_cookie_secret_with_at_least_32_characters_03'
};

describe('Environment Configuration Validation (env.js)', () => {
  it('validates and freezes a complete, valid configuration object', () => {
    const config = validateEnv(VALID_TEST_ENV);

    expect(config.NODE_ENV).toBe('test');
    expect(config.PORT).toBe(4000);
    expect(config.DB_POOL_MAX).toBe(10);
    expect(Object.isFrozen(config)).toBe(true);
  });

  it('fails fast when DATABASE_URL is missing or not a PostgreSQL URI', () => {
    expect(() =>
      validateEnv({
        ...VALID_TEST_ENV,
        DATABASE_URL: ''
      })
    ).toThrow(/DATABASE_URL/i);

    expect(() =>
      validateEnv({
        ...VALID_TEST_ENV,
        DATABASE_URL: 'mysql://localhost:3306/wrong_engine'
      })
    ).toThrow(/DATABASE_URL must be a valid postgres/i);
  });

  it('fails fast when FRONTEND_URL is missing, invalid, or uses a wildcard (*)', () => {
    expect(() =>
      validateEnv({
        ...VALID_TEST_ENV,
        FRONTEND_URL: undefined
      })
    ).toThrow(/FRONTEND_URL is required/i);

    expect(() =>
      validateEnv({
        ...VALID_TEST_ENV,
        FRONTEND_URL: '*'
      })
    ).toThrow(/wildcard \* is forbidden/i);

    expect(() =>
      validateEnv({
        ...VALID_TEST_ENV,
        FRONTEND_URL: 'not-a-valid-url'
      })
    ).toThrow(/FRONTEND_URL/i);
  });

  it('fails fast when cryptographic secrets are missing or shorter than 32 characters', () => {
    expect(() =>
      validateEnv({
        ...VALID_TEST_ENV,
        JWT_ACCESS_SECRET: 'short_secret'
      })
    ).toThrow(/JWT_ACCESS_SECRET must be at least 32 characters/i);

    expect(() =>
      validateEnv({
        ...VALID_TEST_ENV,
        JWT_REFRESH_SECRET: 'too_short'
      })
    ).toThrow(/JWT_REFRESH_SECRET must be at least 32 characters/i);

    expect(() =>
      validateEnv({
        ...VALID_TEST_ENV,
        COOKIE_SECRET: ''
      })
    ).toThrow(/COOKIE_SECRET/i);
  });

  it('fails fast when PORT or NODE_ENV contains invalid values', () => {
    expect(() =>
      validateEnv({
        ...VALID_TEST_ENV,
        PORT: '70000'
      })
    ).toThrow(/PORT must be between 1 and 65535/i);

    expect(() =>
      validateEnv({
        ...VALID_TEST_ENV,
        NODE_ENV: 'staging-invalid'
      })
    ).toThrow(/NODE_ENV/i);
  });

  it('never leaks raw secret values or database passwords in validation error messages', () => {
    const leakedDbUrl = 'postgresql://admin:SuperSecretDbPass999@localhost:5432/db';
    try {
      validateEnv({
        ...VALID_TEST_ENV,
        DATABASE_URL: leakedDbUrl,
        JWT_ACCESS_SECRET: 'ShortSecretValue123'
      });
      expect.unreachable('Validation should have thrown');
    } catch (err) {
      expect(err.message).not.toContain('SuperSecretDbPass999');
      expect(err.message).not.toContain('ShortSecretValue123');
    }
  });
});
