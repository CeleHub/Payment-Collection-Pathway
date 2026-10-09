const axios = require('axios');
const EventEmitter = require('events');
const config = require('../config');
const { dbService } = require('../db');
const { dispatchAllConfirmations } = require('./notifier');

class SimpleTelegramBot extends EventEmitter {
  constructor(token) {
    super();
    this.token = token;
    this.baseUrl = `https://api.telegram.org/bot${token}`;
    this.textHandlers = [];
    this.offset = 0;
    this.polling = false;
  }

  async sendMessage(chatId, text, options = {}) {
    try {
      const res = await axios.post(`${this.baseUrl}/sendMessage`, {
        chat_id: chatId,
        text,
        parse_mode: options.parse_mode,
        reply_markup: options.reply_markup
      });
      return res.data?.result;
    } catch (err) {
      this.emit('error', err);
      throw err;
    }
  }

  async editMessageText(text, options = {}) {
    try {
      const res = await axios.post(`${this.baseUrl}/editMessageText`, {
        chat_id: options.chat_id,
        message_id: options.message_id,
        text,
        parse_mode: options.parse_mode,
        reply_markup: options.reply_markup
      });
      return res.data?.result;
    } catch (err) {
      this.emit('error', err);
      throw err;
    }
  }

  async answerCallbackQuery(id, options = {}) {
    try {
      const res = await axios.post(`${this.baseUrl}/answerCallbackQuery`, {
        callback_query_id: id,
        text: options.text,
        show_alert: options.show_alert
      });
      return res.data?.result;
    } catch (err) {
      this.emit('error', err);
      throw err;
    }
  }

  onText(regex, callback) {
    this.textHandlers.push({ regex, callback });
  }

  startPolling() {
    this.polling = true;
    this._poll();
  }

  async _poll() {
    if (!this.polling) return;
    try {
      const res = await axios.get(`${this.baseUrl}/getUpdates`, {
        params: { offset: this.offset, timeout: 20 },
        timeout: 25000
      });
      if (res.data && res.data.ok && Array.isArray(res.data.result)) {
        for (const update of res.data.result) {
          this.offset = update.update_id + 1;
          if (update.message && update.message.text) {
            const text = update.message.text;
            for (const handler of this.textHandlers) {
              const match = text.match(handler.regex);
              if (match) handler.callback(update.message, match);
            }
          }
          if (update.callback_query) {
            this.emit('callback_query', update.callback_query);
          }
        }
      }
    } catch (err) {
      // Silently retry polling without crashing
    }
    if (this.polling) {
      setTimeout(() => this._poll(), 2000);
    }
  }

  stopPolling() {
    this.polling = false;
  }
}

let bot = null;

// High-capacity Paginated Pending Viewer (handles hundreds of unverified records gracefully)
async function renderPendingPage(chatId, messageId = null, page = 1, searchQuery = '') {
  if (!bot) return;

  const all = await dbService.getAllDonations(300);
  let pending = all.filter(d => d.status === 'pending');

  if (searchQuery) {
    const q = searchQuery.toLowerCase().trim();
    pending = pending.filter(d => 
      (d.sender_bank_name && d.sender_bank_name.toLowerCase().includes(q)) ||
      (d.first_name && d.first_name.toLowerCase().includes(q)) ||
      (d.last_name && d.last_name.toLowerCase().includes(q)) ||
      (d.reference_code && d.reference_code.toLowerCase().includes(q)) ||
      (d.whatsapp_number && d.whatsapp_number.includes(q))
    );
  }

  if (pending.length === 0) {
    const text = searchQuery 
      ? `🔍 No pending pledges found matching "${searchQuery}".` 
      : `✅ There are no pending transfers right now. All caught up!`;
    if (messageId) {
      return bot.editMessageText(text, { chat_id: chatId, message_id: messageId });
    } else {
      return bot.sendMessage(chatId, text);
    }
  }

  const PAGE_SIZE = 5;
  const totalPages = Math.ceil(pending.length / PAGE_SIZE);
  const currentPage = Math.max(1, Math.min(page, totalPages));
  const startIndex = (currentPage - 1) * PAGE_SIZE;
  const pageItems = pending.slice(startIndex, startIndex + PAGE_SIZE);

  let text = `⏳ *PENDING UNVERIFIED TRANSFERS* (Total: ${pending.length})\n`;
  if (searchQuery) text += `🔎 Filter: "${searchQuery}"\n`;
  text += `📄 Page ${currentPage} of ${totalPages}\n\n`;

  pageItems.forEach((item, idx) => {
    const num = startIndex + idx + 1;
    const donorName = item.first_name ? `${item.first_name} ${item.last_name || ''}`.trim() : item.sender_bank_name;
    text += `${num}. *${item.reference_code}* — ${donorName}\n`;
    text += `   📱 WhatsApp: \`${item.whatsapp_number || 'N/A'}\`\n\n`;
  });

  text += `💡 _Tap a button below to verify, or search:_ \`/pending <name>\``;

  // Build inline keyboard
  const actionRow = pageItems.map((item, idx) => ({
    text: `✅ #${startIndex + idx + 1} (${item.reference_code})`,
    callback_data: `verify:${item.reference_code}`
  }));

  const inline_keyboard = [];
  for (let i = 0; i < actionRow.length; i += 2) {
    inline_keyboard.push(actionRow.slice(i, i + 2));
  }

  if (totalPages > 1) {
    const navRow = [];
    if (currentPage > 1) {
      navRow.push({ text: '⬅️ Prev', callback_data: `pending_page:${currentPage - 1}:${searchQuery}` });
    }
    navRow.push({ text: `Page ${currentPage}/${totalPages}`, callback_data: 'noop' });
    if (currentPage < totalPages) {
      navRow.push({ text: 'Next ➡️', callback_data: `pending_page:${currentPage + 1}:${searchQuery}` });
    }
    inline_keyboard.push(navRow);
  }

  if (messageId) {
    await bot.editMessageText(text, {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard }
    });
  } else {
    await bot.sendMessage(chatId, text, {
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard }
    });
  }
}

