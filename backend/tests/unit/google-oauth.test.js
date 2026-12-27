import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateEnv } from '../../src/config/env.js';
import {
  createGoogleOAuthService,
  deriveCodeChallenge,
  generateCodeVerifier,
  safeEqual
} from '../../src/services/google-oauth.service.js';
import { logger } from '../../src/utils/logger.js';
import {
  decodeGoogleOAuthState,
  encodeGoogleOAuthState,
  getGoogleOAuthStateCookieOptions,
  getGoogleOAuthStateSetOptions
} from '../../src/utils/google-oauth-state.js';

const CLIENT_ID = '123456789012-testclient.apps.googleusercontent.com';
const CLIENT_SECRET = 'unit_test_placeholder_client_secret';
const REDIRECT = 'https://api.example.com/api/auth/google/callback';
const COOKIE_SECRET = 'unit_google_cookie_secret_with_32_chars_0001';

const BASE = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  FRONTEND_URL: 'https://shop.example.com',
  JWT_ACCESS_SECRET: 'unit_access_secret_key_with_at_least_32_chars_01',
  JWT_REFRESH_SECRET: 'unit_refresh_secret_key_with_at_least_32_chars_02',
  COOKIE_SECRET
};

const GOOGLE_OK = {
  GOOGLE_CLIENT_ID: CLIENT_ID,
  GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  GOOGLE_REDIRECT_URI: REDIRECT
};

function envWith(overrides) {
  return validateEnv({ ...BASE, ...overrides });
}

function validationMessage(overrides) {
  try {
    validateEnv({ ...BASE, ...overrides });
    return null;
  } catch (err) {
    return err.message;
  }
}

describe('PKCE (RFC 7636, S256)', () => {
  it('derives the RFC 7636 Appendix B challenge from the reference verifier', () => {
    expect(deriveCodeChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'
    );
  });

  it('generates verifiers of 43-128 unreserved characters with a matching challenge', () => {
    const verifier = generateCodeVerifier();
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(verifier.length).toBeLessThanOrEqual(128);
    expect(verifier).toMatch(/^[A-Za-z0-9\-._~]+$/);
    expect(deriveCodeChallenge(verifier)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generateCodeVerifier()).not.toBe(verifier);
  });
});

