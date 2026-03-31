import { useEffect, useRef, useState } from 'react';
import {
  fetchAnalysis,
  fetchMemories,
  fetchTaskDetail,
  postAnnotation,
  type BranchResult,
  type MemoryItem,
  type TaskAnalysis,
  type TaskAnnotation,
  type TaskDetail,
  type TaskEvent,
  type TaskSummary,
} from '../api';
import { Tooltip } from './Tooltip';
import { useLang } from '../LangContext';
import './TaskCase.css';

// ── Helpers ──────────────────────────────────────────────────────────────────

function fmtMs(ms: number | null | undefined): string {
  if (!ms) return '—';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function fmtTime(ts: number, startTs: number): string {
  const diff = ts - startTs;
  const s = (diff / 1000).toFixed(1);
  return `+${s}s`;
}

function absTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('en-GB', { hour12: false });
}

function scoreColor(s: number): string {
  if (s >= 8) return 'var(--green)';
  if (s >= 5) return 'var(--yellow)';
  return 'var(--red)';
}

function tierColor(tier: string): string {
  switch (tier) {
    case 'working':    return 'var(--green)';
    case 'reference':  return 'var(--accent)';
    case 'peripheral': return 'var(--text-dim)';
    default:           return 'var(--text-dim)';
  }
}

const EVENT_COLOR: Record<string, string> = {
  'task:start':    'var(--accent)',
  'task:finish':   'var(--green)',
  'llm:call':      'var(--purple)',
  'tool:call':     'var(--yellow)',
  'tool:result':   'var(--orange)',
  'memory:recall': 'var(--accent)',
  'decision':      'var(--purple)',
  'error':         'var(--red)',
  'agent:spawn':   'var(--orange)',
  'agent:result':  'var(--green)',
  'skill:inject':  'var(--text-dim)',
};

// ── Main component ────────────────────────────────────────────────────────────

export default function TaskCase({ taskId, onNavigate }: { taskId: string; onNavigate?: (id: string) => void }) {
  const [detail, setDetail]     = useState<TaskDetail | null>(null);
  const [analysis, setAnalysis] = useState<TaskAnalysis | null>(null);
  const [captured, setCaptured] = useState<MemoryItem[]>([]);
  const [loading, setLoading]   = useState(true);
  const [error, setError]       = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);

    Promise.all([
      fetchTaskDetail(taskId),
      fetchAnalysis(taskId).catch(() => null),
      fetchMemories({ source_task: taskId }).catch(() => ({ total: 0, items: [] })),
    ]).then(([d, a, m]) => {
      if (!alive) return;
      setDetail(d);
      setAnalysis(a);
      setCaptured(m.items);
      setLoading(false);
    }).catch(err => {
      if (alive) { setError(String(err)); setLoading(false); }
    });

    return () => { alive = false; };
  }, [taskId]);

  const { t } = useLang();
  if (loading) return <div className="tc-state">{t('loading_task')}</div>;
  if (error)   return <div className="tc-state tc-error">⚠ {error}</div>;
  if (!detail) return <div className="tc-state">{t('task_not_found')}</div>;

  const { summary, events, annotations, children } = detail;
  const recallEvent = events.find(e => e.type === 'memory:recall');
  const branches = summary.branches ?? [];
  const hasBranches = branches.length > 0 || children.length > 0;

  return (
    <div className="task-case">
      <SummaryHeader summary={summary} analysis={analysis} />

      <div className="tc-body">
        <MemoryChain
          recallEvent={recallEvent ?? null}
          captured={captured}
          taskId={taskId}
        />
        <ReplayPlayer events={events} startedAt={summary.started_at} />
        {hasBranches && (
          <BranchesPanel
            branches={branches}
            children={children}
            onNavigate={onNavigate}
          />
        )}
        {analysis && !analysis.pending && (
          <AnalysisPanel analysis={analysis} />
        )}
        <AnnotationsPanel
          taskId={taskId}
          annotations={annotations}
          onAdd={() => {
            fetchTaskDetail(taskId).then(d => setDetail(d)).catch(() => {});
          }}
        />
      </div>
    </div>
  );
}

// ── Summary Header ────────────────────────────────────────────────────────────

