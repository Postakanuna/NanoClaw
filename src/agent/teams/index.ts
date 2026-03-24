/**
 * Agent Teams — Этап 3
 *
 * Factory: creates team tools (spawn_agent) for coordinator agents.
 * Only injected when config.depth === 0 (coordinator level).
 */

export { makeSpawnTool } from './spawn-tool.js';
export { ROLE_PROFILES, COORDINATOR_TOOL_GUIDE } from './profiles.js';
export type { AgentRole, RoleProfile } from './profiles.js';
