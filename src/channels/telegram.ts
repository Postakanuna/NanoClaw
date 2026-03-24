/**
 * Telegram channel for NanoClaw.
 *
 * Uses grammy for long-polling. The bot token is read from the
 * TELEGRAM_BOT_TOKEN environment variable (set as a Replit secret).
 *
 * JID format: "tg:<chatId>"  (chatId is negative for groups)
 *
 * Supports:
 *   - Inbound text, photo, document, voice, audio, video, sticker
 *   - Media download to store/downloads/ (photos, documents ≤ 20 MB)
 *   - Outbound Markdown→Telegram HTML formatting
 *   - Long-message splitting at 4096 chars
 *
 * Self-registers via registerChannel() on module load.
 */
import fs from 'fs';
import https from 'https';
import path from 'path';

import { Bot, Context } from 'grammy';

import { logger } from '../logger.js';
import { Channel, NewMessage, OnChatMetadata, OnInboundMessage } from '../types.js';
import { registerChannel } from './registry.js';

const CHANNEL_NAME = 'telegram';
const MAX_MSG_CHARS = 4096;
const DOWNLOADS_DIR = path.resolve('store/downloads');
const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024; // 20 MB

// ============================================================================
// Helpers — JID
// ============================================================================

function jidFromChatId(chatId: number): string {
  return `tg:${chatId}`;
}

function chatIdFromJid(jid: string): number {
  return parseInt(jid.slice(3), 10);
}

// ============================================================================
// Helpers — Markdown → Telegram HTML
// ============================================================================

/**
 * Escape HTML special characters INSIDE text nodes.
 * Telegram HTML only allows <b> <i> <u> <s> <code> <pre> <a>.
 */
function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Convert a Markdown string to Telegram-compatible HTML.
 * Does NOT use a full MD parser — covers the common patterns Andy generates.
 */
export function mdToHtml(md: string): string {
  let out = '';
  const lines = md.split('\n');
  let inCodeBlock = false;
  let codeLang = '';
  let codeLines: string[] = [];

  const flushCode = () => {
    const inner = escHtml(codeLines.join('\n'));
    const tag = codeLang ? `<code class="language-${codeLang}">` : '<code>';
    out += `<pre>${tag}${inner}</code></pre>`;
    codeLines = [];
    codeLang = '';
  };

  for (const line of lines) {
    // Fenced code blocks
    const fence = line.match(/^```(\w*)$/);
    if (fence) {
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeLang = fence[1] ?? '';
      } else {
        inCodeBlock = false;
        flushCode();
      }
      continue;
    }
    if (inCodeBlock) {
      codeLines.push(line);
      continue;
    }

    // Process inline markdown on non-code lines
    let l = processInline(line);
    out += l + '\n';
  }

  // Unclosed code block
  if (inCodeBlock && codeLines.length > 0) flushCode();

  return out.trimEnd();
}

function processInline(line: string): string {
  // Handle headers: strip # prefix, make bold
  const header = line.match(/^(#{1,3})\s+(.+)$/);
  if (header) return `<b>${escHtml(header[2])}</b>`;

  // Process inline tokens: bold, italic, inline code, links
  // We do a simple state-machine pass char by char to avoid nested issues
  let out = '';
  let i = 0;

  while (i < line.length) {
    // Inline code: `...`
    if (line[i] === '`') {
      const end = line.indexOf('`', i + 1);
      if (end !== -1) {
        out += `<code>${escHtml(line.slice(i + 1, end))}</code>`;
        i = end + 1;
        continue;
      }
    }

    // Bold: **...**
    if (line.slice(i, i + 2) === '**') {
      const end = line.indexOf('**', i + 2);
      if (end !== -1) {
        out += `<b>${escHtml(line.slice(i + 2, end))}</b>`;
        i = end + 2;
        continue;
      }
    }

    // Italic: _..._  (not inside words — simple heuristic)
    if (line[i] === '_' && (i === 0 || /\s/.test(line[i - 1]))) {
      const end = line.indexOf('_', i + 1);
      if (end !== -1 && (end === line.length - 1 || /[\s.,!?)]/.test(line[end + 1]))) {
        out += `<i>${escHtml(line.slice(i + 1, end))}</i>`;
        i = end + 1;
        continue;
      }
    }

    // Link: [text](url)
    if (line[i] === '[') {
      const bracketEnd = line.indexOf(']', i + 1);
      if (bracketEnd !== -1 && line[bracketEnd + 1] === '(') {
        const parenEnd = line.indexOf(')', bracketEnd + 2);
        if (parenEnd !== -1) {
          const linkText = escHtml(line.slice(i + 1, bracketEnd));
          const url = line.slice(bracketEnd + 2, parenEnd);
          out += `<a href="${escHtml(url)}">${linkText}</a>`;
          i = parenEnd + 1;
          continue;
        }
      }
    }

    // Plain character
    out += escHtml(line[i]);
    i++;
  }

  return out;
}

