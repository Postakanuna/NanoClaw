/**
 * Agent Skills — Skill loader with fingerprint caching
 *
 * Scans groups/global/skills/ for subdirectories containing SKILL.md.
 * Each skill folder has:
 *   SKILL.md         — instructions (frontmatter: name, description)
 *   .fingerprint     — MD5 of SKILL.md content (auto-managed)
 *
 * On each call to findRelevantSkills():
 *   1. Scan skills directory
 *   2. For each skill: compute MD5, compare with .fingerprint file
 *   3. If changed/new: re-read + re-embed, update .fingerprint
 *   4. If same: use in-memory cache (no disk read, no re-embed)
 *   5. Rank by cosine similarity to query, return top-K
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import { logger } from '../logger.js';
import { cosine, embed } from '../memory/embeddings.js';

// ============================================================================
// Types
// ============================================================================

interface Skill {
  id: string;
  name: string;
  description: string;
  content: string;
  fingerprint: string;
  embedding: number[] | null;
}

// ============================================================================
// In-memory cache: fingerprint → Skill
// ============================================================================

const _cache = new Map<string, Skill>();

// ============================================================================
// Helpers
// ============================================================================

function md5(text: string): string {
  return crypto.createHash('md5').update(text, 'utf8').digest('hex');
}

function parseFrontmatter(content: string): { name: string; description: string; body: string } {
  const match = content.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) return { name: '', description: '', body: content };

  const meta = match[1];
  const body = match[2].trim();

  const name = (meta.match(/^name:\s*(.+)$/m)?.[1] ?? '').trim();
  const description = (meta.match(/^description:\s*(.+)$/m)?.[1] ?? '').trim();

  return { name, description, body };
}

function getSkillsDir(): string | null {
  const dir = path.join(process.cwd(), 'groups', 'global', 'skills');
  return fs.existsSync(dir) ? dir : null;
}

// ============================================================================
// Skill loader (with fingerprint cache)
// ============================================================================

async function loadSkill(skillDir: string): Promise<Skill | null> {
  const skillFile = path.join(skillDir, 'SKILL.md');
  const fingerprintFile = path.join(skillDir, '.fingerprint');
  const id = path.basename(skillDir);

  if (!fs.existsSync(skillFile)) return null;

  const rawContent = fs.readFileSync(skillFile, 'utf-8');
  const fingerprint = md5(rawContent);

  // Check in-memory cache first (fastest path)
  if (_cache.has(fingerprint)) {
    return _cache.get(fingerprint)!;
  }

  // Check on-disk fingerprint — maybe we already embedded this version
  const storedFingerprint = fs.existsSync(fingerprintFile)
    ? fs.readFileSync(fingerprintFile, 'utf-8').trim()
    : null;

  const { name, description, body } = parseFrontmatter(rawContent);
  const displayName = name || id;

  let embedding: number[] | null = null;

  if (storedFingerprint !== fingerprint) {
    // Content changed or new — compute new embedding
    const textToEmbed = `${displayName}: ${description}\n\n${body}`.slice(0, 2000);
    embedding = await embed(textToEmbed);

    // Write new fingerprint to disk
    try {
      fs.writeFileSync(fingerprintFile, fingerprint, 'utf-8');
    } catch {
      // non-fatal
    }

    logger.debug({ id, fingerprint }, '[skills] loaded and embedded skill');
  } else {
    // Fingerprint matches — we'd normally load from persistent embedding store
    // For now: re-embed (fast, ~10ms with cached model)
    const textToEmbed = `${displayName}: ${description}\n\n${body}`.slice(0, 2000);
    embedding = await embed(textToEmbed);
    logger.debug({ id }, '[skills] loaded skill from fingerprint cache');
  }

  const skill: Skill = {
    id,
    name: displayName,
    description,
    content: body,
    fingerprint,
    embedding,
  };

  _cache.set(fingerprint, skill);
  return skill;
}

async function loadAllSkills(): Promise<Skill[]> {
  const dir = getSkillsDir();
  if (!dir) return [];

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const skillDirs = entries
    .filter((e) => e.isDirectory())
    .map((e) => path.join(dir, e.name));

  const results = await Promise.all(skillDirs.map(loadSkill));
  return results.filter((s): s is Skill => s !== null);
}

// ============================================================================
// Public API
// ============================================================================

/**
 * Find the most relevant skills for the given query.
 * Returns formatted string ready to inject into system prompt, or null if none.
 */
export async function findRelevantSkills(
  query: string,
  topK = 2,
): Promise<string | null> {
  try {
    const skills = await loadAllSkills();
    if (skills.length === 0) return null;

    const queryEmbedding = await embed(query);

    // Hybrid scoring: keyword match (primary) + cosine similarity (secondary boost).
    // Keyword matching is language-agnostic and reliable for small skill sets.
    // Embeddings add signal for paraphrase/synonym matching in English.
    const queryWords = query
      .toLowerCase()
      .split(/[\s,;.!?]+/)
      .filter((w) => w.length > 2);

    const scored = skills.map((skill) => {
      // Keyword score: fraction of query words found in skill description + name
      const skillKeywords = `${skill.name} ${skill.description}`.toLowerCase();
      const kwMatches = queryWords.filter((w) => skillKeywords.includes(w)).length;
      const kwScore = kwMatches / Math.max(queryWords.length, 1);

      // Embedding score (0 if not available)
      const embScore =
        queryEmbedding && skill.embedding
          ? Math.max(0, cosine(queryEmbedding, skill.embedding))
          : 0;

      // Combined: keyword is primary (60%), embedding is bonus (40%)
      const score = kwScore * 0.6 + embScore * 0.4;

      return { skill, score, kwMatches };
    });

    // Filter: must have at least 1 keyword match AND combined score above threshold.
    // Requiring kwMatches > 0 prevents embedding noise from activating irrelevant skills.
    const MIN_SCORE = 0.05;
    const relevant = scored
      .sort((a, b) => b.score - a.score)
      .slice(0, topK)
      .filter((s) => s.score >= MIN_SCORE && s.kwMatches > 0);

    if (relevant.length === 0) return null;

    const parts = relevant.map(({ skill }) =>
      `### Skill: ${skill.name}\n${skill.description ? `> ${skill.description}\n\n` : ''}${skill.content}`,
    );

    return `## Relevant Skills\n\n${parts.join('\n\n---\n\n')}`;
  } catch (err) {
    logger.warn({ err }, '[skills] failed to load skills');
    return null;
  }
}
