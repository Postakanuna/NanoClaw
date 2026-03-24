/**
 * Web Tools — Этап 4A
 *
 * web_search  — DuckDuckGo HTML search (no API key required)
 * fetch_url   — Fetch a URL and extract readable text content
 *
 * Both tools use only Node.js built-ins — no extra dependencies.
 */

import https from 'https';
import http from 'http';
import { URL } from 'url';
import { Tool } from '../types.js';
import { logger } from '../../logger.js';

const DEFAULT_UA =
  'Mozilla/5.0 (compatible; NanoClaw-Agent/1.0; +https://github.com/nanoclaw)';
const FETCH_TIMEOUT_MS = 20_000;
const MAX_BODY_BYTES = 400_000;  // 400 KB
const MAX_REDIRECT = 5;

// ============================================================================
// HTTP helpers
// ============================================================================

function httpGet(
  rawUrl: string,
  opts: { method?: 'GET' | 'POST'; body?: string; headers?: Record<string, string>; redirects?: number },
): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const redirectCount = opts.redirects ?? 0;
    if (redirectCount > MAX_REDIRECT) {
      reject(new Error('Too many redirects'));
      return;
    }

    const parsed = new URL(rawUrl);
    const lib = parsed.protocol === 'https:' ? https : http;
    const method = opts.method ?? 'GET';
    const bodyBuf = opts.body ? Buffer.from(opts.body, 'utf-8') : undefined;

    const req = lib.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method,
        headers: {
          'User-Agent': DEFAULT_UA,
          Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          ...(bodyBuf
            ? {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Content-Length': String(bodyBuf.length),
              }
            : {}),
          ...opts.headers,
        },
      },
      (res) => {
        // Follow redirects
        if (
          res.statusCode &&
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location
        ) {
          const nextUrl = res.headers.location.startsWith('http')
            ? res.headers.location
            : `${parsed.protocol}//${parsed.host}${res.headers.location}`;
          res.resume();
          resolve(
            httpGet(nextUrl, { ...opts, method: 'GET', body: undefined, redirects: redirectCount + 1 }),
          );
          return;
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;
        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_BODY_BYTES) { req.destroy(); return; }
          chunks.push(chunk);
        });
        res.on('end', () =>
          resolve({ statusCode: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf-8') }),
        );
        res.on('error', reject);
      },
    );

    req.setTimeout(FETCH_TIMEOUT_MS, () => { req.destroy(); reject(new Error('Timeout')); });
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

// ============================================================================
// HTML utilities
// ============================================================================

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, '/');
}

function stripHtml(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim(),
  );
}

// ============================================================================
// DuckDuckGo search
// ============================================================================

interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

async function duckduckgoSearch(query: string, maxResults: number): Promise<SearchResult[]> {
  const body = `q=${encodeURIComponent(query)}&b=&kl=us-en`;
  const { statusCode, body: html } = await httpGet('https://html.duckduckgo.com/html/', {
    method: 'POST',
    body,
  });

  if (statusCode !== 200 || html.length < 200) {
    throw new Error(`DuckDuckGo returned status ${statusCode}`);
  }

  const results: SearchResult[] = [];

  // Extract result blocks: each starts with class "result__body"
  const blockRe = /class="result__body">([\s\S]*?)(?=class="result__body"|<div class="nav-link")/g;
  let blockMatch: RegExpExecArray | null;

  while ((blockMatch = blockRe.exec(html)) !== null && results.length < maxResults) {
    const block = blockMatch[1];

    // Title + URL
    const titleMatch = /class="result__a"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!titleMatch) continue;
    const rawUrl = titleMatch[1];
    const title = stripHtml(titleMatch[2]);

    // Skip ads / sponsored results
    if (rawUrl.includes('duckduckgo.com/y.js') || rawUrl.startsWith('//duckduckgo')) continue;

    // Snippet
    const snippetMatch = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    const snippet = snippetMatch ? stripHtml(snippetMatch[1]) : '';

    // Decode DuckDuckGo redirect URLs
    let url = rawUrl;
    if (url.startsWith('//duckduckgo.com/l/?uddg=')) {
      url = decodeURIComponent(url.replace('//duckduckgo.com/l/?uddg=', ''));
    }
    try { url = new URL(url).href; } catch { /* keep as-is */ }

    if (title && url) results.push({ title, url, snippet });
  }

  return results;
}

// ============================================================================
// Tools
// ============================================================================

export const webSearchTool: Tool = {
  name: 'web_search',
  description:
    'Search the web using DuckDuckGo. Returns up to 5 results with title, URL, and snippet. No API key required.',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'The search query.',
      },
      max_results: {
        type: 'number',
        description: 'Maximum number of results to return (default: 5, max: 10).',
        default: 5,
        minimum: 1,
        maximum: 10,
      },
    },
    required: ['query'],
  },

  async execute(args): Promise<string> {
    const query = args.query as string;
    const maxResults = Math.min(Number(args.max_results ?? 5), 10);

    try {
      const results = await duckduckgoSearch(query, maxResults);
      if (results.length === 0) {
        return `No results found for: "${query}"`;
      }
      const lines = results.map(
        (r, i) => `${i + 1}. **${r.title}**\n   URL: ${r.url}\n   ${r.snippet}`,
      );
      return `Search results for "${query}":\n\n${lines.join('\n\n')}`;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn({ err, query }, '[web_search] failed');
      return `web_search failed: ${msg}. Try fetch_url with a specific URL instead.`;
    }
  },
};

export const fetchUrlTool: Tool = {
  name: 'fetch_url',
  description:
    'Fetch the content of a URL and return it as readable text. Strips HTML tags. Useful for reading web pages, docs, or API responses.',
  parameters: {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        description: 'The URL to fetch (http or https).',
      },
      max_chars: {
        type: 'number',
        description: 'Maximum characters to return (default: 6000, max: 15000).',
        default: 6000,
        minimum: 500,
        maximum: 15000,
      },
    },
    required: ['url'],
  },

  async execute(args): Promise<string> {
    const url = args.url as string;
    const maxChars = Math.min(Number(args.max_chars ?? 6000), 15000);

    // Basic URL validation
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return `Invalid URL: ${url}`;
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return `Unsupported protocol: ${parsed.protocol}. Only http/https allowed.`;
    }

    try {
      const { statusCode, body } = await httpGet(url, {});
      if (statusCode >= 400) {
        return `HTTP ${statusCode} error fetching ${url}`;
      }

      // Check if it looks like HTML
      const isHtml = body.trimStart().startsWith('<!') || body.includes('<html');
      const text = isHtml ? stripHtml(body) : body;
      const truncated = text.slice(0, maxChars);
      const suffix = text.length > maxChars ? `\n\n[... truncated — ${text.length - maxChars} more chars]` : '';
      return `Content from ${url} (HTTP ${statusCode}):\n\n${truncated}${suffix}`;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn({ err, url }, '[fetch_url] failed');
      return `fetch_url failed for ${url}: ${msg}`;
    }
  },
};
