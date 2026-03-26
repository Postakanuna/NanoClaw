import { useEffect, useState } from 'react';
import { fetchTasks, type TaskSummary } from '../api';
import './TaskFeed.css';

function relTime(ts: number | string): string {
  const ms = typeof ts === 'number' ? ts : new Date(ts).getTime();
  const diff = Date.now() - ms;
  if (diff < 60_000) return `${Math.round(diff / 1000)}s ago`;
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)}h ago`;
  return new Date(ms).toLocaleDateString();
}

const OUTCOME_COLOR: Record<string, string> = {
  success: 'var(--green)',
  error:   'var(--red)',
  limit:   'var(--yellow)',
};

export default function TaskFeed({ onSelect }: { onSelect?: (id: string) => void }) {
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');

  const load = (s: string) => {
    fetchTasks({ limit: 50, search: s || undefined }).then(r => {
      setTasks(r.items);
      setTotal(r.total);
    }).catch(() => {});
  };

  useEffect(() => {
    load(search);
    const t = setInterval(() => load(search), 10_000);
    return () => clearInterval(t);
  }, [search]);

  return (
    <div className="task-feed">
      <div className="tf-header">
        <span className="tf-title">Tasks <span className="tf-count">{total}</span></span>
        <input
          className="tf-search"
          type="text"
          placeholder="search…"
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
      </div>

      <div className="tf-body">
        {tasks.length === 0 && (
          <div className="tf-empty">No tasks yet</div>
        )}
        {tasks.map(t => (
          <div
            key={t.task_id}
            className="tf-row"
            onClick={() => onSelect?.(t.task_id)}
            title={t.goal ?? t.task_id}
          >
            <div className="tf-row-top">
              <span
                className="tf-outcome"
                style={{ color: OUTCOME_COLOR[t.outcome ?? ''] ?? 'var(--text-dim)' }}
              >
                {t.outcome ?? 'running'}
              </span>
              <span className="tf-time">{relTime(t.started_at)}</span>
            </div>
            <div className="tf-trigger">{(t.goal ?? t.task_id).slice(0, 80)}</div>
            <div className="tf-meta">
              <span>{t.steps_count} steps</span>
              {t.duration_ms != null && <span>{(t.duration_ms / 1000).toFixed(1)}s</span>}
              {t.parent_task_id && <span className="tf-sub">↳ sub-agent</span>}
              {t.retries > 0 && <span className="tf-retry">↩ {t.retries}x</span>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
