/**
 * Telegram channel for NanoClaw.
 *
 * Uses grammy for long-polling. The bot token is read from the
 * TELEGRAM_BOT_TOKEN environment variable (set as a Replit secret).
 *
 * JID format: "tg:<chatId>"  (chatId is negative for groups)
 *
 * Self-registers via registerChannel() on module load.
 */
import { Bot, Context } from 'grammy';

import { logger } from '../logger.js';
import { Channel, NewMessage, OnChatMetadata, OnInboundMessage } from '../types.js';
import { registerChannel } from './registry.js';

const CHANNEL_NAME = 'telegram';

function jidFromChatId(chatId: number): string {
  return `tg:${chatId}`;
}

function chatIdFromJid(jid: string): number {
  return parseInt(jid.slice(3), 10);
}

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

    this.bot.on('message', (ctx: Context) => {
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

      const text = msg.text ?? msg.caption ?? '';
      if (!text) return;

      const senderId = msg.from?.id ?? chatId;
      const senderName = [msg.from?.first_name, msg.from?.last_name]
        .filter(Boolean)
        .join(' ') || `user:${senderId}`;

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
        { jid, sender: senderName, preview: text.slice(0, 60) },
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
    try {
      await this.bot.api.sendMessage(chatId, text);
    } catch (err) {
      logger.error({ jid, chatId, err }, 'Telegram sendMessage failed');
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
