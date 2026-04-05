/**
 * Fact Extraction — Этап 2
 *
 * Uses GLM-5 (OpenAI-compatible) to extract durable facts from conversations.
 * Extracted facts include: content, category, importance, and an optional fact_key
 * for temporal versioning (e.g. "job_title" so new facts replace old ones).
 */

import { request as httpsRequest } from 'https';
import { logger } from '../logger.js';

export interface ExtractedFact {
  content: string;
  category: string;
  importance: number;
  fact_key?: string;
  memory_type?: 'fact' | 'goal' | 'milestone';
}

interface GlmMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

async function callLlm(messages: GlmMessage[]): Promise<string | null> {
  const apiKey = process.env.GLM5_API_KEY ?? '';
  const baseUrl = process.env.GLM5_BASE_URL ?? 'https://api.us-west-2.modal.direct/v1';
  const model = process.env.GLM5_MODEL ?? 'zai-org/GLM-5-FP8';

  if (!apiKey) return null;

  const url = new URL(`${baseUrl}/chat/completions`);
  const body = JSON.stringify({ model, messages, max_tokens: 700, temperature: 0.1 });

  return new Promise((resolve) => {
    const req = httpsRequest(
      {
        hostname: url.hostname,
        port: url.port || 443,
        path: url.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          try {
            const json = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as {
              choices?: Array<{
                message?: { content?: string | null; reasoning_content?: string | null };
              }>;
            };
            const msg = json.choices?.[0]?.message;
            resolve((msg?.content ?? msg?.reasoning_content ?? '').trim() || null);
          } catch {
            resolve(null);
          }
        });
      },
    );
    req.on('error', () => resolve(null));
    req.setTimeout(40000, () => { req.destroy(); resolve(null); });
    req.write(body);
    req.end();
  });
}

const SYSTEM_PROMPT = `You are a memory extraction assistant. Extract durable facts, goals, and milestones from a conversation that would be useful days or weeks later.

Rules:
- Only extract items that persist across sessions (not one-time commands)
- Write in 3rd person: "User prefers...", "User is...", "User wants to...", "User aims to..."
- Include date context when relevant: "As of [date], ..."
- Return a JSON array with objects: {"content":"...","category":"...","importance":0.5,"fact_key":"...","memory_type":"fact"}
- category: identity | preferences | goals | technical | relationships | decisions | work | other
- memory_type:
    "fact"      — durable biographical or preference fact (default)
    "goal"      — open-ended intention the user wants to pursue ("User wants to learn X", "User aims to build Y")
    "milestone" — discrete checkpoint the user is working towards ("User's milestone: publish project by Q2")
- importance: 0.0–1.0 (0.95 for explicit goals/milestones, 0.9 for identity, 0.5 for general, 0.2 for minor)
- fact_key: short snake_case key for facts that update (e.g. "job_title", "current_project", "main_goal") — omit for one-off facts
- Max 8 items per conversation
- Skip trivial acknowledgments, greetings, single commands
- Preserve the original language
- NEVER store passwords, API keys, or sensitive credentials
- Return ONLY the JSON array — no markdown fences, no explanation`;

export async function extractFacts(
  userMsg: string,
  assistantMsg: string,
): Promise<ExtractedFact[]> {
  const date = new Date().toISOString().split('T')[0];
  const prompt = `Date: ${date}

User: ${userMsg.slice(0, 1500)}
Assistant: ${assistantMsg.slice(0, 1500)}

Extract durable facts. Return JSON array only.`;

  const raw = await callLlm([
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: prompt },
  ]);

  if (!raw) return [];

  try {
    const cleaned = raw.replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/i, '').trim();
    const parsed = JSON.parse(cleaned) as unknown;
    if (!Array.isArray(parsed)) return [];
    return (parsed as ExtractedFact[]).filter(
      (f) => f && typeof f.content === 'string' && f.content.length > 5,
    );
  } catch {
    logger.debug({ raw }, '[extractor] Failed to parse extraction response');
    return [];
  }
}
