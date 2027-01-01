import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

test('no-network-guard blocks direct external fetch and localhost->external redirects even with redirect:follow', async () => {
  // 1. Direct external fetch (uses RFC 2606 .invalid TLD so even a broken guard cannot reach external hosts)
  await assert.rejects(
    () => fetch('https://blocked-direct.invalid/api'),
    /Real outbound fetch blocked in tests/
  );

  // 2. Localhost server redirecting to external .invalid URL must be blocked without following
  const server = http.createServer((_req, res) => {
    res.writeHead(302, { Location: 'https://blocked-redirect.invalid/leak' });
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    // Attempt with init redirect: "follow"
    await assert.rejects(
      () => fetch(`http://127.0.0.1:${port}/redir`, { redirect: 'follow' }),
      /Real outbound fetch redirect blocked in tests/
    );

    // Attempt with Request({ redirect: "follow" })
    const req = new Request(`http://127.0.0.1:${port}/redir`, { redirect: 'follow' });
    await assert.rejects(
      () => fetch(req),
      /Real outbound fetch redirect blocked in tests/
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
