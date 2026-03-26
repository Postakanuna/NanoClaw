/**
 * Agent Manifest
 *
 * Describes this agent instance: who it is, what it can do, current state.
 * Written to store/agent-manifest.json at startup and updated live.
 * Used by: health endpoint, future orchestrator, audit logs.
 *
 * Configure via env:
 *   AGENT_ID          — unique ID (default: hostname-based)
 *   AGENT_ROLE        — researcher | analyst | developer | general (default: general)
 *   DEPLOYMENT_TYPE   — main | docker (default: docker)
 *   HARDWARE_ACCESS   — full | limited (default: limited; auto-set to full if DEPLOYMENT_TYPE=main)
 */

import fs from 'fs';
import path from 'path';
import os from 'os';
import { randomUUID } from 'crypto';
import { createRequire } from 'module';
import { logger } from './logger.js';

// ── Types ────────────────────────────────────────────────────────────────────

export type AgentStatus = 'ready' | 'busy' | 'offline';
export type DeploymentType = 'main' | 'docker';
export type HardwareAccess = 'full' | 'limited';

export interface AgentManifest {
  agent_id: string;
  deployment_type: DeploymentType;
  role: string;
  version: string;
  capabilities: string[];
  hardware_access: HardwareAccess;
  model: string;
  hostname: string;
  started_at: string;
  status: AgentStatus;
  busy: boolean;
  active_tasks: number;
  uptime_seconds: number;
}

// ── Internal state ───────────────────────────────────────────────────────────

const STORE_DIR = process.env.STORE_DIR ?? 'store';
const MANIFEST_PATH = path.join(STORE_DIR, 'agent-manifest.json');
const STARTED_AT = new Date().toISOString();

let _activeTasks = 0;
let _status: AgentStatus = 'ready';

// ── Helpers ──────────────────────────────────────────────────────────────────

function readVersion(): string {
  try {
    const require = createRequire(import.meta.url);
    const pkg = require('../package.json') as { version: string };
    return pkg.version;
  } catch {
    return 'unknown';
  }
}

function resolveAgentId(): string {
  if (process.env.AGENT_ID) return process.env.AGENT_ID;
  const hostname = os.hostname().toLowerCase().replace(/[^a-z0-9-]/g, '-');
  return `andy-${hostname}`;
}

function resolveCapabilities(): string[] {
  const base = ['bash', 'read_file', 'write_file', 'list_dir', 'grep',
                 'web_search', 'fetch_url', 'schedule_task', 'list_tasks',
                 'cancel_task', 'resume_task', 'search_memory', 'forget',
                 'memory_stats', 'promote_memory', 'spawn_agent'];
  const deploymentType = (process.env.DEPLOYMENT_TYPE ?? 'docker') as DeploymentType;
  if (deploymentType === 'main') {
    base.push('hardware_access', 'raw_network', 'device_control');
  }
  return base;
}

function resolveModel(): string {
  if (process.env.GLM5_MODEL) return process.env.GLM5_MODEL;
  if (process.env.OPENROUTER_FAST_MODEL) return process.env.OPENROUTER_FAST_MODEL;
  if (process.env.OLLAMA_MODEL) return process.env.OLLAMA_MODEL;
  return 'meta-llama/llama-3.1-8b-instruct:free';
}

// ── Public API ────────────────────────────────────────────────────────────────

export function getManifest(): AgentManifest {
  const deploymentType = (process.env.DEPLOYMENT_TYPE ?? 'docker') as DeploymentType;
  const hardwareAccess: HardwareAccess =
    process.env.HARDWARE_ACCESS === 'full' || deploymentType === 'main' ? 'full' : 'limited';

  return {
    agent_id: resolveAgentId(),
    deployment_type: deploymentType,
    role: process.env.AGENT_ROLE ?? 'general',
    version: readVersion(),
    capabilities: resolveCapabilities(),
    hardware_access: hardwareAccess,
    model: resolveModel(),
    hostname: os.hostname(),
    started_at: STARTED_AT,
    status: _status,
    busy: _activeTasks > 0,
    active_tasks: _activeTasks,
    uptime_seconds: Math.floor((Date.now() - new Date(STARTED_AT).getTime()) / 1000),
  };
}

/** Persist manifest to disk (called at startup and on status changes). */
export function writeManifest(): void {
  try {
    fs.mkdirSync(STORE_DIR, { recursive: true });
    fs.writeFileSync(MANIFEST_PATH, JSON.stringify(getManifest(), null, 2), 'utf-8');
  } catch (err) {
    logger.warn({ err }, '[manifest] failed to write');
  }
}

/** Mark a task as started — updates status to busy. */
export function taskStarted(): void {
  _activeTasks++;
  _status = 'busy';
  writeManifest();
}

/** Mark a task as finished — updates status back to ready when idle. */
export function taskFinished(): void {
  _activeTasks = Math.max(0, _activeTasks - 1);
  if (_activeTasks === 0) _status = 'ready';
  writeManifest();
}

/** Log manifest to console at startup. */
export function logManifest(): void {
  const m = getManifest();
  logger.info(
    {
      agent_id: m.agent_id,
      role: m.role,
      deployment: m.deployment_type,
      hardware: m.hardware_access,
      model: m.model,
      version: m.version,
    },
    '[manifest] agent identity',
  );
}
