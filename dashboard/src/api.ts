export interface AgentInfo {
  agent_id: string;
  role: string;
  model: string;
  status: string;
  busy: boolean;
  active_tasks: number;
  uptime_seconds: number;
  sse_clients: number;
  version: string;
  capabilities: string[];
  hardware_access: string;
  deployment_type: string;
  hostname: string;
  started_at: string;
}

export interface BranchResult {
  child_task_id: string;
  role: string;
  status: 'success' | 'error' | 'timeout';
  steps: number;
  duration_ms: number;
  result_preview: string;
}

export interface TaskSummary {
  task_id: string;
  parent_task_id: string | null;
  group_id: string;
  depth: number;
  started_at: number;
  finished_at: number | null;
  duration_ms: number | null;
  goal: string | null;
  outcome: 'success' | 'error' | 'limit' | null;
  steps_count: number;
  tokens_est: number;
  model_fast: number;
  model_powerful: number;
  tools_used: string[];
  retries: number;
  errors: string[];
  memory_used: number;
  config_snapshot: Record<string, unknown> | null;
  analysis_score: number | null;
  branches: BranchResult[];
}

export interface RuleFinding {
  rule: string;
  severity: 'warn' | 'error';
  detail: string;
}

export interface TaskAnalysis {
  task_id: string;
  pending: boolean;
  analyzed_at?: number;
  score: number | null;
  rules_fired: RuleFinding[];
  report: string | null;
  recommendations: string[];
  flagged: boolean;
}

export interface TaskEvent {
  id: number;
  task_id: string;
  seq: number;
  group_seq: string;
  ts: number;
  type: string;
  importance: string;
  payload: Record<string, unknown>;
}

export interface MemoryItem {
  id: string;
  content: string;
  category: string;
  tier: string;
  importance: number;
  access_count: number;
  created_at: string;
  accessed_at: string | null;
  source_task_id: string | null;
  memory_type: 'fact' | 'goal' | 'milestone';
  goal_status: 'active' | 'completed' | 'abandoned' | null;
}

export interface Stats {
  period_days: number;
  total_tasks: number;
  outcomes: { success: number; errors: number; limits: number };
  success_rate: number;
  avg_duration_ms: number;
  avg_steps: number;
  avg_tokens: number;
  top_tools: { tool: string; count: number }[];
  error_types: Record<string, number>;
  model_routing: { total_llm_calls: number; fast_pct: number };
}

export interface TaskAnnotation {
  id: number;
  task_id: string;
  text: string;
  tag: string | null;
  created_at: number;
}

export interface TaskDetail {
  summary: TaskSummary;
  events: TaskEvent[];
  annotations: TaskAnnotation[];
  children: TaskSummary[];
}

export async function fetchAgent(): Promise<AgentInfo> {
  const r = await fetch('/api/agent');
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json() as Promise<AgentInfo>;
}

export async function fetchTasks(params?: { limit?: number; outcome?: string; search?: string }): Promise<{ total: number; items: TaskSummary[] }> {
  const q = new URLSearchParams();
  if (params?.limit) q.set('limit', String(params.limit));
  if (params?.outcome) q.set('outcome', params.outcome);
  if (params?.search) q.set('search', params.search);
  const r = await fetch(`/api/tasks?${q}`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json() as Promise<{ total: number; items: TaskSummary[] }>;
}

export async function fetchTaskDetail(taskId: string): Promise<TaskDetail> {
  const r = await fetch(`/api/tasks/${taskId}`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json() as Promise<TaskDetail>;
}

export async function fetchStats(days = 7): Promise<Stats> {
  const r = await fetch(`/api/stats?days=${days}`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json() as Promise<Stats>;
}

export async function fetchMemories(params?: { search?: string; tier?: string; limit?: number; source_task?: string }): Promise<{ total: number; items: MemoryItem[] }> {
  const q = new URLSearchParams();
  if (params?.search) q.set('search', params.search);
  if (params?.tier) q.set('tier', params.tier);
  if (params?.limit) q.set('limit', String(params.limit));
  if (params?.source_task) q.set('source_task', params.source_task);
  const r = await fetch(`/api/memories?${q}`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json() as Promise<{ total: number; items: MemoryItem[] }>;
}

export async function postAnnotation(taskId: string, text: string, tag?: string): Promise<void> {
  const r = await fetch('/api/annotations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ task_id: taskId, text, tag }),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
}

export async function fetchAnalysis(taskId: string): Promise<TaskAnalysis> {
  const r = await fetch(`/api/analysis/${encodeURIComponent(taskId)}`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json() as Promise<TaskAnalysis>;
}
