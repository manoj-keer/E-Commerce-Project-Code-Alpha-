/**
 * Vanilla ES6+ HTTP API Client for communicating with the Express backend.
 * Uses credentials: 'include' for HttpOnly cookie support and captures
 * X-Request-Id and rate-limit response headers.
 */

export async function executeApiProbe(probeType, customRequestId = '') {
  const headers = {
    Accept: 'application/json'
  };

  if (customRequestId && customRequestId.trim().length > 0) {
    headers['X-Request-Id'] = customRequestId.trim();
  }

  let endpoint = '/api/health';
  let options = {
    method: 'GET',
    headers,
    credentials: 'include'
  };

  if (probeType === 'ready') {
    endpoint = '/api/ready';
  } else if (probeType === 'not-found') {
    endpoint = '/api/v1/unregistered-diagnostic-route';
  } else if (probeType === 'malformed-json') {
    endpoint = '/api/health';
    headers['Content-Type'] = 'application/json';
    options = {
      method: 'POST',
      headers,
      credentials: 'include',
      body: '{"malformedJsonPayload": true'
    };
  }

  const startTime = performance.now();
  const response = await fetch(endpoint, options);
  const latencyMs = (performance.now() - startTime).toFixed(1);

  let payload;
  try {
    payload = await response.json();
  } catch {
    payload = {
      success: false,
      message: 'Non-JSON response received'
    };
  }

  return {
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
    latencyMs: `${latencyMs} ms`,
    requestIdHeader: response.headers.get('x-request-id') || 'N/A',
    rateLimitRemaining:
      response.headers.get('x-ratelimit-remaining') !== null
        ? `${response.headers.get('x-ratelimit-remaining')} / ${response.headers.get('x-ratelimit-limit') || '100'}`
        : 'N/A',
    payload
  };
}
