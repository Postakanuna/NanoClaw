import { useEffect, useState } from 'react';
import { fetchStats, type Stats } from '../api';
import { HintIcon } from './Tooltip';
import './StatsBar.css';

function fmt(ms: number | null | undefined): string {
  if (!ms) return '—';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export default function StatsBar() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [days, setDays] = useState(1);

  useEffect(() => {
    let alive = true;
    fetchStats(days).then(d => { if (alive) setStats(d); }).catch(() => {});
    const t = setInterval(() => {
      fetchStats(days).then(d => { if (alive) setStats(d); }).catch(() => {});
    }, 30_000);
    return () => { alive = false; clearInterval(t); };
  }, [days]);

  return (
    <div className="stats-bar">
      <div className="stats-header">
        <span className="stats-title">Stats</span>
        <div className="stats-period">
          {[1, 7, 30].map(d => (
            <button
              key={d}
              className={`period-btn ${days === d ? 'active' : ''}`}
              onClick={() => setDays(d)}
            >{d}d</button>
          ))}
        </div>
      </div>

      {stats ? (
        <div className="stats-grid">
          <Stat label="tasks"
            hint="Total agent tasks started in this period."
            value={String(stats.total_tasks)} />
          <Stat label="success"
            hint="Tasks that produced a final text answer.\nTimeout or API error = not success."
            value={`${stats.success_rate}%`}
            color={stats.success_rate >= 90 ? 'var(--green)' : stats.success_rate >= 70 ? 'var(--yellow)' : 'var(--red)'} />
          <Stat label="errors"
            hint="Tasks that crashed (LLM API failures, unhandled exceptions).\nDoes not include limit_reached timeouts."
            value={String(stats.outcomes.errors)}
            color={stats.outcomes.errors > 0 ? 'var(--red)' : undefined} />
          <Stat label="avg time"
            hint="Average wall-clock time from task start to finish.\nIncludes LLM latency and all tool calls."
            value={fmt(stats.avg_duration_ms)} />
          <Stat label="avg steps"
            hint="Average number of tool calls per task.\nHigher = more complex reasoning; 1 = single-shot answer."
            value={stats.avg_steps.toFixed(1)} />
          <Stat label="fast llm"
            hint="% of LLM calls routed to the fast (cheap) model.\nLow % means many complex tasks used the powerful model."
            value={`${stats.model_routing.fast_pct}%`} />
        </div>
      ) : (
        <div className="stats-loading">Loading…</div>
      )}

      {stats && stats.top_tools.length > 0 && (
        <div className="top-tools">
          <span className="tt-label">top tools</span>
          {stats.top_tools.slice(0, 5).map(t => (
            <span key={t.tool} className="tt-item">
              <span className="tt-name">{t.tool}</span>
              <span className="tt-count">{t.count}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function Stat({ label, value, color, hint }: {
  label: string;
  value: string;
  color?: string;
  hint?: string;
}) {
  return (
    <div className="stat-item">
      <span className="stat-label">
        {label}
        {hint && <HintIcon text={hint} position="bottom" />}
      </span>
      <span className="stat-value" style={color ? { color } : undefined}>{value}</span>
    </div>
  );
}