/**
 * Split a long message at sensible boundaries (\n\n, then \n, then hard cut).
 */
function splitMessage(text: string, limit = MAX_MSG_CHARS): string[] {
  if (text.length <= limit) return [text];

  const parts: string[] = [];
  let remaining = text;

  while (remaining.length > limit) {
    let cut = remaining.lastIndexOf('\n\n', limit);
    if (cut < limit * 0.5) cut = remaining.lastIndexOf('\n', limit);
    if (cut < limit * 0.5) cut = limit;

    parts.push(remaining.slice(0, cut).trimEnd());
    remaining = remaining.slice(cut).trimStart();
  }

  if (remaining.length > 0) parts.push(remaining);
  return parts;
}

// ============================================================================
// Helpers — File download
// ============================================================================

function ensureDownloadsDir(): void {
  if (!fs.existsSync(DOWNLOADS_DIR)) {
    fs.mkdirSync(DOWNLOADS_DIR, { recursive: true });
  }
}

function httpsDownload(url: string, destPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(destPath);
    let received = 0;
    let aborted = false;

    https.get(url, (res) => {
      if (res.statusCode !== 200) {
        file.close();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      res.on('data', (chunk: Buffer) => {
        received += chunk.length;
        if (received > MAX_DOWNLOAD_BYTES && !aborted) {
          aborted = true;
          res.destroy();
          file.close();
          fs.unlink(destPath, () => {});
          reject(new Error('File too large (> 20 MB)'));
        }
      });
      res.pipe(file);
      file.on('finish', () => { file.close(); resolve(); });
      file.on('error', reject);
      res.on('error', reject);
    }).on('error', reject);
  });
}

async function downloadTelegramFile(
  bot: Bot,
  fileId: string,
  defaultExt: string,
): Promise<string | null> {
  try {
    const token = process.env.TELEGRAM_BOT_TOKEN!;
    const tgFile = await bot.api.getFile(fileId);
    if (!tgFile.file_path) return null;

    ensureDownloadsDir();
    const ext = path.extname(tgFile.file_path) || defaultExt;
    const filename = `${fileId}${ext}`;
    const destPath = path.join(DOWNLOADS_DIR, filename);

    if (fs.existsSync(destPath)) return destPath; // already cached

    const url = `https://api.telegram.org/file/bot${token}/${tgFile.file_path}`;
    await httpsDownload(url, destPath);
    logger.info({ fileId, destPath }, '[telegram] File downloaded');
    return destPath;
  } catch (err) {
    logger.warn({ fileId, err }, '[telegram] File download failed');
    return null;
  }
}

// ============================================================================
// TelegramChannel
// ============================================================================

class TelegramChannel implements Channel {
  readonly name = CHANNEL_NAME;

  private bot: Bot;
  private connected = false;
  private onMessage: OnInboundMessage;
  private onChatMetadata: OnChatMetadata;

  constructor(
    token: string,
    onMessage: OnInboundMessage,
    onChatMetadata: OnChatMetadata,
  ) {
    this.bot = new Bot(token);
    this.onMessage = onMessage;
    this.onChatMetadata = onChatMetadata;
  }