function SummaryHeader({ summary, analysis }: {
  summary: TaskSummary;
  analysis: TaskAnalysis | null;
}) {
  const outcomeColor: Record<string, string> = {
    success:       'var(--green)',
    error:         'var(--red)',
    limit_reached: 'var(--yellow)',
  };

  const model = (summary.config_snapshot?.model as string | undefined)
    ?? '—';
  const modelShort = model.split('/').pop() ?? model;

  const { t } = useLang();
  return (
    <div className="tc-header">
      <div className="tc-goal" title={summary.goal ?? summary.task_id}>
        {summary.goal || summary.task_id}
      </div>
      <div className="tc-meta-row">
        <span
          className="tc-outcome-badge"
          style={{ color: outcomeColor[summary.outcome ?? ''] ?? 'var(--text-dim)' }}
        >
          {summary.outcome ?? 'running'}
        </span>
        <span className="tc-meta-sep">·</span>
        <span className="tc-meta">{fmtMs(summary.duration_ms)}</span>
        <span className="tc-meta-sep">·</span>
        <span className="tc-meta">{summary.steps_count} {t('steps')}</span>
        <span className="tc-meta-sep">·</span>
        <span className="tc-meta" title={model}>{modelShort}</span>
        {summary.tokens_est > 0 && (
          <>
            <span className="tc-meta-sep">·</span>
            <span className="tc-meta">~{summary.tokens_est.toLocaleString()} tok</span>
          </>
        )}
        {analysis && !analysis.pending && analysis.score !== null && (
          <>
            <span className="tc-meta-sep">·</span>
            <span className="tc-score" style={{ color: scoreColor(analysis.score) }}>
              score {analysis.score}/10
            </span>
          </>
        )}
        <div className="tc-header-id">{summary.task_id.slice(0, 8)}</div>
      </div>
    </div>
  );
}

// ── Memory Chain ──────────────────────────────────────────────────────────────