describe('Google environment validation', () => {
  it('accepts a complete, well-formed Google configuration', () => {
    const env = envWith(GOOGLE_OK);
    expect(env.GOOGLE_CLIENT_ID).toBe(CLIENT_ID);
    expect(env.GOOGLE_REDIRECT_URI).toBe(REDIRECT);
  });

  it('keeps password auth disabled by default (Google-only customer sign-in)', () => {
    expect(envWith(GOOGLE_OK).PASSWORD_AUTH_ENABLED).toBe(false);
    expect(envWith({ ...GOOGLE_OK, PASSWORD_AUTH_ENABLED: 'true' }).PASSWORD_AUTH_ENABLED).toBe(true);
  });

  it('requires all three Google settings in production', () => {
    const message = validationMessage({ NODE_ENV: 'production' });
    expect(message).toMatch(/GOOGLE_CLIENT_ID is required in production/);
    expect(message).toMatch(/GOOGLE_CLIENT_SECRET is required in production/);
    expect(message).toMatch(/GOOGLE_REDIRECT_URI is required in production/);
  });

  it('rejects a partial Google configuration', () => {
    const message = validationMessage({ GOOGLE_CLIENT_ID: CLIENT_ID });
    expect(message).toMatch(/GOOGLE_CLIENT_SECRET must be set together/);
    expect(message).toMatch(/GOOGLE_REDIRECT_URI must be set together/);
  });

  it('rejects a client ID that is not an OAuth Web client ID', () => {
    expect(validationMessage({ ...GOOGLE_OK, GOOGLE_CLIENT_ID: 'not-a-google-client' })).toMatch(
      /GOOGLE_CLIENT_ID must be a Google OAuth Web client ID/
    );
  });

  it('rejects a client secret containing whitespace, quotes, or line breaks without echoing it', () => {
    for (const bad of ['abc def', '"quoted-secret"', "'quoted'", 'line\nbreak', 'tab\tsecret']) {
      const message = validationMessage({ ...GOOGLE_OK, GOOGLE_CLIENT_SECRET: bad });
      expect(message).toMatch(/GOOGLE_CLIENT_SECRET contains whitespace, quotes, or control characters/);
      expect(message).not.toContain(bad.trim());
    }
  });

  it('trims surrounding whitespace from the secret (copy-paste safe)', () => {
    expect(envWith({ ...GOOGLE_OK, GOOGLE_CLIENT_SECRET: `  ${CLIENT_SECRET}\n` }).GOOGLE_CLIENT_SECRET).toBe(
      CLIENT_SECRET
    );
  });

  it('rejects non-HTTPS redirect URIs except localhost', () => {
    expect(
      validationMessage({ ...GOOGLE_OK, GOOGLE_REDIRECT_URI: 'http://api.example.com/api/auth/google/callback' })
    ).toMatch(/must use https/);
    expect(
      envWith({ ...GOOGLE_OK, GOOGLE_REDIRECT_URI: 'http://localhost:3000/api/auth/google/callback' })
        .GOOGLE_REDIRECT_URI
    ).toBe('http://localhost:3000/api/auth/google/callback');
  });

  it('accepts both served callback paths and rejects any other path', () => {
    const dev = 'https://ais-dev-xwbptfrd3fnx3dulvenizh-128799214022.asia-east1.run.app/auth/callback';
    const pre = 'https://ais-pre-xwbptfrd3fnx3dulvenizh-128799214022.asia-east1.run.app/auth/callback';
    expect(envWith({ ...GOOGLE_OK, GOOGLE_REDIRECT_URI: dev }).GOOGLE_REDIRECT_URI).toBe(dev);
    expect(envWith({ ...GOOGLE_OK, GOOGLE_REDIRECT_URI: pre }).GOOGLE_REDIRECT_URI).toBe(pre);
    expect(validationMessage({ ...GOOGLE_OK, GOOGLE_REDIRECT_URI: 'https://x.example.com/evil' })).toMatch(
      /path must be one of/
    );
  });

  it('rejects redirect URIs with query strings', () => {
    expect(validationMessage({ ...GOOGLE_OK, GOOGLE_REDIRECT_URI: `${REDIRECT}?x=1` })).toMatch(
      /without query or fragment/
    );
  });
});

describe('Authorization request construction', () => {
  it('builds an S256 PKCE request with state, nonce, and the Google scopes, without the secret', () => {
    const service = createGoogleOAuthService({ env: envWith(GOOGLE_OK) });
    const req = service.createAuthorizationRequest();
    const url = new URL(req.url);
    expect(url.searchParams.get('code_challenge')).toBe(deriveCodeChallenge(req.codeVerifier));
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')).toBe(req.state);
    expect(url.searchParams.get('nonce')).toBe(req.nonce);
    expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT);
    expect(req.url).not.toContain(CLIENT_SECRET);
    expect(req.url).not.toContain(req.codeVerifier);
  });

  it('refuses to build a request when Google settings are missing (503)', () => {
    const service = createGoogleOAuthService({ env: envWith({}) });
    expect(service.isConfigured).toBe(false);
    expect(() => service.createAuthorizationRequest()).toThrow(
      expect.objectContaining({ code: 'GOOGLE_OAUTH_NOT_CONFIGURED', statusCode: 503 })
    );
  });

  it('generates a fresh state, nonce, and verifier for every request', () => {
    const service = createGoogleOAuthService({ env: envWith(GOOGLE_OK) });
    const a = service.createAuthorizationRequest();
    const b = service.createAuthorizationRequest();
    expect(a.state).not.toBe(b.state);
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.codeVerifier).not.toBe(b.codeVerifier);
  });
});

