import { describe, expect, it } from 'vitest';
import { validateEnv, validateMigrationEnv } from '../../src/config/env.js';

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

  it('rejects partial Cloudinary credentials unless all three are provided together', () => {
    expect(() =>
      validateEnv({
        ...VALID_TEST_ENV,
        CLOUDINARY_CLOUD_NAME: 'codealpha-cloud',
        CLOUDINARY_API_KEY: '1234567890'
      })
    ).toThrow(/Incomplete Cloudinary configuration/i);

    const complete = validateEnv({
      ...VALID_TEST_ENV,
      CLOUDINARY_CLOUD_NAME: 'codealpha-cloud',
      CLOUDINARY_API_KEY: '1234567890',
      CLOUDINARY_API_SECRET: 'cloudinary_secret_value_abc'
    });
    expect(complete.CLOUDINARY_CLOUD_NAME).toBe('codealpha-cloud');
  });

  it('enforces distinct, non-placeholder cryptographic secrets when NODE_ENV is production', () => {
    expect(() =>
      validateEnv({
        ...VALID_TEST_ENV,
        NODE_ENV: 'production',
        JWT_ACCESS_SECRET: 'replace_with_unique_32_plus_char_random_access_secret'
      })
    ).toThrow(/template placeholder/i);

    expect(() =>
      validateEnv({
        ...VALID_TEST_ENV,
        NODE_ENV: 'production',
        JWT_REFRESH_SECRET: VALID_TEST_ENV.JWT_ACCESS_SECRET
      })
    ).toThrow(/distinct cryptographic secrets/i);
  });

  it('validates migration CLI environment using DATABASE_URL only without requiring web secrets', () => {
    const migrationEnv = validateMigrationEnv({
      NODE_ENV: 'production',
      DATABASE_URL:
        'postgresql://mig_user:mig_pass@ep-db.us-east-2.aws.neon.tech/codealpha_prod?sslmode=require'
    });

    expect(migrationEnv.NODE_ENV).toBe('production');
    expect(migrationEnv.DATABASE_URL).toContain('neon.tech');
    expect(migrationEnv.DB_POOL_MAX).toBe(10);

    // Web startup validateEnv MUST still reject missing web security secrets
    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        DATABASE_URL: migrationEnv.DATABASE_URL
      })
    ).toThrow(/FRONTEND_URL|JWT_ACCESS_SECRET|COOKIE_SECRET/i);
  });

  it('fails fast in validateMigrationEnv when DATABASE_URL is missing or invalid without leaking passwords', () => {
    expect(() =>
      validateMigrationEnv({
        NODE_ENV: 'production'
      })
    ).toThrow(/DATABASE_URL is required/i);

    const sensitiveUrl = 'mysql://admin:DbLeakCheck999@127.0.0.1:3306/wrong';
    try {
      validateMigrationEnv({
        DATABASE_URL: sensitiveUrl
      });
      expect.unreachable('Migration validation should reject non-postgres URL');
    } catch (err) {
      expect(err.message).toMatch(/valid postgres/i);
      expect(err.message).not.toContain('DbLeakCheck999');
    }
  });
});
