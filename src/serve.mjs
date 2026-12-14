import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DOCS_DIR = path.resolve(__dirname, '../docs');
const DEFAULT_PORT = Number(process.env.YT_DASHBOARD_PORT) || 4899;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

export function createDashboardServer(docsDir = DOCS_DIR) {
  const rootReal = path.resolve(docsDir);

  return http.createServer(async (req, res) => {
    const end = (status, body = '', type = 'text/plain; charset=utf-8') => {
      res.writeHead(status, {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
      });
      res.end(body);
    };

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return end(405, 'Method Not Allowed');
    }

    try {
      const rawUrl = String(req.url || '/');
      if (rawUrl.includes('..') || /%2e%2e/i.test(rawUrl)) {
        return end(403, 'Forbidden');
      }
      const reqPath = new URL(rawUrl, 'http://127.0.0.1').pathname;
      const relPath = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
      const candidate = path.resolve(rootReal, relPath);
      const relCheck = path.relative(rootReal, candidate);
      if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
        return end(403, 'Forbidden');
      }

      const data = await fs.readFile(candidate);
      const ext = path.extname(candidate).toLowerCase();
      return end(200, req.method === 'HEAD' ? '' : data, MIME[ext] || 'application/octet-stream');
    } catch (err) {
      return end(err.code === 'ENOENT' ? 404 : 500, err.code === 'ENOENT' ? 'Not Found' : 'Server Error');
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createDashboardServer(DOCS_DIR);
  server.listen(DEFAULT_PORT, '127.0.0.1', () => {
    console.log(`YouTube専用ページ（ローカルPC版）: http://127.0.0.1:${DEFAULT_PORT}`);
  });
}