  async connect(): Promise<void> {
    this.bot.command('chatid', async (ctx: Context) => {
      const chatId = ctx.chat?.id;
      if (chatId !== undefined) {
        await ctx.reply(`Chat ID: tg:${chatId}`);
      }
    });

    this.bot.on('message', async (ctx: Context) => {
      const msg = ctx.message;
      if (!msg || !ctx.chat) return;

      const chatId = ctx.chat.id;
      const jid = jidFromChatId(chatId);
      const chatName =
        'title' in ctx.chat
          ? ctx.chat.title
          : [ctx.chat.first_name, ctx.chat.last_name].filter(Boolean).join(' ');
      const isGroup = ctx.chat.type === 'group' || ctx.chat.type === 'supergroup';
      const timestamp = new Date(msg.date * 1000).toISOString();

      this.onChatMetadata(jid, timestamp, chatName, CHANNEL_NAME, isGroup);

      const senderId = msg.from?.id ?? chatId;
      const senderName = [msg.from?.first_name, msg.from?.last_name]
        .filter(Boolean)
        .join(' ') || `user:${senderId}`;

      // ── Determine text content & media attachments ──────────────────────
      let text = msg.text ?? msg.caption ?? '';
      const attachmentNotes: string[] = [];

      // Photo — download the best quality version
      if (msg.photo && msg.photo.length > 0) {
        const best = msg.photo[msg.photo.length - 1];
        const localPath = await downloadTelegramFile(this.bot, best.file_id, '.jpg');
        if (localPath) {
          attachmentNotes.push(`[Photo saved: ${localPath}]`);
        } else {
          attachmentNotes.push('[Photo received — download failed]');
        }
      }

      // Document
      if (msg.document) {
        const ext = path.extname(msg.document.file_name ?? '') || '.bin';
        const localPath = await downloadTelegramFile(this.bot, msg.document.file_id, ext);
        const name = msg.document.file_name ?? msg.document.file_id;
        if (localPath) {
          attachmentNotes.push(`[Document saved: ${localPath} (${name})]`);
        } else {
          attachmentNotes.push(`[Document received: ${name} — download failed]`);
        }
      }

      // Voice / Audio
      if (msg.voice) {
        const localPath = await downloadTelegramFile(this.bot, msg.voice.file_id, '.ogg');
        if (localPath) {
          attachmentNotes.push(`[Voice message saved: ${localPath}]`);
        } else {
          attachmentNotes.push('[Voice message received — download failed]');
        }
      }

      if (msg.audio) {
        const ext = path.extname(msg.audio.file_name ?? '') || '.mp3';
        const localPath = await downloadTelegramFile(this.bot, msg.audio.file_id, ext);
        const name = msg.audio.file_name ?? msg.audio.title ?? 'audio';
        attachmentNotes.push(localPath
          ? `[Audio saved: ${localPath} (${name})]`
          : `[Audio received: ${name} — download failed]`);
      }

      // Video
      if (msg.video) {
        attachmentNotes.push('[Video received — too large to download automatically]');
      }

      // Sticker
      if (msg.sticker) {
        attachmentNotes.push(`[Sticker: ${msg.sticker.emoji ?? ''}]`);
      }

      // Append attachment notes to text
      if (attachmentNotes.length > 0) {
        text = [text, ...attachmentNotes].filter(Boolean).join('\n').trim();
      }

      if (!text) return; // nothing to send to agent

      const newMsg: NewMessage = {
        id: String(msg.message_id),
        chat_jid: jid,
        sender: `tg:${senderId}`,
        sender_name: senderName,
        content: text,
        timestamp,
        is_from_me: false,
        is_bot_message: msg.from?.is_bot ?? false,
      };

      logger.debug(
        { jid, sender: senderName, preview: text.slice(0, 80) },
        'Telegram message received',
      );

      this.onMessage(jid, newMsg);
    });

    // Start long-polling in the background
    this.bot.start({
      onStart: (info) => {
        logger.info(
          { username: info.username },
          'Telegram bot connected (long-polling)',
        );
        this.connected = true;
      },
    });

    // Give the bot a moment to confirm connection
    await new Promise<void>((resolve) => setTimeout(resolve, 1500));
  }

  async sendMessage(jid: string, text: string): Promise<void> {
    const chatId = chatIdFromJid(jid);
    const html = mdToHtml(text);
    const chunks = splitMessage(html);

    for (const chunk of chunks) {
      try {
        await this.bot.api.sendMessage(chatId, chunk, { parse_mode: 'HTML' });
      } catch (err) {
        // HTML parse failure → fallback to plain text
        logger.warn({ jid, err }, '[telegram] HTML send failed, retrying as plain text');
        try {
          const plain = text.slice(0, MAX_MSG_CHARS);
          await this.bot.api.sendMessage(chatId, plain);
        } catch (err2) {
          logger.error({ jid, err: err2 }, 'Telegram sendMessage failed');
        }
      }
    }
  }

  async setTyping(jid: string, isTyping: boolean): Promise<void> {
    if (!isTyping) return;
    const chatId = chatIdFromJid(jid);
    try {
      await this.bot.api.sendChatAction(chatId, 'typing');
    } catch {
      // Non-critical — ignore failures
    }
  }

  isConnected(): boolean {
    return this.connected;
  }

  ownsJid(jid: string): boolean {
    return jid.startsWith('tg:');
  }

  async disconnect(): Promise<void> {
    await this.bot.stop();
    this.connected = false;
    logger.info('Telegram bot disconnected');
  }
}

// Self-register: runs once when this module is imported
registerChannel(CHANNEL_NAME, ({ onMessage, onChatMetadata }) => {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    logger.debug('TELEGRAM_BOT_TOKEN not set — Telegram channel disabled');
    return null;
  }
  return new TelegramChannel(token, onMessage, onChatMetadata);
});