describe('Token exchange failure handling', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function serviceWithClient(client) {
    return createGoogleOAuthService({ env: envWith(GOOGLE_OK), createOAuthClient: () => client });
  }

  it('maps Google invalid_client (bad secret) to a safe 401 and logs only the Google error code', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const service = serviceWithClient({
      getToken: async () => {
        const err = new Error(`invalid_client ${CLIENT_SECRET}`);
        err.response = { data: { error: 'invalid_client' } };
        throw err;
      }
    });

    const failure = await service
      .exchangeAuthorizationCode({ code: 'c', codeVerifier: 'v'.repeat(50) })
      .catch((e) => e);

    expect(failure).toMatchObject({ statusCode: 401, code: 'GOOGLE_TOKEN_EXCHANGE_FAILED' });
    expect(failure.message).not.toContain(CLIENT_SECRET);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain('invalid_client');
    expect(logged).not.toContain(CLIENT_SECRET);
  });

  it('maps invalid_grant (bad or replayed code, PKCE mismatch) to GOOGLE_TOKEN_EXCHANGE_FAILED', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const service = serviceWithClient({
      getToken: async () => {
        const err = new Error('invalid_grant');
        err.response = { data: { error: 'invalid_grant' } };
        throw err;
      }
    });
    await expect(service.exchangeAuthorizationCode({ code: 'x', codeVerifier: 'y' })).rejects.toMatchObject({
      code: 'GOOGLE_TOKEN_EXCHANGE_FAILED'
    });
  });

  it('rejects a successful token response that lacks an ID token', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const service = serviceWithClient({ getToken: async () => ({ tokens: { access_token: 'a' } }) });
    await expect(service.exchangeAuthorizationCode({ code: 'x', codeVerifier: 'y' })).rejects.toMatchObject({
      code: 'GOOGLE_ID_TOKEN_MISSING'
    });
  });

  it('returns the ID token on a successful exchange and sends the PKCE verifier and redirect URI', async () => {
    let received;
    const service = serviceWithClient({
      getToken: async (opts) => {
        received = opts;
        return { tokens: { id_token: 'header.payload.sig' } };
      }
    });
    const result = await service.exchangeAuthorizationCode({ code: 'auth-code', codeVerifier: 'verifier-value' });
    expect(result).toEqual({ idToken: 'header.payload.sig' });
    expect(received).toMatchObject({
      code: 'auth-code',
      codeVerifier: 'verifier-value',
      redirect_uri: REDIRECT
    });
  });

  it('rejects an ID token that is not a valid Google-signed JWT (real google-auth-library path, no network)', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const service = createGoogleOAuthService({ env: envWith(GOOGLE_OK) });
    await expect(
      service.verifyIdToken({ idToken: 'not-a-jwt', expectedNonce: 'n'.repeat(43) })
    ).rejects.toMatchObject({ code: 'GOOGLE_ID_TOKEN_INVALID', statusCode: 401 });
  });
});

