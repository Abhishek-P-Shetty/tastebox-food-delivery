import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { handleApiRequest } from './routes/api.js';
import { IS_PRODUCTION, TRUST_PROXY } from './config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

function applySecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
  );
  if (IS_PRODUCTION) {
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
  }
}

/**
 * Create an HTTP server instance wired to the provided PostgreSQL database adapter.
 */
export function createApp(db) {
  const metrics = {
    totalRequests: 0,
    errorCount: 0,
    totalDurationMs: 0
  };

  const server = http.createServer(async (req, res) => {
    const start = performance.now();
    applySecurityHeaders(res);

    // Behind an HTTPS proxy, send plain-http visitors to https (production only).
    if (IS_PRODUCTION && TRUST_PROXY && req.headers['x-forwarded-proto'] === 'http' && req.headers.host) {
      res.writeHead(308, { Location: `https://${req.headers.host}${req.url}` });
      res.end();
      return;
    }

    res.on('finish', () => {
      metrics.totalRequests += 1;
      metrics.totalDurationMs += performance.now() - start;
    });

    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

    if (url.pathname.startsWith('/api/')) {
      await handleApiRequest(req, res, db, metrics);
      return;
    }

    // Serve static frontend files safely (prevent path traversal)
    let cleanPath;
    try {
      cleanPath = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Bad Request');
      return;
    }
    if (cleanPath.includes('\0')) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Bad Request');
      return;
    }
    const resolvedPath = path.resolve(PUBLIC_DIR, `.${cleanPath}`);
    if (resolvedPath !== PUBLIC_DIR && !resolvedPath.startsWith(PUBLIC_DIR + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Forbidden');
      return;
    }

    let targetFile = resolvedPath;
    if (!fs.existsSync(targetFile) || fs.statSync(targetFile).isDirectory()) {
      // SPA fallback to index.html for client-side navigation
      targetFile = path.join(PUBLIC_DIR, 'index.html');
    }

    const ext = path.extname(targetFile).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    fs.readFile(targetFile, (err, content) => {
      if (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Internal Server Error');
        return;
      }
      const isHtml = ext === '.html' || targetFile.endsWith('index.html');
      res.writeHead(200, {
        'Content-Type': contentType,
        // HTML always revalidates; static assets may be cached briefly in production.
        'Cache-Control': isHtml || !IS_PRODUCTION ? 'no-cache' : 'public, max-age=3600'
      });
      res.end(content);
    });
  });

  return server;
}
