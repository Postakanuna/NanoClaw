import { useEffect, useRef, useState, useCallback } from 'react';
import {
  fetchMemories,
  deleteMemoryById,
  addMemory,
  patchMemoryGoal,
  fetchConfig,
  patchConfig,
  type MemoryItem,
  type AgentConfig,
} from '../api';
import { Tooltip } from '../components/Tooltip';
import './EvolveView.css';

// ── Types ─────────────────────────────────────────────────────────────────────

type EvolveTab = 'learn' | 'configure';
type MemoryTypeFilter = 'all' | 'fact' | 'goal' | 'milestone';

// ── Root ──────────────────────────────────────────────────────────────────────

export default function EvolveView() {
  const [tab, setTab] = useState<EvolveTab>('learn');

  return (
    <div className="evolve-view">
      <div className="ev-tabs">
        <button
          className={`ev-tab ${tab === 'learn' ? 'active' : ''}`}
          onClick={() => setTab('learn')}
        >
          Learn
          <span className="ev-tab-sub"> memory</span>
        </button>
        <button
          className={`ev-tab ${tab === 'configure' ? 'active' : ''}`}
          onClick={() => setTab('configure')}
        >
          Configure
          <span className="ev-tab-sub"> agent</span>
        </button>
      </div>

      <div className="ev-body">
        {tab === 'learn' && <LearnPanel />}
        {tab === 'configure' && <ConfigurePanel />}
      </div>
    </div>
  );
}

// ── Learn Panel ───────────────────────────────────────────────────────────────

const TYPE_LABEL: Record<string, string> = {
  fact:      'fact',
  goal:      'goal',
  milestone: 'milestone',
};

const GOAL_STATUS_COLOR: Record<string, string> = {
  active:    'var(--green)',
  completed: 'var(--text-dim)',
  abandoned: 'var(--red)',
};

const GOAL_STATUS_LABEL: Record<string, string> = {
  active:    'active',
  completed: 'done',
  abandoned: 'abandoned',
};

const TYPE_COLOR: Record<string, string> = {
  fact:      'var(--accent)',
  goal:      'var(--green)',
  milestone: 'var(--purple)',
};

function relTime(dateStr: string): string {
  const d = new Date(dateStr).getTime();
  const diff = Date.now() - d;
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return `${Math.floor(diff / 86_400_000)}d ago`;
}