describe('ID token claim checks', () => {
  function serviceReturningPayload(payload) {
    return createGoogleOAuthService({
      env: envWith(GOOGLE_OK),
      createOAuthClient: () => ({
        verifyIdToken: async () => ({ getPayload: () => payload })
      })
    });
  }

  const good = {
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    sub: '1098765432100000001',
    email: 'Grace@Example.com',
    email_verified: true,
    name: 'Grace Hopper',
    nonce: 'expected-nonce-value-0000000000000000000'
  };

  it('returns the normalized identity for a valid payload', async () => {
    const identity = await serviceReturningPayload(good).verifyIdToken({
      idToken: 't',
      expectedNonce: good.nonce
    });
    expect(identity).toEqual({
      sub: good.sub,
      email: 'Grace@Example.com',
      emailVerified: true,
      fullName: 'Grace Hopper'
    });
  });

  it('accepts the bare accounts.google.com issuer form', async () => {
    await expect(
      serviceReturningPayload({ ...good, iss: 'accounts.google.com' }).verifyIdToken({
        idToken: 't',
        expectedNonce: good.nonce
      })
    ).resolves.toMatchObject({ sub: good.sub });
  });

  it('rejects a nonce mismatch (replayed ID token)', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    await expect(
      serviceReturningPayload(good).verifyIdToken({ idToken: 't', expectedNonce: 'different-nonce' })
    ).rejects.toMatchObject({ code: 'GOOGLE_NONCE_MISMATCH' });
  });

  it('rejects a missing nonce claim', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const { nonce, ...withoutNonce } = good;
    await expect(
      serviceReturningPayload(withoutNonce).verifyIdToken({ idToken: 't', expectedNonce: nonce })
    ).rejects.toMatchObject({ code: 'GOOGLE_NONCE_MISMATCH' });
  });

  it('rejects an untrusted issuer', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    await expect(
      serviceReturningPayload({ ...good, iss: 'https://login.example.net' }).verifyIdToken({
        idToken: 't',
        expectedNonce: good.nonce
      })
    ).rejects.toMatchObject({ code: 'GOOGLE_ID_TOKEN_INVALID' });
  });

  it('rejects a payload without an email address', async () => {
    await expect(
      serviceReturningPayload({ ...good, email: undefined }).verifyIdToken({
        idToken: 't',
        expectedNonce: good.nonce
      })
    ).rejects.toMatchObject({ code: 'GOOGLE_EMAIL_MISSING' });
  });

  it('reports email_verified=false without throwing (enforced by the auth service)', async () => {
    const identity = await serviceReturningPayload({ ...good, email_verified: false }).verifyIdToken({
      idToken: 't',
      expectedNonce: good.nonce
    });
    expect(identity.emailVerified).toBe(false);
  });
});

describe('Signed OAuth state cookie', () => {
  const values = { state: 's'.repeat(43), nonce: 'n'.repeat(43), codeVerifier: 'v'.repeat(64) };

  it('round-trips state, nonce, and verifier', () => {
    const encoded = encodeGoogleOAuthState(values, COOKIE_SECRET);
    expect(decodeGoogleOAuthState(encoded, COOKIE_SECRET)).toEqual(values);
  });

  it('rejects a cookie signed with a different secret', () => {
    const encoded = encodeGoogleOAuthState(values, COOKIE_SECRET);
    expect(decodeGoogleOAuthState(encoded, 'another_secret_value_that_is_32_chars_long_xx')).toBeNull();
  });

  it('rejects a tampered payload', () => {
    const encoded = encodeGoogleOAuthState(values, COOKIE_SECRET);
    const [, sig] = encoded.split('.');
    const forgedBody = Buffer.from(JSON.stringify({ ...values, codeVerifier: 'x', exp: 9999999999 })).toString('base64url');
    expect(decodeGoogleOAuthState(`${forgedBody}.${sig}`, COOKIE_SECRET)).toBeNull();
  });

  it('rejects an expired cookie (10-minute lifetime)', () => {
    const issuedAt = Date.now() - 11 * 60 * 1000;
    const encoded = encodeGoogleOAuthState(values, COOKIE_SECRET, issuedAt);
    expect(decodeGoogleOAuthState(encoded, COOKIE_SECRET)).toBeNull();
  });

  it('rejects malformed input', () => {
    expect(decodeGoogleOAuthState(undefined, COOKIE_SECRET)).toBeNull();
    expect(decodeGoogleOAuthState('no-dot-here', COOKIE_SECRET)).toBeNull();
    expect(decodeGoogleOAuthState('.', COOKIE_SECRET)).toBeNull();
  });

  it('uses HttpOnly + SameSite=Lax attributes and a 10-minute max age on set', () => {
    const env = envWith(GOOGLE_OK);
    const clear = getGoogleOAuthStateCookieOptions(env);
    expect(clear).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/' });
    expect(clear).not.toHaveProperty('maxAge');
    expect(getGoogleOAuthStateSetOptions(env)).toMatchObject({ maxAge: 600000, httpOnly: true });
  });
});

describe('safeEqual', () => {
  it('compares strings in constant time and tolerates mismatched lengths and types', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual(undefined, 'abc')).toBe(false);
    expect(safeEqual('abc', null)).toBe(false);
  });
});
