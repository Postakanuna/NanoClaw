/**
 * Health Server
 *
 * Minimal HTTP server exposing agent status for orchestrators and monitoring.
 * Runs on HEALTH_PORT (default: 8080), separate from the main application.
 *
 * Endpoints:
 *   GET /         → same as /health
 *   GET /health   → full agent manifest (JSON)
 *   GET /ping     → { ok: true } — lightweight liveness check
 *
 * No authentication — intended for internal/local network only.
 * For external exposure, put behind a reverse proxy with auth.
 */

import http from 'http';
import { getManifest } from './agent-manifest.js';
import { logger } from './logger.js';

const DEFAULT_PORT = 8080;

function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
  const url = req.url ?? '/';

  // Lightweight ping — no manifest computation
  if (url === '/ping') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, ts: Date.now() }));
    return;
  }

  // Full manifest for /health and /
  if (url === '/health' || url === '/') {
    try {
      const manifest = getManifest();
      const body = JSON.stringify(manifest, null, 2);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(body);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'failed to build manifest' }));
      logger.warn({ err }, '[health] manifest error');
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found', paths: ['/health', '/ping'] }));
}

export function startHealthServer(): void {
  const port = parseInt(process.env.HEALTH_PORT ?? String(DEFAULT_PORT), 10);

  const server = http.createServer(handleRequest);

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      logger.warn({ port }, '[health] port in use — health server not started');
    } else {
      logger.warn({ err }, '[health] server error');
    }
  });

  server.listen(port, '0.0.0.0', () => {
    logger.info({ port }, '[health] server listening');
  });
}
