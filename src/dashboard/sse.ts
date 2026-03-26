/**
 * SSE (Server-Sent Events) — Этап 8
 *
 * Streams live agent events to browser clients.
 * GET /api/events → text/event-stream
 *
 * Each event:  data: {"type":"tool:call","task_id":"...","payload":{}}\n\n
 * Ping:        : ping\n\n  (every 15s to keep connection alive)
 */

import http from 'http';
import { AgentEvent, agentBus } from '../agent/events.js';
import { logger } from '../logger.js';

interface SseClient {
  id: number;
  res: http.ServerResponse;
  groupId?: string; // optional filter — send only events for this group
}

let nextId = 1;
const clients = new Map<number, SseClient>();

// ============================================================================
// Public: register a new SSE connection
// ============================================================================

export function handleSseRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): void {
  const url = new URL(req.url ?? '/', `http://localhost`);
  const groupId = url.searchParams.get('group') ?? undefined;

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'Access-Control-Allow-Origin': '*',
    'X-Accel-Buffering': 'no', // disable nginx buffering
  });

  // Initial connection confirmation
  res.write('retry: 3000\n');
  res.write(': connected\n\n');

  const id = nextId++;
  const client: SseClient = { id, res, groupId };
  clients.set(id, client);

  logger.debug({ id, groupId }, '[sse] client connected');

  // Cleanup on disconnect
  req.on('close', () => {
    clients.delete(id);
    logger.debug({ id }, '[sse] client disconnected');
  });
}

// ============================================================================
// Internal: broadcast event to all matching clients
// ============================================================================

function broadcast(event: AgentEvent): void {
  if (clients.size === 0) return;

  const data = `data: ${JSON.stringify({
    type: event.type,
    task_id: event.task_id,
    group_id: event.group_id,
    seq: event.seq,
    ts: event.ts,
    importance: event.importance,
    payload: event.payload,
  })}\n\n`;

  for (const client of clients.values()) {
    // If client has a group filter, only send matching events
    if (client.groupId && client.groupId !== event.group_id) continue;

    try {
      client.res.write(data);
    } catch {
      clients.delete(client.id);
    }
  }
}

// ============================================================================
// Keepalive ping every 15s
// ============================================================================

let pingInterval: ReturnType<typeof setInterval> | null = null;

// ============================================================================
// Init: subscribe to agentBus
// ============================================================================

export function initSse(): void {
  agentBus.on('event', broadcast);

  pingInterval = setInterval(() => {
    if (clients.size === 0) return;
    const ping = ': ping\n\n';
    for (const client of clients.values()) {
      try {
        client.res.write(ping);
      } catch {
        clients.delete(client.id);
      }
    }
  }, 15_000);

  logger.info('[sse] SSE handler initialized');
}

export function getSseClientCount(): number {
  return clients.size;
}
