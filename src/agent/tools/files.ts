/**
 * File system tools: read_file, write_file, list_dir, grep_files
 * All paths are resolved relative to the agent's workDir.
 */

import fs from 'fs';
import path from 'path';
import { exec } from 'child_process';

import { Tool, ToolContext } from '../types.js';
import { logger } from '../../logger.js';

// 6 000 chars ≈ 1 500 tokens. Agent can paginate with offset/limit for larger files.
const MAX_READ = 6_000; // chars

function resolveSafe(workDir: string, filePath: string): string {
  const resolved = path.resolve(workDir, filePath);
  // Prevent path traversal outside workDir
  if (!resolved.startsWith(workDir)) {
    throw new Error(`Path traversal not allowed: ${filePath}`);
  }
  return resolved;
}

// ── read_file ────────────────────────────────────────────────────────────────

export const readFileTool: Tool = {
  name: 'read_file',
  description: 'Read the contents of a file. Path is relative to agent workspace.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path (relative to workspace)' },
      offset: { type: 'number', description: 'Line number to start reading from (1-indexed)' },
      limit: { type: 'number', description: 'Maximum number of lines to read' },
    },
    required: ['path'],
  },

  async execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const filePath = String(args.path ?? '');
    const offset = Number(args.offset ?? 1);
    const limit = Number(args.limit ?? 0);

    try {
      const resolved = resolveSafe(ctx.workDir, filePath);
      if (!fs.existsSync(resolved)) return `Error: file not found: ${filePath}`;

      const stat = fs.statSync(resolved);
      if (!stat.isFile()) return `Error: not a file: ${filePath}`;

      let content = fs.readFileSync(resolved, 'utf-8');

      if (offset > 1 || limit > 0) {
        const lines = content.split('\n');
        const start = Math.max(0, offset - 1);
        const end = limit > 0 ? start + limit : lines.length;
        content = lines.slice(start, end).join('\n');
      }

      if (content.length > MAX_READ) {
        content = content.slice(0, MAX_READ) + `\n[... truncated at ${MAX_READ} chars ...]`;
      }

      return content || '(empty file)';
    } catch (err) {
      return `Error: ${err instanceof Error ? err.message : String(err)}`;
    }
  },
};

// ── write_file ───────────────────────────────────────────────────────────────

export const writeFileTool: Tool = {
  name: 'write_file',
  description: 'Write content to a file. Creates parent directories as needed. Overwrites existing files.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path (relative to workspace)' },
      content: { type: 'string', description: 'Content to write' },
    },
    required: ['path', 'content'],
  },

  async execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const filePath = String(args.path ?? '');
    const content = String(args.content ?? '');

    try {
      const resolved = resolveSafe(ctx.workDir, filePath);
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      fs.writeFileSync(resolved, content, 'utf-8');
      logger.debug({ path: filePath, bytes: content.length }, '[write_file] written');
      return `Written ${content.length} chars to ${filePath}`;
    } catch (err) {
      return `Error: ${err instanceof Error ? err.message : String(err)}`;
    }
  },
};

// ── list_dir ─────────────────────────────────────────────────────────────────

export const listDirTool: Tool = {
  name: 'list_dir',
  description: 'List contents of a directory. Shows files and subdirectories.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Directory path (relative to workspace, default: ".")' },
    },
    required: [],
  },

  async execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const dirPath = String(args.path ?? '.');

    try {
      const resolved = resolveSafe(ctx.workDir, dirPath);
      if (!fs.existsSync(resolved)) return `Error: directory not found: ${dirPath}`;

      const entries = fs.readdirSync(resolved, { withFileTypes: true });
      if (entries.length === 0) return '(empty directory)';

      const lines = entries.map((e) => {
        const suffix = e.isDirectory() ? '/' : '';
        return `${e.name}${suffix}`;
      });

      return lines.join('\n');
    } catch (err) {
      return `Error: ${err instanceof Error ? err.message : String(err)}`;
    }
  },
};

// ── grep_files ────────────────────────────────────────────────────────────────

export const grepFilesTool: Tool = {
  name: 'grep',
  description: 'Search for a pattern in files. Uses ripgrep (rg) or grep. Returns matching lines with file names.',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'Search pattern (regex)' },
      path: { type: 'string', description: 'Directory or file to search (relative, default: ".")' },
      case_insensitive: { type: 'boolean', description: 'Case insensitive search (default: false)' },
      max_results: { type: 'number', description: 'Maximum number of matching lines (default: 50)' },
    },
    required: ['pattern'],
  },

  async execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const pattern = String(args.pattern ?? '');
    const searchPath = String(args.path ?? '.');
    const caseFlag = args.case_insensitive ? '-i' : '';
    const maxResults = Number(args.max_results ?? 50);

    if (!pattern) return 'Error: pattern required';

    try {
      const resolved = resolveSafe(ctx.workDir, searchPath);
      // Try rg first, fall back to grep
      const cmd = `rg ${caseFlag} --max-count=1 -n "${pattern.replace(/"/g, '\\"')}" "${resolved}" 2>/dev/null | head -${maxResults} || grep -r ${caseFlag} -n "${pattern.replace(/"/g, '\\"')}" "${resolved}" 2>/dev/null | head -${maxResults}`;

      return new Promise((resolve) => {
        exec(cmd, { cwd: ctx.workDir, maxBuffer: 500_000, timeout: 15_000 }, (_, stdout, stderr) => {
          const out = stdout.trim();
          if (!out) return resolve(stderr.trim() || 'No matches found');
          resolve(out);
        });
      });
    } catch (err) {
      return `Error: ${err instanceof Error ? err.message : String(err)}`;
    }
  },
};
