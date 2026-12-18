import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const SOURCE_FRONTEND_DIR = path.join(ROOT_DIR, 'frontend');
const OUTPUT_DIR = path.join(ROOT_DIR, 'dist-frontend');

/**
 * Validates an optional public backend API origin supplied during frontend build.
 * Rejects wildcard values, embedded credentials, and non-HTTPS production URLs.
 *
 * @param {string | undefined} rawValue
 * @returns {string}
 */
export function normalizeFrontendApiBaseUrl(rawValue) {
  const trimmed = String(rawValue || '').trim();
  if (!trimmed) {
    return '';
  }

  if (trimmed === '*') {
    throw new Error('API_BASE_URL cannot be a wildcard (*)');
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('API_BASE_URL must be a valid http:// or https:// URL');
  }

  if (parsed.username || parsed.password) {
    throw new Error('API_BASE_URL must not embed credentials');
  }

  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    throw new Error('API_BASE_URL must use https:// for deployed environments');
  }

  return parsed.origin;
}

/**
 * Builds the isolated static `/dist-frontend` directory for Vercel deployment.
 * Ensures zero backend source files or `.env` secrets are ever included.
 *
 * @param {{ sourceDir?: string, outputDir?: string, apiBaseUrl?: string }} [options={}]
 * @returns {{ outputDir: string, apiBaseUrl: string }}
 */
export function buildVercelFrontend(options = {}) {
  const sourceDir = options.sourceDir || SOURCE_FRONTEND_DIR;
  const outputDir = options.outputDir || OUTPUT_DIR;
  const rawApiBase =
    options.apiBaseUrl !== undefined
      ? options.apiBaseUrl
      : process.env.API_BASE_URL || process.env.VITE_API_BASE_URL || '';

  const apiBaseUrl = normalizeFrontendApiBaseUrl(rawApiBase);

  fs.rmSync(outputDir, { recursive: true, force: true });
  fs.cpSync(sourceDir, outputDir, {
    recursive: true,
    filter: (srcPath) => !path.basename(srcPath).startsWith('.env')
  });

  const runtimeConfigPath = path.join(outputDir, 'js', 'config', 'runtime-config.js');
  const runtimeConfigCode = [
    '// Auto-generated during frontend deployment build. Do not store secrets here.',
    `export const RUNTIME_CONFIG = Object.freeze({ apiBaseUrl: ${JSON.stringify(apiBaseUrl)} });`,
    ''
  ].join('\n');
  fs.writeFileSync(runtimeConfigPath, runtimeConfigCode, 'utf8');

  const jsFilesToCheck = [
    'js/main.js',
    'js/config/env.js',
    'js/config/runtime-config.js',
    'js/api/http-client.js',
    'admin/js/admin.js'
  ];

  for (const relPath of jsFilesToCheck) {
    const absPath = path.join(outputDir, relPath);
    if (fs.existsSync(absPath)) {
      execFileSync(process.execPath, ['--check', absPath], { stdio: 'pipe' });
    }
  }

  return { outputDir, apiBaseUrl };
}

const currentFilePath = fileURLToPath(import.meta.url);
if (process.argv[1] && currentFilePath === process.argv[1]) {
  const result = buildVercelFrontend();
  console.log(
    `Vercel frontend built cleanly at ${path.relative(ROOT_DIR, result.outputDir)} (apiBaseUrl: ${
      result.apiBaseUrl || 'relative /api'
    })`
  );
}
