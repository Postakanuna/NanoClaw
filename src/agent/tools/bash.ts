/**
 * bash tool — execute shell commands in the agent's work directory.
 *
 * Safety:
 *  - Runs in workDir (not project root)
 *  - Hard timeout (default 30s)
 *  - Output truncated at 20 KB
 *  - Blocked command list for dangerous operations
 */

import { exec } from 'child_process';

import { Tool, ToolContext } from '../types.js';
import { logger } from '../../logger.js';

// Keep output small enough to not flood the LLM context window.
// 4 000 chars ≈ 1 000 tokens — plenty for diagnostics, safe for 8 K-context models.
const MAX_OUTPUT = 4_000; // characters

const BLOCKED_PATTERNS = [
  /\brm\s+-rf\s+\/\b/,        // rm -rf /
  /\bdd\s+if=/,               // disk destroyer
  /\bmkfs\b/,                 // format filesystem
  /\bshutdown\b/,
  /\breboot\b/,
  /\bkill\s+-9\s+1\b/,        // kill init
  />\s*\/dev\/(sd|hd|nvme)/,  // write to block device
];

function isSafe(command: string): { ok: boolean; reason?: string } {
  for (const pattern of BLOCKED_PATTERNS) {
    if (pattern.test(command)) {
      return { ok: false, reason: `Blocked pattern: ${pattern.source}` };
    }
  }
  return { ok: true };
}

function truncate(output: string): string {
  if (output.length <= MAX_OUTPUT) return output;
  const kept = output.slice(0, MAX_OUTPUT);
  return `${kept}\n[... output truncated at ${MAX_OUTPUT} chars ...]`;
}

export const bashTool: Tool = {
  name: 'bash',
  description:
    'Run a shell command. Returns stdout+stderr. Working directory is the agent workspace. ' +
    'Use for file operations, running scripts, checking system state, etc.',
  parameters: {
    type: 'object',
    properties: {
      command: {
        type: 'string',
        description: 'The shell command to execute',
      },
      timeout_ms: {
        type: 'number',
        description: 'Timeout in milliseconds (default: 30000, max: 120000)',
        default: 30000,
      },
    },
    required: ['command'],
  },

  async execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const command = String(args.command ?? '').trim();
    const timeoutMs = Math.min(Number(args.timeout_ms ?? 30_000), 120_000);

    if (!command) return 'Error: empty command';

    const safety = isSafe(command);
    if (!safety.ok) {
      logger.warn({ command, reason: safety.reason }, '[bash] blocked command');
      return `Error: command blocked — ${safety.reason}`;
    }

    logger.debug({ command, workDir: ctx.workDir }, '[bash] executing');

    return new Promise((resolve) => {
      const proc = exec(
        command,
        { cwd: ctx.workDir, shell: '/bin/sh', maxBuffer: MAX_OUTPUT * 2, timeout: timeoutMs },
        (err, stdout, stderr) => {
          const out = [stdout, stderr].filter(Boolean).join('\n').trim();
          const truncated = truncate(out || '(no output)');

          if (err && !err.killed) {
            // Include exit code in output so the agent can see it
            const exitCode = err.code !== undefined ? `Exit code: ${err.code}\n` : '';
            resolve(exitCode + truncated);
          } else if (err?.killed) {
            resolve(`Error: command timed out after ${timeoutMs}ms\n${truncated}`);
          } else {
            resolve(truncated);
          }
        },
      );

      proc.on('error', (err) => {
        resolve(`Error: failed to start process — ${err.message}`);
      });
    });
  },
};
