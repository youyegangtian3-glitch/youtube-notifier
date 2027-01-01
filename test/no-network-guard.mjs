// Test-time outbound globalThis.fetch guard for youtube-notifier.
// Loaded via `node --import ./test/no-network-guard.mjs` before test modules.
// Allows only http://127.0.0.1 / http://localhost / http://[::1] and enforces
// non-overridable redirect: "manual" to block localhost -> external redirects.

const originalFetch = globalThis.fetch;

function isAllowedLocalHttpUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:') return false;
  return (
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === 'localhost' ||
    parsed.hostname === '[::1]'
  );
}

function extractUrlString(input) {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (input && typeof input === 'object' && typeof input.url === 'string') {
    return input.url;
  }
  return '';
}

globalThis.fetch = async function guardedFetch(input, init) {
  const urlStr = extractUrlString(input);
  if (!isAllowedLocalHttpUrl(urlStr)) {
    throw new Error(`Real outbound fetch blocked in tests: ${urlStr}`);
  }

  // Enforce redirect: "manual" in a way neither init nor Request can override.
  const safeInit = { ...(init || {}), redirect: 'manual' };
  const safeInput =
    typeof Request !== 'undefined' && input instanceof Request
      ? new Request(input, { redirect: 'manual' })
      : input;

  const res = await originalFetch(safeInput, safeInit);

  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get('location');
    if (location) {
      const resolved = new URL(location, urlStr).href;
      if (!isAllowedLocalHttpUrl(resolved)) {
        throw new Error(`Real outbound fetch redirect blocked in tests: ${resolved}`);
      }
    }
  }

  return res;
};
