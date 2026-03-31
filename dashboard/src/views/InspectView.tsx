import { useEffect, useState, type CSSProperties } from 'react';
import { fetchTasks, type TaskSummary } from '../api';
import TaskCase from '../components/TaskCase';
import { useLang } from '../LangContext';
import './InspectView.css';

const OUTCOME_COLOR: Record<string, string> = {
  success:       'var(--green)',
  error:         'var(--red)',
  limit_reached: 'var(--yellow)',
};

const OUTCOME_ICON: Record<string, string> = {
  success:       '✓',
  error:         '✗',
  limit_reached: '⚠',
  unknown:       '·',
};

function scoreColor(s: number): string {
  if (s >= 8) return 'var(--green)';
  if (s >= 5) return 'var(--yellow)';
  return 'var(--red)';
}

function relTime(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return new Date(ts).toLocaleDateString();
}

export default function InspectView() {
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const { t } = useLang();

  useEffect(() => {
    let alive = true;
    fetchTasks({ limit: 200 })
      .then(d => { if (alive) { setTasks(d.items); setLoading(false); } })
      .catch(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  const filtered = tasks.filter(t => {
    if (outcomeFilter && t.outcome !== outcomeFilter) return false;
    if (search && !(t.goal ?? '').toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  return (
    <div className="inspect-view">
      <aside className="iv-left">
        <div className="iv-search-wrap">
          <input
            type="text"
            className="iv-search"
            placeholder={t('search_tasks')}
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
        </div>

        <div className="iv-filters">
          {(['', 'success', 'error', 'limit_reached'] as const).map(o => (
            <button
              key={o || 'all'}
              className={`iv-filter ${outcomeFilter === o ? 'active' : ''}`}
              style={o ? { '--fc': OUTCOME_COLOR[o] } as CSSProperties : undefined}
              onClick={() => setOutcomeFilter(o)}
            >
              {o ? (OUTCOME_ICON[o] ?? o) : 'all'}
            </button>
          ))}
        </div>

        <div className="iv-list">
          {loading && <div className="iv-empty">{t('loading_tasks')}</div>}
          {!loading && filtered.length === 0 && (
            <div className="iv-empty">{t('no_tasks_match')}</div>
          )}
          {filtered.map(task => (
            <div
              key={task.task_id}
              className={`iv-row ${selectedId === task.task_id ? 'selected' : ''}`}
              onClick={() => setSelectedId(task.task_id)}
            >
              <div className="iv-row-top">
                <span
                  className="iv-oc"
                  style={{ color: OUTCOME_COLOR[task.outcome ?? ''] ?? 'var(--text-dim)' }}
                >
                  {OUTCOME_ICON[task.outcome ?? ''] ?? '?'}
                </span>
                <span className="iv-goal">
                  {(task.goal ?? task.task_id).slice(0, 55)}
                </span>
                {task.analysis_score !== null && (
                  <span
                    className="iv-score"
                    style={{ color: scoreColor(task.analysis_score) }}
                  >
                    {task.analysis_score}
                  </span>
                )}
              </div>
              <div className="iv-row-meta">
                <span>{relTime(task.started_at)}</span>
                <span>{task.steps_count} {t('steps')}</span>
                {task.duration_ms != null && (
                  <span>{(task.duration_ms / 1000).toFixed(1)}s</span>
                )}
              </div>
            </div>
          ))}
        </div>
      </aside>

      <div className="iv-right">
        {selectedId
          ? <TaskCase key={selectedId} taskId={selectedId} onNavigate={id => setSelectedId(id)} />
          : (
            <div className="iv-placeholder">
              <div className="iv-ph-icon">↖</div>
              <div className="iv-ph-text">{t('select_task')}</div>
              <div className="iv-ph-sub">
                {tasks.length > 0
                  ? `${tasks.length} ${t('tasks_available')}`
                  : loading ? t('loading_tasks') : t('no_tasks_yet')}
              </div>
            </div>
          )
        }
      </div>
    </div>
  );
}
