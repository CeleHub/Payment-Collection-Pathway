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
      const param = match[1] ? match[1].trim() : '';

      if (param.startsWith('ref_')) {
        const refCode = param.replace('ref_', '');
        const donation = await dbService.getDonationByReference(refCode);
        if (donation) {
          return bot.sendMessage(
            chatId,
            `👋 Hello! We found your donation reference \`${refCode}\`.\n\n` +
            `Status: *${donation.status.toUpperCase()}*\n` +
            `Amount: *${config.bank.currencySymbol}${Number(donation.amount).toLocaleString()}*\n` +
            `We will notify you here as soon as your transfer is verified!`,
            { parse_mode: 'Markdown' }
          );
        }
      }

      bot.sendMessage(
        chatId,
        `👋 *Welcome to the Donation & Tribute Notification Bot*\n\n` +
        `This bot provides instant payment confirmations and admin verification controls for *${config.honoreeName}*.\n\n` +
        `*Commands:*\n` +
        `• /stats - View current total raised and contributor counts\n` +
        `• /pending - View pending bank transfers awaiting approval\n` +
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

    // Command: /pending
    bot.onText(/\/pending/, async (msg) => {
      try {
        const all = await dbService.getAllDonations(20);
        const pending = all.filter(d => d.status === 'pending');

        if (pending.length === 0) {
          return bot.sendMessage(msg.chat.id, '✅ There are no pending transfers right now. All caught up!');
        }

        bot.sendMessage(msg.chat.id, `⏳ *Pending Transfers (${pending.length}):*`, { parse_mode: 'Markdown' });

        for (const item of pending) {
          const formattedAmount = `${config.bank.currencySymbol}${Number(item.amount).toLocaleString()}`;
          const message = 
            `📋 *${item.reference_code}* | *${formattedAmount}*\n` +
            `• Bank Sender: *${item.sender_bank_name}*\n` +
            `• Nickname: ${item.nickname}\n` +
            `• Remark: ${item.remark || 'N/A'}`;

          const keyboard = {
            inline_keyboard: [
              [
                { text: '✅ Approve & Notify', callback_data: `verify:${item.reference_code}` },
                { text: '❌ Reject', callback_data: `reject:${item.reference_code}` }
              ]
            ]
          };

          await bot.sendMessage(msg.chat.id, message, {
            parse_mode: 'Markdown',
            reply_markup: keyboard
          });
        }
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
        
        dispatchAllConfirmations(result.record, bot);

        bot.sendMessage(
          msg.chat.id,
          `✅ *${ref} has been verified!*\n\nConfirmations dispatched to Email, Telegram & WhatsApp.`,
          { parse_mode: 'Markdown' }
        );
      } catch (err) {
        bot.sendMessage(msg.chat.id, `❌ Verification failed: ${err.message}`);
      }
    });

    // Handle Inline Button clicks
    bot.on('callback_query', async (query) => {
      const { data, message, id } = query;
      if (!data) return;

      const [action, ref] = data.split(':');

      if (action === 'verify') {
        try {
          const result = await dbService.verifyDonation(ref, 'Verified via Telegram Inline Button');
          if (!result.record) {
            return bot.answerCallbackQuery(id, { text: 'Record not found!', show_alert: true });
          }

          dispatchAllConfirmations(result.record, bot);

          await bot.editMessageText(
            `${message.text}\n\n✅ *STATUS: VERIFIED & CONFIRMED*\n` +
            `Emails, Telegram and WhatsApp notifications dispatched.`,
            {
              chat_id: message.chat.id,
              message_id: message.message_id,
              parse_mode: 'Markdown'
            }
          );

          bot.answerCallbackQuery(id, { text: `✅ ${ref} verified successfully! Notifications sent.` });
        } catch (err) {
          bot.answerCallbackQuery(id, { text: `Error: ${err.message}`, show_alert: true });
        }
      } else if (action === 'reject') {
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
        const parts = data.split(':');
        const directRef = parts[1];
        const targetRef = parts[2];

        try {
          const result = await dbService.reassignDirectDonation(directRef, targetRef);
          if (!result.success || !result.record) {
            return bot.answerCallbackQuery(id, { text: 'Record not found for re-assignment!', show_alert: true });
          }

          dispatchAllConfirmations(result.record, bot);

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
    console.log(`[Admin Bot Alert (Simulated)] New submission for ${donation.reference_code} (${donation.sender_bank_name} - ${config.bank.currencySymbol}${donation.amount})`);
    return;
  }

  const formattedAmount = `${config.bank.currencySymbol}${Number(donation.amount).toLocaleString()}`;
  const alertText = 
`🔔 *NEW DONATION PLEDGE SUBMITTED*

• *Ref Code:* \`${donation.reference_code}\`
• *Bank Sender Name:* *${donation.sender_bank_name}*
• *Nickname:* ${donation.nickname}
• *Amount:* *${formattedAmount}*
• *Remark:* ${donation.remark || 'None'}
• *Email:* ${donation.email || 'None'}
• *WhatsApp:* ${donation.whatsapp_number || 'None'}
${donation.final_words ? `• *Final words to ${config.honoreeName}:*\n_"${donation.final_words}"_\n` : ''}
💡 _Check your ${config.bank.name} app. When the transfer arrives, tap below to confirm:_`;

  const keyboard = {
    inline_keyboard: [
      [
        { text: '✅ Verify & Dispatch All Alerts', callback_data: `verify:${donation.reference_code}` },
        { text: '❌ Reject', callback_data: `reject:${donation.reference_code}` }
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