function LearnPanel() {
  const [items, setItems]     = useState<MemoryItem[]>([]);
  const [total, setTotal]     = useState(0);
  const [loading, setLoading] = useState(true);
  const [search, setSearch]   = useState('');
  const [filter, setFilter]   = useState<MemoryTypeFilter>('all');
  const [showAdd, setShowAdd] = useState(false);
  const [error, setError]     = useState<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback((q: string, f: MemoryTypeFilter) => {
    setLoading(true);
    setError(null);
    fetchMemories({ search: q || undefined, limit: 200 })
      .then(res => {
        const all = res.items;
        const filtered = f === 'all' ? all : all.filter(m => m.memory_type === f);
        setItems(filtered);
        setTotal(res.total);
      })
      .catch(e => setError(String(e)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load(search, filter);
  }, [filter]); // eslint-disable-line

  const handleSearch = (val: string) => {
    setSearch(val);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => load(val, filter), 300);
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Delete this memory?')) return;
    await deleteMemoryById(id);
    load(search, filter);
  };

  const handleGoalStatus = async (id: string, status: 'active' | 'completed' | 'abandoned') => {
    await patchMemoryGoal(id, status);
    load(search, filter);
  };

  return (
    <div className="ev-learn">
      {/* Toolbar */}
      <div className="ev-learn-toolbar">
        <input
          className="ev-search"
          type="text"
          placeholder="Search memories…"
          value={search}
          onChange={e => handleSearch(e.target.value)}
        />
        <div className="ev-filter-pills">
          {(['all', 'fact', 'goal', 'milestone'] as MemoryTypeFilter[]).map(f => (
            <button
              key={f}
              className={`ev-pill ${filter === f ? 'active' : ''}`}
              onClick={() => setFilter(f)}
            >
              {f}
            </button>
          ))}
        </div>
        <div className="ev-learn-count">
          {loading ? '…' : `${items.length} / ${total}`}
        </div>
        <button className="ev-add-btn" onClick={() => setShowAdd(v => !v)}>
          {showAdd ? '× cancel' : '+ add'}
        </button>
      </div>

      {/* Add form */}
      {showAdd && (
        <AddMemoryForm onAdded={() => { setShowAdd(false); load(search, filter); }} />
      )}

      {/* Error */}
      {error && <div className="ev-error">⚠ {error}</div>}

      {/* Memory list */}
      {!loading && items.length === 0 && (
        <div className="ev-empty">
          {search ? 'No memories match that search.' : 'No memories yet.'}
        </div>
      )}

      <div className="ev-mem-list">
        {items.map(item => (
          <MemoryCard
            key={item.id}
            item={item}
            onDelete={() => handleDelete(item.id)}
            onGoalStatus={handleGoalStatus}
          />
        ))}
      </div>
    </div>
  );
}

function MemoryCard({
  item,
  onDelete,
  onGoalStatus,
}: {
  item: MemoryItem;
  onDelete: () => void;
  onGoalStatus: (id: string, s: 'active' | 'completed' | 'abandoned') => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const isGoalType = item.memory_type !== 'fact';

  return (
    <div className={`ev-mem-card ev-mem-${item.memory_type}`}>
      <div className="ev-mem-header">
        <span
          className="ev-mem-type-badge"
          style={{ background: TYPE_COLOR[item.memory_type] ?? 'var(--accent)' }}
        >
          {TYPE_LABEL[item.memory_type] ?? item.memory_type}
        </span>
        {isGoalType && item.goal_status && (
          <span
            className="ev-mem-goal-status"
            style={{ color: GOAL_STATUS_COLOR[item.goal_status] ?? 'var(--text-dim)' }}
          >
            {GOAL_STATUS_LABEL[item.goal_status] ?? item.goal_status}
          </span>
        )}
        <span className="ev-mem-cat">{item.category}</span>
        <span className="ev-mem-imp">
          <Tooltip text={`importance: ${item.importance.toFixed(2)}`}>
            <span className="ev-imp-bar">
              <span className="ev-imp-fill" style={{ width: `${item.importance * 100}%` }} />
            </span>
          </Tooltip>
        </span>
        <span className="ev-mem-meta">
          <span>{item.access_count}× used</span>
          <span>{relTime(item.created_at)}</span>
        </span>
        <div className="ev-mem-actions">
          {isGoalType && item.goal_status === 'active' && (
            <>
              <Tooltip text="Mark completed">
                <button className="ev-act-btn ev-act-done" onClick={() => onGoalStatus(item.id, 'completed')}>✓</button>
              </Tooltip>
              <Tooltip text="Abandon">
                <button className="ev-act-btn ev-act-abandon" onClick={() => onGoalStatus(item.id, 'abandoned')}>✗</button>
              </Tooltip>
            </>
          )}
          {isGoalType && item.goal_status !== 'active' && (
            <Tooltip text="Reopen">
              <button className="ev-act-btn ev-act-reopen" onClick={() => onGoalStatus(item.id, 'active')}>↺</button>
            </Tooltip>
          )}
          <Tooltip text="Delete">
            <button className="ev-act-btn ev-act-del" onClick={onDelete}>🗑</button>
          </Tooltip>
        </div>
      </div>

      <div
        className={`ev-mem-content ${expanded ? 'expanded' : ''}`}
        onClick={() => setExpanded(v => !v)}
      >
        {item.content}
      </div>

      {item.source_task_id && (
        <div className="ev-mem-source">
          from task <code>{item.source_task_id.slice(0, 8)}</code>
        </div>
      )}
    </div>
  );
}

function AddMemoryForm({ onAdded }: { onAdded: () => void }) {
  const [content, setContent]   = useState('');
  const [type, setType]         = useState<'fact' | 'goal' | 'milestone'>('fact');
  const [category, setCategory] = useState('general');
  const [importance, setImportance] = useState(0.5);
  const [saving, setSaving]     = useState(false);
  const [error, setError]       = useState<string | null>(null);

  const save = async () => {
    if (!content.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await addMemory({ content: content.trim(), memory_type: type, category, importance });
      onAdded();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="ev-add-form">
      <div className="ev-add-row">
        <select className="ev-add-type" value={type} onChange={e => setType(e.target.value as 'fact')}>
          <option value="fact">fact</option>
          <option value="goal">goal</option>
          <option value="milestone">milestone</option>
        </select>
        <input
          className="ev-add-cat"
          type="text"
          placeholder="category"
          value={category}
          onChange={e => setCategory(e.target.value)}
          maxLength={30}
        />
        <div className="ev-add-imp-wrap">
          <label className="ev-add-imp-label">imp {importance.toFixed(2)}</label>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={importance}
            onChange={e => setImportance(parseFloat(e.target.value))}
          />
        </div>
      </div>
      <div className="ev-add-row">
        <textarea
          className="ev-add-content"
          placeholder="Memory content…"
          value={content}
          onChange={e => setContent(e.target.value)}
          rows={3}
        />
      </div>
      {error && <div className="ev-error">{error}</div>}
      <div className="ev-add-footer">
        <button
          className="ev-save-btn"
          onClick={save}
          disabled={saving || !content.trim()}
        >
          {saving ? 'Saving…' : 'Save memory'}
        </button>
      </div>
    </div>
  );
}

// ── Configure Panel ───────────────────────────────────────────────────────────

function ConfigurePanel() {
  const [config, setConfig]     = useState<AgentConfig | null>(null);
  const [loading, setLoading]   = useState(true);
  const [error, setError]       = useState<string | null>(null);
  const [prompt, setPrompt]     = useState('');
  const [promptDirty, setPromptDirty] = useState(false);
  const [saving, setSaving]     = useState(false);
  const [saved, setSaved]       = useState(false);

  useEffect(() => {
    fetchConfig()
      .then(c => {
        setConfig(c);
        setPrompt(c.system_prompt ?? '');
      })
      .catch(e => setError(String(e)))
      .finally(() => setLoading(false));
  }, []);

  const savePrompt = async () => {
    setSaving(true);
    setSaved(false);
    try {
      await patchConfig({ system_prompt: prompt.trim() || null });
      setSaved(true);
      setPromptDirty(false);
      setTimeout(() => setSaved(false), 2500);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <div className="ev-state">Loading config…</div>;
  if (error)   return <div className="ev-state ev-error">⚠ {error}</div>;
  if (!config) return null;

  return (
    <div className="ev-configure">
      {/* Agent identity */}
      <section className="ev-config-section">
        <div className="ev-section-title">Agent Identity</div>
        <div className="ev-config-grid">
          <ConfigRow label="Name" value={config.assistant_name} />
          <ConfigRow label="Role" value={config.role} />
          <ConfigRow label="Version" value={config.version} />
          <ConfigRow label="Agent ID" value={config.agent_id} mono />
          <ConfigRow label="Deployment" value={config.deployment_type} />
          <ConfigRow label="Hardware" value={config.hardware_access} />
        </div>
      </section>

      {/* Models */}
      <section className="ev-config-section">
        <div className="ev-section-title">Models</div>
        <div className="ev-config-grid">
          <ConfigRow label="Primary (GLM)" value={config.powerful_model} mono />
          <ConfigRow label="Fast (OpenRouter)" value={config.fast_model} mono />
          <ConfigRow label="Max steps" value={String(config.max_steps)} />
        </div>
        <div className="ev-config-note">
          Model settings are read from environment variables.
          To change, update secrets and restart the agent.
        </div>
      </section>

      {/* System prompt */}
      <section className="ev-config-section ev-prompt-section">
        <div className="ev-section-title">
          System Prompt Override
          <span className="ev-section-sub">
            {' '}— stored at <code>{config.system_prompt_path}</code>, applied on next task
          </span>
        </div>
        <textarea
          className="ev-prompt-editor"
          placeholder="Leave empty to use the default built-in prompt.&#10;&#10;This override applies to all new tasks from the main chat."
          value={prompt}
          rows={12}
          onChange={e => { setPrompt(e.target.value); setPromptDirty(true); setSaved(false); }}
          spellCheck={false}
        />
        <div className="ev-prompt-footer">
          {promptDirty && (
            <span className="ev-prompt-dirty">unsaved changes</span>
          )}
          {saved && (
            <span className="ev-prompt-saved">✓ saved</span>
          )}
          <button
            className="ev-save-btn"
            onClick={savePrompt}
            disabled={saving || !promptDirty}
          >
            {saving ? 'Saving…' : 'Save prompt'}
          </button>
          {prompt && (
            <button
              className="ev-clear-btn"
              onClick={() => { setPrompt(''); setPromptDirty(true); setSaved(false); }}
            >
              clear
            </button>
          )}
        </div>
      </section>
    </div>
  );
}

function ConfigRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="ev-config-row">
      <span className="ev-config-label">{label}</span>
      <span className={`ev-config-value ${mono ? 'mono' : ''}`}>{value}</span>
    </div>
  );
}
