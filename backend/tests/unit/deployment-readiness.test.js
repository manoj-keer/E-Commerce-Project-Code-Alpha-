import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  buildVercelFrontend,
  normalizeFrontendApiBaseUrl
} from '../../../scripts/build-vercel-frontend.mjs';
import {
  createVercelApiProxyHandler,
  resolveConfiguredBackendOrigin,
  sanitizeProxiedSetCookie,
  validateProxyTargetPath
} from '../../../api/[...path].js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../../..');

describe('Prompt 20 & Prompt 23 — Deployment Configuration, Monorepo Parity & Same-Origin Proxy', () => {
  it('verifies vercel.json enforces static dist-frontend output, clean URLs, cache rules, and strict same-origin connect-src CSP', () => {
    const vercelConfig = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf8')
    );

    expect(vercelConfig.framework).toBeNull();
    expect(vercelConfig.buildCommand).toBe('npm run build:frontend');
    expect(vercelConfig.outputDirectory).toBe('dist-frontend');
    expect(vercelConfig.cleanUrls).toBe(true);

    const rewriteDestinations = new Set(
      (vercelConfig.rewrites || []).map((r) => `${r.source}->${r.destination}`)
    );
    expect(rewriteDestinations.has('/admin->/admin/index.html')).toBe(true);
    expect(rewriteDestinations.has('/products->/pages/products.html')).toBe(true);
    // API paths must never be swallowed by a catch-all frontend fallback rewrite
    expect(
      (vercelConfig.rewrites || []).some(
        (r) => r.source === '/(.*)' || r.source === '/:path*'
      )
    ).toBe(false);

    const globalHeaderRule = vercelConfig.headers.find((h) => h.source === '/(.*)');
    expect(globalHeaderRule).toBeDefined();
    const headerMap = new Map(
      globalHeaderRule.headers.map((entry) => [entry.key.toLowerCase(), entry.value])
    );

    expect(headerMap.get('x-content-type-options')).toBe('nosniff');
    expect(headerMap.get('x-frame-options')).toBe('DENY');
    const csp = headerMap.get('content-security-policy');
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain('https://res.cloudinary.com');
    expect(csp).not.toContain('https://*.onrender.com');
    expect(csp).not.toContain('unsafe-eval');
  });

  it('verifies render.yaml configures backend rootDir, deterministic npm ci install, COOKIE_SAME_SITE, migrations, and health check', () => {
    const renderYaml = fs.readFileSync(path.join(ROOT_DIR, 'render.yaml'), 'utf8');

    expect(renderYaml).toContain('runtime: node');
    expect(renderYaml).toContain('rootDir: backend');
    expect(renderYaml).toContain('buildCommand: npm ci --omit=dev && npm run lint');
    expect(renderYaml).toContain('preDeployCommand: npm run migrate:up');
    expect(renderYaml).toContain('startCommand: npm start');
    expect(renderYaml).toContain('healthCheckPath: /api/health');
    expect(renderYaml).toContain('key: NODE_ENV');
    expect(renderYaml).toContain('value: production');
    expect(renderYaml).toContain('key: DATABASE_URL');
    expect(renderYaml).toContain('key: FRONTEND_URL');
    expect(renderYaml).toContain('key: JWT_ACCESS_SECRET');
    expect(renderYaml).toContain('key: JWT_REFRESH_SECRET');
    expect(renderYaml).toContain('key: COOKIE_SECRET');
    expect(renderYaml).toContain('key: COOKIE_SAME_SITE');
    expect(renderYaml).toContain('value: lax');
  });

  it('keeps backend/package.json dependencies and backend/package-lock.json aligned with root tested versions', () => {
    const rootPkg = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')
    );
    const backendPkg = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'backend', 'package.json'), 'utf8')
    );

    const sharedRuntimeDeps = [
      'argon2',
      'cookie-parser',
      'cors',
      'dotenv',
      'express',
      'helmet',
      'jsonwebtoken',
      'pg',
      'zod'
    ];
    for (const dep of sharedRuntimeDeps) {
      expect(backendPkg.dependencies[dep]).toBe(rootPkg.dependencies[dep]);
    }
    expect(backendPkg.devDependencies['@electric-sql/pglite']).toBe(
      rootPkg.dependencies['@electric-sql/pglite']
    );
    expect(backendPkg.devDependencies.supertest).toBe(rootPkg.dependencies.supertest);
    expect(backendPkg.devDependencies.vitest).toBe(rootPkg.dependencies.vitest);

    expect(fs.existsSync(path.join(ROOT_DIR, 'backend', 'package-lock.json'))).toBe(
      true
    );
  });

  it('verifies .env.example and backend/.env.example contain only placeholder values and all required keys', () => {
    const requiredKeys = [
      'NODE_ENV',
      'PORT',
      'DATABASE_URL',
      'FRONTEND_URL',
      'JWT_ACCESS_SECRET',
      'JWT_REFRESH_SECRET',
      'COOKIE_SECRET',
      'COOKIE_SAME_SITE',
      'CLOUDINARY_CLOUD_NAME',
      'CLOUDINARY_API_KEY',
      'CLOUDINARY_API_SECRET'
    ];

    for (const relPath of ['.env.example', 'backend/.env.example']) {
      const content = fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
      for (const key of requiredKeys) {
        expect(content).toContain(`${key}=`);
      }
      expect(content).not.toContain('ais-dev-');
      expect(content).not.toContain('ais-pre-');
    }
  });

  it('validates API_BASE_URL normalization and builds an isolated Vercel frontend artifact defaulting to relative /api', () => {
    expect(normalizeFrontendApiBaseUrl('')).toBe('');
    expect(normalizeFrontendApiBaseUrl('https://codealpha-api.onrender.com/')).toBe(
      'https://codealpha-api.onrender.com'
    );
    expect(() => normalizeFrontendApiBaseUrl('*')).toThrow(/wildcard/i);
    expect(() => normalizeFrontendApiBaseUrl('http://api.example.com')).toThrow(/https/i);
    expect(() =>
      normalizeFrontendApiBaseUrl('https://user:secret@api.example.com')
    ).toThrow(/credentials/i);

    const tempOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codealpha-vercel-test-'));
    try {
      const result = buildVercelFrontend({
        outputDir: tempOutDir,
        apiBaseUrl: ''
      });

      expect(result.apiBaseUrl).toBe('');
      expect(fs.existsSync(path.join(tempOutDir, 'index.html'))).toBe(true);
      expect(fs.existsSync(path.join(tempOutDir, 'admin', 'index.html'))).toBe(true);
      expect(fs.existsSync(path.join(tempOutDir, 'backend'))).toBe(false);
      expect(fs.existsSync(path.join(tempOutDir, '.env'))).toBe(false);

      const generatedRuntimeConfig = fs.readFileSync(
        path.join(tempOutDir, 'js', 'config', 'runtime-config.js'),
        'utf8'
      );
      expect(generatedRuntimeConfig).toContain('apiBaseUrl: ""');
    } finally {
      fs.rmSync(tempOutDir, { recursive: true, force: true });
    }
  });

  it('validates same-origin Vercel API proxy configuration, path safety, Set-Cookie scoping, and request forwarding', async () => {
    expect(() => resolveConfiguredBackendOrigin('', { nodeEnv: 'production' })).toThrow(
      /not configured/i
    );
    expect(() => resolveConfiguredBackendOrigin('*', { nodeEnv: 'production' })).toThrow(
      /wildcard/i
    );
    expect(() =>
      resolveConfiguredBackendOrigin('http://insecure.example.com', {
        nodeEnv: 'production'
      })
    ).toThrow(/https/i);
    expect(() =>
      resolveConfiguredBackendOrigin('https://user:pass@api.example.com', {
        nodeEnv: 'production'
      })
    ).toThrow(/credentials/i);
    expect(
      resolveConfiguredBackendOrigin('https://api.store.example.com/subpath', {
        nodeEnv: 'production'
      })
    ).toBe('https://api.store.example.com');

    expect(validateProxyTargetPath('/api/products?page=2&featured=true')).toEqual({
      pathname: '/api/products',
      search: '?page=2&featured=true'
    });
    expect(() => validateProxyTargetPath('/api/../internal')).toThrow();
    expect(() => validateProxyTargetPath('/api/internal/metrics')).toThrow();
    expect(() => validateProxyTargetPath('//evil.example.com/api/auth')).toThrow();

    expect(
      sanitizeProxiedSetCookie(
        'ca_access_token=abc; Path=/api; Domain=api.example.com; HttpOnly; Secure; SameSite=Lax'
      )
    ).toBe('ca_access_token=abc; Path=/api; HttpOnly; Secure; SameSite=Lax');

    const capturedFetchCalls = [];
    const mockFetch = vi.fn(async (url, init) => {
      capturedFetchCalls.push({ url, init });
      const headers = new Headers({
        'content-type': 'application/json; charset=utf-8',
        'x-csrf-token': 'rotated-csrf-xyz'
      });
      headers.append(
        'set-cookie',
        'ca_access_token=tok1; Path=/api; Domain=backend.example.com; HttpOnly; Secure; SameSite=Lax'
      );
      headers.append(
        'set-cookie',
        'ca_csrf_nonce=nonce1; Path=/api; HttpOnly; Secure; SameSite=Lax'
      );
      return new Response(JSON.stringify({ success: true, data: { orderId: 'ord-1' } }), {
        status: 201,
        headers
      });
    });

    const handler = createVercelApiProxyHandler({
      fetchImpl: mockFetch,
      getBackendOrigin: () => 'https://backend.example.com'
    });

    const recordedHeaders = new Map();
    const res = {
      statusCode: 200,
      body: null,
      setHeader(k, v) {
        recordedHeaders.set(k.toLowerCase(), v);
      },
      end(chunk) {
        res.body = chunk ? chunk.toString('utf8') : '';
      }
    };

    await handler(
      {
        method: 'POST',
        url: '/api/checkout?mode=cod',
        headers: {
          host: 'store.vercel.app',
          origin: 'https://store.vercel.app',
          cookie: 'ca_access_token=old; ca_csrf_nonce=n1',
          'content-type': 'application/json',
          'x-csrf-token': 'csrf-hdr-1',
          'x-idempotency-key': 'chk_idem_12345678'
        },
        body: JSON.stringify({ addressId: 'addr-1', paymentMethod: 'COD' })
      },
      res
    );

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(capturedFetchCalls[0].url).toBe('https://backend.example.com/api/checkout?mode=cod');
    expect(capturedFetchCalls[0].init.method).toBe('POST');
    expect(capturedFetchCalls[0].init.redirect).toBe('manual');

    const forwardedHeaders = capturedFetchCalls[0].init.headers;
    expect(forwardedHeaders.get('origin')).toBe('https://store.vercel.app');
    expect(forwardedHeaders.get('x-csrf-token')).toBe('csrf-hdr-1');
    expect(forwardedHeaders.get('x-idempotency-key')).toBe('chk_idem_12345678');
    expect(forwardedHeaders.get('host')).toBeNull();

    expect(res.statusCode).toBe(201);
    expect(recordedHeaders.get('x-csrf-token')).toBe('rotated-csrf-xyz');
    expect(recordedHeaders.get('set-cookie')).toEqual([
      'ca_access_token=tok1; Path=/api; HttpOnly; Secure; SameSite=Lax',
      'ca_csrf_nonce=nonce1; Path=/api; HttpOnly; Secure; SameSite=Lax'
    ]);
    expect(JSON.parse(res.body)).toEqual({
      success: true,
      data: { orderId: 'ord-1' }
    });
  });
});
