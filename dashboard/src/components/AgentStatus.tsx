import { useEffect, useState } from 'react';
import { fetchAgent, type AgentInfo } from '../api';
import { HintIcon } from './Tooltip';
import { useLang } from '../LangContext';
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
  const { t } = useLang();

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
    const timer = setInterval(poll, 5000);
    return () => { alive = false; clearInterval(timer); };
  }, []);

  if (err) return <div className="agent-status error">⚠ {err}</div>;
  if (!info) return <div className="agent-status loading">{t('connecting')}</div>;

  const statusColor = info.busy ? 'var(--yellow)' : 'var(--green)';

  return (
    <div className="agent-status">
      <div className="as-header">
        <span className="as-dot" style={{ background: statusColor }} />
        <span className="as-id">{info.agent_id}</span>
        <span className="as-badge">{info.busy ? t('busy') : t('idle')}</span>
      </div>

      <div className="as-grid">
        <Row k={t('row_role')}         v={info.role} />
        <Row k={t('row_model')}        v={info.model.split('/').pop() ?? info.model} title={info.model}
          hint={t('hint_model')} />
        <Row k={t('row_deployment')}   v={info.deployment_type}
          hint={t('hint_deployment')} />
        <Row k={t('row_hardware')}     v={info.hardware_access}
          hint={t('hint_hardware')} />
        <Row k={t('row_uptime')}       v={uptime(info.uptime_seconds)}
          hint={t('hint_uptime')} />
        <Row k={t('row_active_tasks')} v={String(info.active_tasks)} color={info.active_tasks > 0 ? 'var(--yellow)' : undefined}
          hint={t('hint_active_tasks')} />
        <Row k={t('row_sse_clients')}  v={String(info.sse_clients)}
          hint={t('hint_sse_clients')} />
        <Row k={t('row_version')}      v={info.version} />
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