function initTelegramBot() {
  if (!config.telegram.botToken || config.telegram.botToken === 'your_telegram_bot_token') {
    console.log('ℹ️  [Telegram Bot] No valid TELEGRAM_BOT_TOKEN provided. Running in simulation mode.');
    return null;
  }

  try {
    bot = new SimpleTelegramBot(config.telegram.botToken);
    bot.startPolling();
    console.log('🤖 [Telegram Bot] Polling started successfully.');

    // Command: /start
    bot.onText(/\/start(.*)/, async (msg, match) => {
      const chatId = msg.chat.id;
      bot.sendMessage(
        chatId,
        `👋 *Welcome to the Donation & Tribute Notification Bot*\n\n` +
        `This bot provides instant payment confirmations and admin verification controls for *${config.honoreeName}*.\n\n` +
        `*Commands:*\n` +
        `• /stats - View current total raised and contributor counts\n` +
        `• /pending - View unverified pledges (with fast pagination)\n` +
        `• /pending <name> - Search pending pledges by donor name or phone\n` +
        `• /verify <REF> - Manually verify a donation reference`,
        { parse_mode: 'Markdown' }
      );
    });

    // Command: /stats
    bot.onText(/\/stats/, async (msg) => {
      try {
        const stats = await dbService.getSummaryStats();
        const total = `${config.bank.currencySymbol}${Number(stats.total_amount || 0).toLocaleString()}`;
        bot.sendMessage(
          msg.chat.id,
          `📊 *Donation Summary for ${config.honoreeName}*\n\n` +
          `• *Total Raised:* ${total}\n` +
          `• *Verified Donors:* ${stats.verified_count}\n` +
          `• *Pending Pledges:* ${stats.pending_count}\n\n` +
          `🔗 Public Board: ${config.baseUrl}/dashboard`,
          { parse_mode: 'Markdown' }
        );
      } catch (err) {
        bot.sendMessage(msg.chat.id, `❌ Error fetching stats: ${err.message}`);
      }
    });

    // Command: /pending or /pending <search query>
    bot.onText(/\/pending(?:\s+(.*))?/, async (msg, match) => {
      const query = match[1] ? match[1].trim() : '';
      try {
        await renderPendingPage(msg.chat.id, null, 1, query);
      } catch (err) {
        bot.sendMessage(msg.chat.id, `❌ Error: ${err.message}`);
      }
    });

    // Command: /verify <REF>
    bot.onText(/\/verify\s+([A-Za-z0-9-_]+)/, async (msg, match) => {
      const ref = match[1].trim();
      try {
        const result = await dbService.verifyDonation(ref, 'Verified via Admin Telegram Command');
        if (!result.record) {
          return bot.sendMessage(msg.chat.id, `❌ Donation reference \`${ref}\` not found.`, { parse_mode: 'Markdown' });
        }
        
        dispatchAllConfirmations(result.record);

        bot.sendMessage(
          msg.chat.id,
          `✅ *${ref} has been verified!*\n\nWhatsApp confirmation dispatched with tribute link.`,
          { parse_mode: 'Markdown' }
        );
      } catch (err) {
        bot.sendMessage(msg.chat.id, `❌ Verification failed: ${err.message}`);
      }
    });

    // Handle Inline Button clicks
    bot.on('callback_query', async (query) => {
      const { data, message, id } = query;
      if (!data || data === 'noop') {
        return bot.answerCallbackQuery(id);
      }

      const [action, param1, param2] = data.split(':');

      if (action === 'pending_page') {
        const page = parseInt(param1, 10) || 1;
        const searchQuery = param2 || '';
        try {
          await renderPendingPage(message.chat.id, message.message_id, page, searchQuery);
          bot.answerCallbackQuery(id);
        } catch (err) {
          bot.answerCallbackQuery(id, { text: `Error: ${err.message}`, show_alert: true });
        }
      } else if (action === 'verify') {
        const ref = param1;
        try {
          const result = await dbService.verifyDonation(ref, 'Verified via Telegram Inline Button');
          if (!result.record) {
            return bot.answerCallbackQuery(id, { text: 'Record not found!', show_alert: true });
          }

          dispatchAllConfirmations(result.record);

          await bot.editMessageText(
            `${message.text}\n\n✅ *STATUS: VERIFIED & CONFIRMED*\n` +
            `WhatsApp confirmation dispatched with personal tribute edit link.`,
            {
              chat_id: message.chat.id,
              message_id: message.message_id,
              parse_mode: 'Markdown'
            }
          );

          bot.answerCallbackQuery(id, { text: `✅ ${ref} verified successfully!` });
        } catch (err) {
          bot.answerCallbackQuery(id, { text: `Error: ${err.message}`, show_alert: true });
        }
      } else if (action === 'reject') {
        const ref = param1;
        try {
          await dbService.rejectDonation(ref);
          await bot.editMessageText(
            `${message.text}\n\n❌ *STATUS: REJECTED / DISMISSED*`,
            {
              chat_id: message.chat.id,
              message_id: message.message_id,
              parse_mode: 'Markdown'
            }
          );
          bot.answerCallbackQuery(id, { text: `Record ${ref} marked as rejected.` });
        } catch (err) {
          bot.answerCallbackQuery(id, { text: `Error: ${err.message}`, show_alert: true });
        }
      } else if (action === 'reassign') {
        const directRef = param1;
        const targetRef = param2;

        try {
          const result = await dbService.reassignDirectDonation(directRef, targetRef);
          if (!result.success || !result.record) {
            return bot.answerCallbackQuery(id, { text: 'Record not found for re-assignment!', show_alert: true });
          }

          dispatchAllConfirmations(result.record);

          await bot.editMessageText(
            `${message.text}\n\n✅ *STATUS: RE-ASSIGNED TO ${result.record.nickname || result.record.sender_bank_name} (${targetRef})*\n` +
            `WhatsApp confirmation link dispatched to donor's number.`,
            {
              chat_id: message.chat.id,
              message_id: message.message_id,
              parse_mode: 'Markdown'
            }
          );

          bot.answerCallbackQuery(id, { text: `✅ Re-assigned to ${result.record.nickname || targetRef}!` });
        } catch (err) {
          bot.answerCallbackQuery(id, { text: `Error: ${err.message}`, show_alert: true });
        }
      }
    });

    return bot;
  } catch (err) {
    console.error('❌ Failed to initialize Telegram Bot:', err.message);
    return null;
  }
}

