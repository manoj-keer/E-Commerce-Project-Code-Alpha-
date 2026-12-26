import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { validateEnv } from '../../src/config/env.js';

const env = validateEnv({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  FRONTEND_URL: 'https://shop.example.com',
  JWT_ACCESS_SECRET: 'same_origin_access_secret_key_32_chars_0001',
  JWT_REFRESH_SECRET: 'same_origin_refresh_secret_key_32_chars_002',
  COOKIE_SECRET: 'same_origin_cookie_secret_key_32_chars_00003',
  LOG_LEVEL: 'silent'
});

function buildApp() {
  return createApp({
    env,
    authRepository: {},
    checkDatabase: async () => ({ connected: true, latencyMs: 1 }),
    serveStaticFrontend: false,
    registerAdditionalRoutes(app) {
      app.get('/static-probe.js', (req, res) => res.type('js').send('ok'));
    }
  });
}

describe('same-origin requests on the served host (preview / single-host)', () => {
  it('serves same-origin asset requests that carry an Origin header (no CORS block)', async () => {
    const res = await request(buildApp())
      .get('/static-probe.js')
      .set('Host', 'preview.example.run.app')
      .set('Origin', 'https://preview.example.run.app');
    expect(res.status).toBe(200);
  });

  it('still blocks cross-site Origin headers on assets (CORS unchanged)', async () => {
    const res = await request(buildApp())
      .get('/static-probe.js')
      .set('Host', 'preview.example.run.app')
      .set('Origin', 'https://evil.example.net');
    expect(res.status).toBe(403);
    expect(res.body.code ?? res.body.errorCode ?? res.text).toMatch(/CORS|not permitted/i);
  });

  it('still blocks cross-site state-changing API requests (CSRF Origin check unchanged)', async () => {
    const res = await request(buildApp())
      .post('/api/auth/logout')
      .set('Host', 'preview.example.run.app')
      .set('Origin', 'https://evil.example.net');
    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/not permitted/i);
  });

  it('allows same-origin state-changing requests past the Origin check (token still required)', async () => {
    const res = await request(buildApp())
      .post('/api/auth/logout')
      .set('Host', 'preview.example.run.app')
      .set('Origin', 'https://preview.example.run.app');
    expect(res.status).toBe(403); // CSRF token missing -> rejected by token check, not origin check
    expect(res.body.message).not.toMatch(/origin is not permitted/i);
  });
});
