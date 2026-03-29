import { useEffect, useState } from 'react';
import { fetchTasks, fetchAnalysis, type TaskSummary, type TaskAnalysis } from '../api';
import { Tooltip, HintIcon } from './Tooltip';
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
  success:       'var(--green)',
  error:         'var(--red)',
  limit_reached: 'var(--yellow)',
  limit:         'var(--yellow)',
};

const OUTCOME_HINT: Record<string, string> = {
  success:       'Agent finished and sent a reply.',
  error:         'Fatal error — LLM API failed after all retries.',
  limit_reached: 'Hit max steps or time limit before finishing.\nPartial work was done but no final answer was sent.',
  running:       'Task is currently executing.',
  unknown:       'Demo or test task (no live execution).',
};

function scoreColor(score: number): string {
  if (score >= 8) return 'var(--green)';
  if (score >= 5) return 'var(--yellow)';
  return 'var(--red)';
}

function ScoreBadge({ score }: { score: number | null }) {
  if (score === null) return <span className="tf-score tf-score-pending">–</span>;
  return (
    <span className="tf-score" style={{ color: scoreColor(score), borderColor: scoreColor(score) }}>
      {score}
    </span>
  );
}

function AnalysisPanel({ taskId }: { taskId: string }) {
  const [data, setData] = useState<TaskAnalysis | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setError(null);
    fetchAnalysis(taskId)
      .then(setData)
      .catch(e => setError(String(e)))
      .finally(() => setLoading(false));
  }, [taskId]);

  if (loading) return <div className="tf-analysis tf-analysis-loading">Analysing…</div>;
  if (error)   return <div className="tf-analysis tf-analysis-error">Error: {error}</div>;
  if (!data)   return null;

  if (data.pending) {
    return <div className="tf-analysis tf-analysis-loading">Analysis pending…</div>;
  }

  const RULE_ICON: Record<string, string> = {
    llm_instability:  '⚡',
    tool_loop:        '🔁',
    web_blocked:      '🌐',
    memory_cold:      '🧊',
    spawn_timeout:    '⏱',
    model_mismatch:   '⚙',
    high_token_waste: '💸',
    no_output:        '💀',
  };

  return (
    <div className="tf-analysis">
      <div className="tf-analysis-header">
        <span className="tf-analysis-score" style={{ color: data.score !== null ? scoreColor(data.score) : 'var(--text-dim)' }}>
          Score {data.score ?? '?'}/10
        </span>
        {data.flagged && <span className="tf-analysis-flag">⚑ flagged</span>}
      </div>

      {data.rules_fired.length > 0 && (
        <div className="tf-analysis-rules">
          {data.rules_fired.map((f, i) => (
            <div
              key={i}
              className={`tf-rule tf-rule-${f.severity}`}
              title={f.detail}
            >
              {RULE_ICON[f.rule] ?? '•'} <strong>{f.rule.replace(/_/g, ' ')}</strong>
              <span className="tf-rule-detail"> — {f.detail}</span>
            </div>
          ))}
        </div>
      )}

      {data.report && (
        <div className="tf-analysis-report">{data.report}</div>
      )}

      {data.recommendations.length > 0 && (
        <div className="tf-analysis-recos">
          <span className="tf-recos-label">Recommendations:</span>
          <ul>
            {data.recommendations.map((r, i) => <li key={i}>{r}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}

export default function TaskFeed({ onSelect }: { onSelect?: (id: string) => void }) {
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [expandedAnalysis, setExpandedAnalysis] = useState<string | null>(null);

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

  const toggleAnalysis = (taskId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setExpandedAnalysis(prev => prev === taskId ? null : taskId);
  };

  return (
    <div className="task-feed">
      <div className="tf-header">
        <span className="tf-title">
          Tasks <span className="tf-count">{total}</span>
          <HintIcon
            text={"Each row is one agent task (one message → full loop).\nClick any row to inspect.\nClick the score badge to see analysis."}
            position="bottom"
          />
        </span>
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
          <div key={t.task_id} className="tf-item">
            <div
              className="tf-row"
              onClick={() => onSelect?.(t.task_id)}
              title={t.goal ?? t.task_id}
            >
              <div className="tf-row-top">
                <Tooltip
                  text={OUTCOME_HINT[t.outcome ?? 'running'] ?? (t.outcome ?? 'running')}
                  position="right"
                >
                  <span
                    className="tf-outcome"
                    style={{ color: OUTCOME_COLOR[t.outcome ?? ''] ?? 'var(--text-dim)' }}
                  >
                    {t.outcome ?? 'running'}
                  </span>
                </Tooltip>
                <button
                  className="tf-score-btn"
                  onClick={e => toggleAnalysis(t.task_id, e)}
                  title={t.analysis_score !== null ? `Score ${t.analysis_score}/10 — click to ${expandedAnalysis === t.task_id ? 'hide' : 'show'} analysis` : 'Analysis pending'}
                >
                  <ScoreBadge score={t.analysis_score} />
                </button>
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
            {expandedAnalysis === t.task_id && (
              <AnalysisPanel taskId={t.task_id} />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
