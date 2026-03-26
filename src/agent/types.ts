/**
 * Core types for the Universal Agentic System (Этап 1)
 */

// ============================================================================
// Messages
// ============================================================================

export type MessageRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string; // JSON-encoded string
  };
}

export interface Message {
  role: MessageRole;
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string; // required for role='tool' messages
  name?: string;
}

// ============================================================================
// LLM Provider
// ============================================================================

export interface LLMResponse {
  content: string | null;
  tool_calls: ToolCall[];
  finishReason: 'stop' | 'tool_calls' | 'length' | 'error';
  promptTokens?: number;
  completionTokens?: number;
}

export interface LLMProvider {
  readonly name: string;
  readonly model: string;
  readonly contextWindowTokens: number;
  readonly supportsToolCalls: boolean;
  complete(messages: Message[], tools?: ToolDef[]): Promise<LLMResponse>;
}

// ============================================================================
// Tools
// ============================================================================

/** JSON-Schema-compatible parameter definition */
export interface JsonSchema {
  type: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  description?: string;
  enum?: unknown[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
}

/** Tool definition sent to the LLM */
export interface ToolDef {
  name: string;
  description: string;
  parameters: JsonSchema;
}

/** Execution context available to tool handlers */
export interface ToolContext {
  workDir: string;
  groupFolder: string;
  chatJid: string;
  sessionId: string;
}

/** Full tool: definition + handler */
export interface Tool extends ToolDef {
  execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string>;
}

// ============================================================================
// Agent
// ============================================================================

export interface AgentConfig {
  provider: LLMProvider;
  tools: Tool[];
  maxSteps?: number;
  workDir: string;
  groupFolder: string;
  chatJid: string;
  sessionId: string;
  systemPrompt?: string;
  assistantName?: string;
  /** Recursion depth. 0 = coordinator (can spawn agents). 1+ = sub-agent (cannot spawn). */
  depth?: number;
  /** task_id of the parent (coordinator) task — set by spawn-tool for sub-agents. */
  parentTaskId?: string;
}

export interface AgentResult {
  status: 'success' | 'error' | 'limit_reached';
  reply: string | null;
  steps: number;
  error?: string;
  /** Unique ID for this agent run — useful for orchestrator tracking and audit. */
  task_id: string;
  /** Wall-clock duration of the full agent loop in milliseconds. */
  duration_ms: number;
}