async function notifyAdminNewPledge(donation) {
  if (!bot || !config.telegram.adminChatId) {
    console.log(`[Admin Bot Alert (Simulated)] New submission for ${donation.reference_code} (${donation.sender_bank_name})`);
    return;
  }

  const alertText = 
`🔔 *NEW DONATION PLEDGE SUBMITTED*

• *Ref Code:* \`${donation.reference_code}\`
• *Donor Name:* *${donation.sender_bank_name}*
• *WhatsApp:* ${donation.whatsapp_number || 'None'}
💡 _Check your ${config.bank.name} app. When the transfer arrives, tap below to confirm:_`;

  const keyboard = {
    inline_keyboard: [
      [
        { text: '✅ Verify & Send WhatsApp Link', callback_data: `verify:${donation.reference_code}` },
        { text: '❌ Dismiss', callback_data: `reject:${donation.reference_code}` }
      ]
    ]
  };

  try {
    await bot.sendMessage(config.telegram.adminChatId, alertText, {
      parse_mode: 'Markdown',
      reply_markup: keyboard
    });
    console.log(`[Admin Bot Alert] Notification sent to Admin (Chat ID: ${config.telegram.adminChatId})`);
  } catch (err) {
    console.error(`[Admin Bot Alert Error] Could not send to ${config.telegram.adminChatId}:`, err.message);
  }
}

function getBotInstance() {
  return bot;
}

module.exports = {
  initTelegramBot,
  notifyAdminNewPledge,
  getBotInstance
};
