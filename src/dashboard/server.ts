/**
 * Dashboard Server — Этап 8
 *
 * HTTP server on port 3000 (DASHBOARD_PORT env var to override).
 * Routes:
 *   /api/events  → SSE live stream
 *   /api/*       → REST API
 *   /*           → static files from dashboard/dist/ (frontend build)
 *   /            → embedded placeholder until frontend is built
 *
 * No external dependencies — plain Node.js http module.
 */

import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { logger } from '../logger.js';
import { handleApiRequest } from './api.js';
import { handleSseRequest, initSse } from './sse.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const DEFAULT_PORT = 5000; // Replit preview expects port 5000

// Static frontend build (Этап 9 will populate this)
const DIST_DIR = path.resolve(__dirname, '../../dashboard/dist');

// Placeholder HTML served until the frontend is built
const PLACEHOLDER_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>NanoClaw Dashboard</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { background: #0f1117; color: #e2e8f0; font-family: 'SF Mono', monospace;
           display: flex; flex-direction: column; align-items: center;
           justify-content: center; min-height: 100vh; gap: 24px; }
    h1 { font-size: 1.5rem; font-weight: 600; color: #7dd3fc; letter-spacing: 0.05em; }
    p  { color: #94a3b8; font-size: 0.875rem; }
    .status { background: #1e293b; border: 1px solid #334155; border-radius: 8px;
              padding: 16px 24px; min-width: 320px; }
    .row { display: flex; justify-content: space-between; padding: 4px 0;
           font-size: 0.8rem; border-bottom: 1px solid #1e293b; }
    .row:last-child { border: none; }
    .key { color: #94a3b8; }
    .val { color: #34d399; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #34d399;
           display: inline-block; margin-right: 8px;
           animation: pulse 2s ease-in-out infinite; }
    @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.3; } }
    a { color: #7dd3fc; text-decoration: none; font-size: 0.8rem; }
    a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <div>
    <span class="dot"></span>
    <h1>NanoClaw Dashboard</h1>
  </div>
  <p>Backend API is running. Frontend (Этап 9) not built yet.</p>
  <div class="status" id="status">
    <div class="row"><span class="key">API</span><span class="val">loading...</span></div>
  </div>
  <div style="display:flex;gap:16px">
    <a href="/api/agent">→ /api/agent</a>
    <a href="/api/tasks">→ /api/tasks</a>
    <a href="/api/stats">→ /api/stats</a>
    <a href="/api/events">→ /api/events (SSE)</a>
  </div>
  <script>
    async function load() {
      try {
        const r = await fetch('/api/agent');
        const d = await r.json();
        const box = document.getElementById('status');
        box.innerHTML = [
          ['agent_id', d.agent_id],
          ['role', d.role],
          ['model', d.model],
          ['status', d.status],
          ['uptime', Math.round(d.uptime_seconds / 60) + ' min'],
          ['active_tasks', d.active_tasks],
          ['sse_clients', d.sse_clients],
          ['version', d.version],
        ].map(([k,v]) =>
          '<div class="row"><span class="key">' + k + '</span><span class="val">' + v + '</span></div>'
        ).join('');
      } catch(e) {
        document.getElementById('status').innerHTML =
          '<div class="row"><span class="key">error</span><span class="val">' + e.message + '</span></div>';
      }
    }
    load();
    setInterval(load, 5000);
  </script>
</body>
</html>`;

// ============================================================================
// MIME types for static file serving
// ============================================================================

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.mjs':  'application/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png':  'image/png',
  '.svg':  'image/svg+xml',
  '.ico':  'image/x-icon',
  '.woff2':'font/woff2',
};

// ============================================================================
// Request handler
// ============================================================================

function handleRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): void {
  const url = req.url ?? '/';

  // 1. SSE endpoint
  if (url.startsWith('/api/events')) {
    handleSseRequest(req, res);
    return;
  }

  // 2. REST API
  if (handleApiRequest(req, res)) return;

  // 3. Static files (if frontend is built)
  if (fs.existsSync(DIST_DIR)) {
    serveStatic(url, res);
    return;
  }

  // 4. Placeholder
  if (url === '/' || url === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(PLACEHOLDER_HTML);
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
}

function serveStatic(url: string, res: http.ServerResponse): void {
  // Strip query string
  const pathname = url.split('?')[0];

  // Security: no path traversal
  const safePath = pathname.replace(/\.\./g, '').replace(/\/+/g, '/');
  let filePath = path.join(DIST_DIR, safePath);

  const isAsset = safePath.startsWith('/assets/');

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    // SPA fallback only for non-asset paths (assets 404 cleanly)
    if (isAsset) { res.writeHead(404); res.end('Not found'); return; }
    filePath = path.join(DIST_DIR, 'index.html');
  }

  if (!fs.existsSync(filePath)) {
    res.writeHead(404); res.end('Not found'); return;
  }

  const ext = path.extname(filePath);
  const mime = MIME[ext] ?? 'application/octet-stream';
  // index.html must not be cached — hashed assets (JS/CSS) can be cached long-term
  const isHtml = ext === '.html' || ext === '';
  const cacheControl = isHtml ? 'no-store' : 'public, max-age=31536000, immutable';

  try {
    const data = fs.readFileSync(filePath);
    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': cacheControl });
    res.end(data);
  } catch {
    res.writeHead(500); res.end('Read error');
  }
}

// ============================================================================
// Public: start dashboard server
// ============================================================================

function bindServer(port: number, label: string): void {
  const server = http.createServer(handleRequest);
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      logger.warn({ port }, `[dashboard] ${label} port in use — skipped`);
    } else {
      logger.warn({ err }, `[dashboard] ${label} server error`);
    }
  });
  server.listen(port, '0.0.0.0', () => {
    logger.info({ port }, `[dashboard] ${label} listening`);
  });
}

export function startDashboardServer(): void {
  initSse();

  // Primary port: 5000 (Replit preview pane in dev)
  const primary = parseInt(process.env.DASHBOARD_PORT ?? String(DEFAULT_PORT), 10);
  bindServer(primary, 'primary');

  // Secondary port: 3001 → mapped to externalPort 80 in Replit deployment.
  // In DEV_MODE the credential proxy is not started, so port 3001 is free.
  // On a laptop with Docker (DEV_MODE=false) the proxy occupies 3001 — error is silently ignored.
  const DEPLOY_PORT = 3001;
  if (primary !== DEPLOY_PORT) {
    bindServer(DEPLOY_PORT, 'deployment');
  }
}
