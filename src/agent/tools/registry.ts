/**
 * Tool Registry — register, list, and resolve tools by name.
 */

import { Tool, ToolDef } from '../types.js';
import { bashTool } from './bash.js';
import { readFileTool, writeFileTool, listDirTool, grepFilesTool } from './files.js';
import { webSearchTool, fetchUrlTool } from './web.js';
import { scheduleTaskTool, listTasksTool, cancelTaskTool, resumeTaskTool } from './scheduler.js';
import { searchMemoryTool, forgetTool, memoryStatsTool, promoteMemoryTool } from './memory.js';
import { setGoalTool, listGoalsTool, closeGoalTool } from './goals.js';

const registry = new Map<string, Tool>();

function register(tool: Tool): void {
  registry.set(tool.name, tool);
}

// Register all built-in tools
register(bashTool);
register(readFileTool);
register(writeFileTool);
register(listDirTool);
register(grepFilesTool);
register(webSearchTool);
register(fetchUrlTool);
register(scheduleTaskTool);
register(listTasksTool);
register(cancelTaskTool);
register(resumeTaskTool);
register(searchMemoryTool);
register(forgetTool);
register(memoryStatsTool);
register(promoteMemoryTool);
register(setGoalTool);
register(listGoalsTool);
register(closeGoalTool);

export function getToolByName(name: string): Tool | undefined {
  return registry.get(name);
}

export function getAllTools(): Tool[] {
  return [...registry.values()];
}

/** Returns tool definitions (no execute handler) for sending to the LLM */
export function getToolDefs(tools: Tool[]): ToolDef[] {
  return tools.map(({ name, description, parameters }) => ({ name, description, parameters }));
}

/** Register a custom tool */
export function registerTool(tool: Tool): void {
  register(tool);
}