function MemoryChain({ recallEvent, captured, taskId }: {
  recallEvent: TaskEvent | null;
  captured: MemoryItem[];
  taskId: string;
}) {
  const injectedCount = (recallEvent?.payload.injected_count as number) ?? 0;
  const recallPreview = (recallEvent?.payload.preview as string | null) ?? null;

  const { t } = useLang();
  return (
    <div className="tc-section">
      <div className="tc-section-title">
        {t('memory_chain')}
        <Tooltip text={t('hint_memory_chain')} position="right">
          <span className="tc-hint">?</span>
        </Tooltip>
      </div>
      <div className="tc-memory-chain">
        <div className="tc-mem-box tc-mem-recalled">
          <div className="tc-mem-label">{t('recalled')}</div>
          <div className="tc-mem-count" style={{ color: injectedCount > 0 ? 'var(--accent)' : 'var(--text-dim)' }}>
            {injectedCount} {injectedCount === 1 ? t('fact') : t('facts')}
          </div>
          {recallPreview && (
            <div className="tc-mem-preview">{recallPreview.slice(0, 200)}</div>
          )}
          {!recallPreview && injectedCount === 0 && (
            <div className="tc-mem-preview tc-mem-empty">{t('no_memories_recalled')}</div>
          )}
        </div>

        <div className="tc-mem-arrow">→</div>

        <div className="tc-mem-box tc-mem-captured">
          <div className="tc-mem-label">{t('captured')}</div>
          <div className="tc-mem-count" style={{ color: captured.length > 0 ? 'var(--green)' : 'var(--text-dim)' }}>
            {captured.length} {captured.length === 1 ? t('fact') : t('facts')}
          </div>
          {captured.length > 0 ? (
            <div className="tc-mem-items">
              {captured.slice(0, 4).map(m => (
                <div key={m.id} className="tc-mem-item">
                  <span className="tc-mem-tier" style={{ color: tierColor(m.tier) }}>
                    {m.tier.slice(0, 3)}
                  </span>
                  <span className="tc-mem-content">{m.content.slice(0, 80)}</span>
                </div>
              ))}
              {captured.length > 4 && (
                <div className="tc-mem-more">+{captured.length - 4} more</div>
              )}
            </div>
          ) : (
            <div className="tc-mem-preview tc-mem-empty">{t('no_facts_captured')}</div>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Replay Player ─────────────────────────────────────────────────────────────

function ReplayPlayer({ events, startedAt }: {
  events: TaskEvent[];
  startedAt: number;
}) {
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [playhead, setPlayhead] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const toggle = (id: number) =>
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });

  // Animate replay: advance playhead to each event in sequence
  useEffect(() => {
    if (!playing) return;
    if (playhead === null || playhead >= events.length - 1) {
      setPlaying(false);
      setPlayhead(events.length - 1);
      return;
    }
    const next = playhead + 1;
    const delay = Math.min(
      Math.max((events[next].ts - events[playhead].ts) * 0.2, 80),
      600,
    );
    timerRef.current = setTimeout(() => setPlayhead(next), delay);
    return () => { if (timerRef.current) clearTimeout(timerRef.current); };
  }, [playing, playhead, events]);

  const startReplay = () => {
    setPlayhead(0);
    setPlaying(true);
  };

  const stopReplay = () => {
    setPlaying(false);
    setPlayhead(null);
    if (timerRef.current) clearTimeout(timerRef.current);
  };

  const visibleEvents = playhead !== null ? events.slice(0, playhead + 1) : events;

  const { t } = useLang();
  return (
    <div className="tc-section">
      <div className="tc-section-title">
        {t('replay')}
        <Tooltip text={t('hint_replay')} position="right">
          <span className="tc-hint">?</span>
        </Tooltip>
        <div className="tc-replay-controls">
          {!playing && playhead === null && (
            <button className="tc-replay-btn" onClick={startReplay}>▶ {t('animate')}</button>
          )}
          {(playing || playhead !== null) && (
            <button className="tc-replay-btn" onClick={stopReplay}>✕ {t('reset')}</button>
          )}
          {playing && (
            <button className="tc-replay-btn" onClick={() => setPlaying(false)}>⏸</button>
          )}
          <span className="tc-replay-count">{events.length} {t('events')}</span>
        </div>
      </div>

      <div className="tc-replay">
        {visibleEvents.map((ev, i) => {
          const isNew = playhead !== null && i === playhead;
          const obs     = ev.payload.observation as string | undefined;
          const thought = ev.payload.thought     as string | undefined;
          const action  = ev.payload.action      as string | undefined;
          const hasOTA  = obs || thought || action;

          return (
            <div key={ev.id} className={`tc-event ${isNew ? 'tc-event-new' : ''}`}>
              <div className="tc-event-header" onClick={() => toggle(ev.id)}>
                <span className="tc-event-time">
                  <span className="tc-event-abs">{absTime(ev.ts)}</span>
                  <span className="tc-event-rel">{fmtTime(ev.ts, startedAt)}</span>
                </span>
                <span
                  className="tc-event-type"
                  style={{ color: EVENT_COLOR[ev.type] ?? 'var(--text-muted)' }}
                >
                  {ev.type}
                </span>
                {ev.importance === 'error' && <span className="tc-imp-badge err">err</span>}
                {ev.importance === 'critical' && <span className="tc-imp-badge crit">crit</span>}
                <span className="tc-event-expand">{expanded.has(ev.id) ? '▴' : '▾'}</span>
              </div>

              {hasOTA && (
                <div className="tc-ota">
                  {obs && (
                    <div className="tc-ota-row tc-obs">
                      <span className="tc-ota-icon">👁</span>
                      <span className="tc-ota-text">{obs}</span>
                    </div>
                  )}
                  {thought && (
                    <div className="tc-ota-row tc-thought">
                      <span className="tc-ota-icon">💭</span>
                      <span className="tc-ota-text">{thought}</span>
                    </div>
                  )}
                  {action && (
                    <div className="tc-ota-row tc-action">
                      <span className="tc-ota-icon">⚡</span>
                      <span className="tc-ota-text">{action}</span>
                    </div>
                  )}
                </div>
              )}

              {expanded.has(ev.id) && (
                <pre className="tc-event-raw">
                  {JSON.stringify(ev.payload, null, 2)}
                </pre>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Analysis Panel ────────────────────────────────────────────────────────────

function AnalysisPanel({ analysis }: { analysis: TaskAnalysis }) {
  const [open, setOpen] = useState(false);
  const { t } = useLang();

  return (
    <div className="tc-section">
      <div className="tc-section-title tc-clickable" onClick={() => setOpen(o => !o)}>
        {t('analysis')}
        {analysis.score !== null && (
          <span className="tc-score-chip" style={{ color: scoreColor(analysis.score) }}>
            {analysis.score}/10
          </span>
        )}
        {analysis.flagged && <span className="tc-flag">⚑ {t('flagged')}</span>}
        <span className="tc-chevron">{open ? '▴' : '▾'}</span>
      </div>

      {open && (
        <div className="tc-analysis-body">
          {analysis.rules_fired.length > 0 ? (
            <div className="tc-rules">
              {analysis.rules_fired.map((r, i) => (
                <div key={i} className={`tc-rule tc-rule-${r.severity}`}>
                  <span className="tc-rule-name">{r.rule}</span>
                  <span className="tc-rule-detail">{r.detail}</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="tc-no-rules">{t('no_rules_fired')}</div>
          )}

          {analysis.report && (
            <div className="tc-report">{analysis.report}</div>
          )}

          {analysis.recommendations.length > 0 && (
            <div className="tc-recs">
              <div className="tc-recs-label">{t('recommendations')}</div>
              {analysis.recommendations.map((r, i) => (
                <div key={i} className="tc-rec">→ {r}</div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Branches Panel ────────────────────────────────────────────────────────────

const ROLE_ICON: Record<string, string> = {
  researcher: '🔍',
  coder:      '💻',
  analyst:    '📊',
  writer:     '✍️',
  shell:      '⚙️',
};

const BRANCH_STATUS_COLOR: Record<string, string> = {
  success: 'var(--green)',
  error:   'var(--red)',
  timeout: 'var(--yellow)',
};

function BranchesPanel({ branches, children, onNavigate }: {
  branches: BranchResult[];
  children: TaskSummary[];
  onNavigate?: (id: string) => void;
}) {
  const previewMap = new Map(branches.map(b => [b.child_task_id, b.result_preview]));
  const childIds = new Set(children.map(c => c.task_id));
  const branchesOnly = branches.filter(b => !childIds.has(b.child_task_id));
  const { t } = useLang();

  return (
    <div className="tc-section tc-branches">
      <div className="tc-section-title">
        {t('branches')}
        <span className="tc-branch-count">{children.length + branchesOnly.length}</span>
        <span className="tc-hint"> {t('sub_agents_spawned')}</span>
      </div>

      <div className="tc-branch-list">
        {children.map(child => {
          const preview = previewMap.get(child.task_id);
          const statusColor = BRANCH_STATUS_COLOR[child.outcome ?? ''] ?? 'var(--text-dim)';
          const role = (child.config_snapshot?.role as string) ?? 'sub-agent';
          const roleIcon = ROLE_ICON[role] ?? '🤖';
          const canNav = !!onNavigate;
          return (
            <div
              key={child.task_id}
              className={`tc-branch-item ${canNav ? 'tc-branch-nav' : ''}`}
              onClick={() => onNavigate?.(child.task_id)}
              title={canNav ? `${t('open_task')} ${child.task_id.slice(0, 8)}` : undefined}
            >
              <div className="tc-branch-header">
                <span className="tc-branch-role">{roleIcon} {role}</span>
                <span className="tc-branch-status" style={{ color: statusColor }}>{child.outcome ?? 'running'}</span>
                <span className="tc-branch-meta">{child.steps_count} {t('steps')} · {fmtMs(child.duration_ms)}</span>
                <span className="tc-branch-id">{child.task_id.slice(0, 8)}</span>
                {canNav && <span className="tc-branch-arrow">→</span>}
              </div>
              {preview && <div className="tc-branch-preview">{preview}</div>}
            </div>
          );
        })}

        {branchesOnly.map(b => {
          const roleIcon = ROLE_ICON[b.role] ?? '🤖';
          const statusColor = BRANCH_STATUS_COLOR[b.status] ?? 'var(--text-dim)';
          return (
            <div key={b.child_task_id} className="tc-branch-item">
              <div className="tc-branch-header">
                <span className="tc-branch-role">{roleIcon} {b.role}</span>
                <span className="tc-branch-status" style={{ color: statusColor }}>{b.status}</span>
                <span className="tc-branch-meta">{b.steps} {t('steps')} · {fmtMs(b.duration_ms)}</span>
                <span className="tc-branch-id">{b.child_task_id.slice(0, 8)}</span>
              </div>
              {b.result_preview && <div className="tc-branch-preview">{b.result_preview}</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Annotations Panel ─────────────────────────────────────────────────────────

function AnnotationsPanel({ taskId, annotations, onAdd }: {
  taskId: string;
  annotations: TaskAnnotation[];
  onAdd: () => void;
}) {
  const [text, setText] = useState('');
  const [tag, setTag]   = useState('');
  const [saving, setSaving] = useState(false);
  const { t } = useLang();

  const save = async () => {
    if (!text.trim()) return;
    setSaving(true);
    try {
      await postAnnotation(taskId, text.trim(), tag.trim() || undefined);
      setText('');
      setTag('');
      onAdd();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="tc-section tc-annotations">
      <div className="tc-section-title">
        {t('annotations')}
        <span className="tc-ann-count">{annotations.length}</span>
      </div>

      <div className="tc-ann-form">
        <input
          className="tc-ann-tag"
          type="text"
          placeholder={t('tag_optional')}
          value={tag}
          onChange={e => setTag(e.target.value)}
          maxLength={20}
        />
        <input
          className="tc-ann-text"
          type="text"
          placeholder={t('add_note')}
          value={text}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') save(); }}
        />
        <button
          className="tc-ann-save"
          onClick={save}
          disabled={saving || !text.trim()}
        >
          {saving ? '…' : t('save')}
        </button>
      </div>

      {annotations.length > 0 && (
        <div className="tc-ann-list">
          {annotations.map(a => (
            <div key={a.id} className="tc-ann-item">
              {a.tag && <span className="tc-ann-item-tag">{a.tag}</span>}
              <span className="tc-ann-item-text">{a.text}</span>
              <span className="tc-ann-item-time">
                {new Date(a.created_at).toLocaleTimeString('en-GB', { hour12: false })}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
