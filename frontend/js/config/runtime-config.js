/**
 * Default runtime configuration for local development and monolithic serving.
 * When built for Vercel (`npm run build:frontend`), `API_BASE_URL` can be injected
 * into the generated `/dist-frontend/js/config/runtime-config.js` artifact.
 */
export const RUNTIME_CONFIG = Object.freeze({
  apiBaseUrl: ''
});
