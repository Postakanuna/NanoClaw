import { useEffect, useState } from 'react';
import { fetchAgent, type AgentInfo } from '../api';
import { HintIcon } from './Tooltip';
import './AgentStatus.css';

function uptime(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return `${h}h ${m}m`;
}

export default function AgentStatus() {
  const [info, setInfo] = useState<AgentInfo | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const d = await fetchAgent();
        if (alive) { setInfo(d); setErr(null); }
      } catch (e) {
        if (alive) setErr(String(e));
      }
    };
    poll();
    const t = setInterval(poll, 5000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  if (err) return <div className="agent-status error">⚠ {err}</div>;
  if (!info) return <div className="agent-status loading">Connecting…</div>;

  const statusColor = info.busy ? 'var(--yellow)' : 'var(--green)';

  return (
    <div className="agent-status">
      <div className="as-header">
        <span className="as-dot" style={{ background: statusColor }} />
        <span className="as-id">{info.agent_id}</span>
        <span className="as-badge">{info.busy ? 'BUSY' : 'IDLE'}</span>
      </div>

      <div className="as-grid">
        <Row k="role"       v={info.role} />
        <Row k="model"      v={info.model.split('/').pop() ?? info.model} title={info.model}
          hint="LLM used for responses. Router selects fast (cheap) or powerful (slow) based on task complexity." />
        <Row k="deployment" v={info.deployment_type}
          hint="docker = isolated containers per group; dev_mode = direct process, no isolation." />
        <Row k="hardware"   v={info.hardware_access}
          hint="limited = no GPU, relies on external APIs. full = local model inference available." />
        <Row k="uptime"     v={uptime(info.uptime_seconds)}
          hint="Time since the agent process last started." />
        <Row k="active tasks" v={String(info.active_tasks)} color={info.active_tasks > 0 ? 'var(--yellow)' : undefined}
          hint="Agent loops currently executing. 0 = idle. Multiple = parallel sub-agents running." />
        <Row k="sse clients"  v={String(info.sse_clients)}
          hint="Browsers connected to the live event stream right now. Disconnect = stop receiving real-time updates." />
        <Row k="version"    v={info.version} />
      </div>

      <div className="as-caps">
        {(info.capabilities ?? []).map(c => (
          <span key={c} className="cap-tag">{c}</span>
        ))}
      </div>
    </div>
  );
}

function Row({ k, v, title, color, hint }: {
  k: string;
  v: string;
  title?: string;
  color?: string;
  hint?: string;
}) {
  return (
    <div className="as-row">
      <span className="as-key">
        {k}
        {hint && <HintIcon text={hint} position="right" />}
      </span>
      <span className="as-val" title={title} style={color ? { color } : undefined}>{v}</span>
    </div>
  );
}
