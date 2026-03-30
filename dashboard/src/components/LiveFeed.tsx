import { useEffect, useRef, useState } from 'react';
import { Tooltip } from './Tooltip';
import './LiveFeed.css';

interface FeedEvent {
  id: number;
  ts: number;
  type: string;
  task_id?: string;
  group_id?: string;
  payload: Record<string, unknown>;
  raw: string;
}

const EVENT_COLORS: Record<string, string> = {
  'task:start':   'var(--accent)',
  'task:finish':  'var(--green)',
  'llm:call':     'var(--purple)',
  'tool:call':    'var(--yellow)',
  'tool:result':  'var(--orange)',
  'memory:recall':'var(--accent)',
  'decision':     'var(--purple)',
  'error':        'var(--red)',
  'agent:spawn':  'var(--orange)',
  'agent:result': 'var(--green)',
  'skill:inject': 'var(--text-muted)',
};

const EVENT_HINTS: Record<string, string> = {
  'task:start':    'Agent loop has started for an incoming message.',
  'task:finish':   'Agent loop ended. outcome: success | limit_reached | error.',
  'llm:call':      'Request sent to the language model (LLM). Includes token count and chosen model.',
  'tool:call':     'Agent is executing a tool: web_search, fetch_url, memory, spawn_agent, etc.',
  'tool:result':   'Tool returned a result. ok=false means the tool failed.',
  'memory:recall': 'Long-term facts retrieved from agent_memories and injected into the prompt.',
  'decision':      'Router decided which LLM to use: fast (llama) or powerful (GLM-5).',
  'error':         'An error occurred. May be retried automatically (llm_error) or fatal (timeout).',
  'agent:spawn':   'Coordinator spawned a specialist sub-agent to handle a sub-task.',
  'agent:result':  'Sub-agent finished and returned its result to the coordinator.',
  'skill:inject':  'A relevant skill file was found and injected into the system prompt.',
};

function shortPayload(type: string, payload: Record<string, unknown>): string {
  // OTA fields take priority for richer display
  const thought = payload.thought ? `💭 ${String(payload.thought).slice(0, 80)}` : null;
  const action  = payload.action  ? `⚡ ${String(payload.action).slice(0, 80)}`  : null;
  const obs     = payload.observation ? `👁 ${String(payload.observation).slice(0, 80)}` : null;

  switch (type) {
    case 'task:start':
      return obs ?? `query: ${String(payload.query_preview ?? '').slice(0, 60)}`;
    case 'task:finish':
      return action ?? `outcome: ${payload.status} | ${payload.duration_ms}ms`;
    case 'llm:call':
      return action ?? `model: ${String(payload.model ?? '').split('/').pop()} | tokens: ${payload.prompt_tokens}`;
    case 'tool:call':
      return action ?? `${payload.tool}(${String(payload.args_preview ?? '').slice(0, 60)})`;
    case 'tool:result':
      return obs ?? `${payload.tool} → ${String(payload.result_preview ?? '').slice(0, 60)}`;
    case 'memory:recall':
      return obs ?? `${payload.injected_count} memories injected`;
    case 'decision':
      return (thought && action) ? `${thought} → ${action}` : (action ?? String(payload.reason ?? '').slice(0, 60));
    case 'error':
      return obs ?? String(payload.message ?? '').slice(0, 60);
    case 'agent:spawn':
      return `spawning sub-agent for ${payload.task_id}`;
    case 'agent:result':
      return `sub-agent done: ${payload.outcome}`;
    case 'skill:inject':
      return obs ?? `injected skill`;
    default:
      return JSON.stringify(payload).slice(0, 60);
  }
}

function timeFmt(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString('en-GB', { hour12: false });
  } catch {
    return String(ts);
  }
}

export default function LiveFeed() {
  const [events, setEvents] = useState<FeedEvent[]>([]);
  const [connected, setConnected] = useState(false);
  const [paused, setPaused] = useState(false);
  const counter = useRef(0);
  const pausedRef = useRef(false);
  const bufferRef = useRef<FeedEvent[]>([]);

  pausedRef.current = paused;

  useEffect(() => {
    let es: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout>;

    function connect() {
      es = new EventSource('/api/events');

      es.onopen = () => setConnected(true);

      es.onmessage = (e: MessageEvent) => {
        try {
          const data = JSON.parse(e.data as string) as { type: string; task_id?: string; group_id?: string; ts?: number; payload?: Record<string, unknown> };
          const evt: FeedEvent = {
            id: ++counter.current,
            ts: data.ts ?? Date.now(),
            type: data.type,
            task_id: data.task_id,
            group_id: data.group_id,
            payload: data.payload ?? {},
            raw: e.data as string,
          };
          if (pausedRef.current) {
            bufferRef.current.push(evt);
          } else {
            setEvents(prev => [evt, ...prev].slice(0, 200));
          }
        } catch {
          /* ignore malformed */
        }
      };

      es.onerror = () => {
        setConnected(false);
        es?.close();
        retryTimer = setTimeout(connect, 3000);
      };
    }

    connect();
    return () => {
      es?.close();
      clearTimeout(retryTimer);
    };
  }, []);

  const resume = () => {
    setPaused(false);
    if (bufferRef.current.length > 0) {
      setEvents(prev => [...bufferRef.current.reverse(), ...prev].slice(0, 200));
      bufferRef.current = [];
    }
  };

  return (
    <div className="live-feed">
      <div className="lf-header">
        <span className="lf-title">
          Live Events
          <Tooltip text="Real-time event stream from the agent loop via Server-Sent Events (SSE). Shows every step: LLM calls, tool use, memory recall, errors." position="bottom">
            <span className="lf-hint">?</span>
          </Tooltip>
        </span>
        <div className="lf-header-right">
          <span className={`lf-status ${connected ? 'ok' : 'err'}`}>
            {connected ? '● SSE' : '○ reconnecting'}
          </span>
          <button
            className={`lf-pause-btn ${paused ? 'paused' : ''}`}
            onClick={() => paused ? resume() : setPaused(true)}
          >
            {paused ? `▶ resume (${bufferRef.current.length})` : '⏸ pause'}
          </button>
          <button className="lf-clear-btn" onClick={() => setEvents([])}>✕ clear</button>
        </div>
      </div>

      <div className="lf-body">
        {events.length === 0 && (
          <div className="lf-empty">
            {connected ? 'Waiting for events…' : 'Connecting to event stream…'}
          </div>
        )}
        {events.map(ev => (
          <div key={ev.id} className="lf-row">
            <span className="lf-time">{timeFmt(ev.ts)}</span>
            <Tooltip
              text={EVENT_HINTS[ev.type] ?? ev.type}
              position="right"
            >
              <span className="lf-type" style={{ color: EVENT_COLORS[ev.type] ?? 'var(--text-muted)' }}>
                {ev.type}
              </span>
            </Tooltip>
            {ev.task_id && (
              <span className="lf-task">{ev.task_id.slice(0, 16)}</span>
            )}
            <span className="lf-desc">{shortPayload(ev.type, ev.payload)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
