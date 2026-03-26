/**
 * spawn_agent Tool — Этап 3
 *
 * Allows a coordinator agent (depth=0) to delegate subtasks to specialist sub-agents.
 * Sub-agents run with:
 *   - A role-specific system prompt
 *   - A restricted subset of tools (per role profile)
 *   - An isolated memory namespace: userId::role
 *   - depth=1 → cannot spawn further agents
 *
 * Usage (by coordinator LLM):
 *   spawn_agent({ role: "coder", task: "Refactor login function in src/auth.ts" })
 */

import { logger } from '../../logger.js';
import { AgentConfig, AgentResult, Tool } from '../types.js';
import { ROLE_PROFILES, AgentRole } from './profiles.js';

type AgentRunner = (userMessage: string, config: AgentConfig) => Promise<AgentResult>;

const SPAWN_TIMEOUT_MS = 5 * 60 * 1000; // 5 min per sub-agent

export function makeSpawnTool(parentConfig: AgentConfig, runner: AgentRunner): Tool {
  return {
    name: 'spawn_agent',
    description:
      'Delegate a subtask to a specialist agent. The agent will complete the task autonomously and return its findings or result.',
    parameters: {
      type: 'object',
      properties: {
        role: {
          type: 'string',
          enum: ['researcher', 'coder', 'analyst', 'writer', 'shell'],
          description:
            'The specialist role: researcher (info gathering), coder (code writing/debugging), analyst (data analysis), writer (document creation), shell (system commands).',
        },
        task: {
          type: 'string',
          description:
            'Clear, specific task description for the specialist. Include all necessary context — the agent cannot see the conversation history.',
        },
        context: {
          type: 'string',
          description:
            'Optional additional context: file paths, data snippets, or background information the agent needs.',
        },
      },
      required: ['role', 'task'],
    },

    async execute(args, ctx): Promise<string> {
      const role = args.role as AgentRole;
      const task = args.task as string;
      const context = (args.context as string | undefined) ?? '';

      const profile = ROLE_PROFILES[role];
      if (!profile) {
        return `Error: unknown role "${role}". Valid roles: researcher, coder, analyst, writer, shell.`;
      }

      // Build sub-agent config
      const subSystemPrompt = [
        profile.systemPromptSuffix,
        context ? `\nContext provided by coordinator:\n${context}` : '',
      ].filter(Boolean).join('\n');

      // Filter parent tools to only those allowed for this role
      const subTools = parentConfig.tools.filter((t) =>
        profile.allowedTools.includes(t.name),
      );

      // Sub-agent memory namespace: userId::role (isolated expertise)
      const subChatJid = `${parentConfig.chatJid}::${role}`;

      const subConfig: AgentConfig = {
        provider: parentConfig.provider,
        tools: subTools,
        maxSteps: 15,
        workDir: parentConfig.workDir,
        groupFolder: parentConfig.groupFolder,
        chatJid: subChatJid,
        sessionId: `${parentConfig.sessionId}::${role}`,
        systemPrompt: subSystemPrompt,
        assistantName: role.charAt(0).toUpperCase() + role.slice(1),
        depth: 1, // prevent further spawning
      };

      logger.info(
        { role, task: task.slice(0, 80), parentChatJid: parentConfig.chatJid },
        '[teams] Spawning sub-agent',
      );

      // Run with timeout guard
      let result: AgentResult;
      try {
        const timeoutPromise = new Promise<AgentResult>((resolve) =>
          setTimeout(
            () =>
              resolve({
                status: 'error',
                reply: null,
                steps: 0,
                error: 'Sub-agent timed out',
                task_id: 'timeout',
                duration_ms: SPAWN_TIMEOUT_MS,
              }),
            SPAWN_TIMEOUT_MS,
          ),
        );
        result = await Promise.race([runner(task, subConfig), timeoutPromise]);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logger.warn({ err, role }, '[teams] Sub-agent threw an error');
        return `[${role} agent] Error: ${msg}`;
      }

      logger.info(
        { role, status: result.status, steps: result.steps },
        '[teams] Sub-agent finished',
      );

      if (result.status === 'error') {
        return `[${role} agent] Failed: ${result.error ?? 'unknown error'}`;
      }

      return `[${role} agent result]\n${result.reply ?? '(no reply)'}`;
    },
  };
}
