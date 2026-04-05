import { useEffect, useState } from 'react';
import { fetchStats, type Stats } from '../api';
import { HintIcon } from './Tooltip';
import { useLang } from '../LangContext';
import './StatsBar.css';

function fmt(ms: number | null | undefined): string {
  if (!ms) return '—';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export default function StatsBar() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [days, setDays] = useState(1);
  const { t } = useLang();

  useEffect(() => {
    let alive = true;
    fetchStats(days).then(d => { if (alive) setStats(d); }).catch(() => {});
    const timer = setInterval(() => {
      fetchStats(days).then(d => { if (alive) setStats(d); }).catch(() => {});
    }, 30_000);
    return () => { alive = false; clearInterval(timer); };
  }, [days]);

  return (
    <div className="stats-bar">
      <div className="stats-header">
        <span className="stats-title">{t('stats')}</span>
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
          <Stat label={t('stat_tasks')}      hint={t('hint_stat_tasks')}      value={String(stats.total_tasks)} />
          <Stat label={t('stat_success')}    hint={t('hint_stat_success')}    value={`${stats.success_rate}%`}
            color={stats.success_rate >= 90 ? 'var(--green)' : stats.success_rate >= 70 ? 'var(--yellow)' : 'var(--red)'} />
          <Stat label={t('stat_errors')}     hint={t('hint_stat_errors')}     value={String(stats.outcomes.errors)}
            color={stats.outcomes.errors > 0 ? 'var(--red)' : undefined} />
          <Stat label={t('stat_avg_time')}   hint={t('hint_stat_avg_time')}   value={fmt(stats.avg_duration_ms)} />
          <Stat label={t('stat_avg_steps')}  hint={t('hint_stat_avg_steps')}  value={stats.avg_steps.toFixed(1)} />
          <Stat label={t('stat_fast_llm')}   hint={t('hint_stat_fast_llm')}   value={`${stats.model_routing.fast_pct}%`} />
        </div>
      ) : (
        <div className="stats-loading">{t('loading')}</div>
      )}

      {stats && stats.top_tools.length > 0 && (
        <div className="top-tools">
          <span className="tt-label">{t('top_tools')}</span>
          {stats.top_tools.slice(0, 5).map(tool => (
            <span key={tool.tool} className="tt-item">
              <span className="tt-name">{tool.tool}</span>
              <span className="tt-count">{tool.count}</span>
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
