const TelegramBot = require('node-telegram-bot-api');
const config = require('../config');
const { dbService } = require('../db');
const { dispatchAllConfirmations } = require('./notifier');

let bot = null;

function initTelegramBot() {
  if (!config.telegram.botToken) {
    console.log('ℹ️  [Telegram Bot] No TELEGRAM_BOT_TOKEN provided. Running in simulation mode.');
    return null;
  }

  try {
    bot = new TelegramBot(config.telegram.botToken, { polling: true });
    console.log('🤖 [Telegram Bot] Polling started successfully.');

    // Command: /start
    bot.onText(/\/start(.*)/, async (msg, match) => {
      const chatId = msg.chat.id;
      const param = match[1] ? match[1].trim() : '';

      // Check if donor started bot with a ref code e.g. /start ref_DON-4821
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
        
        // Dispatch notifications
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

    // Handle Inline Button clicks (Approve / Reject)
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

          // Trigger all 3 notifications
          dispatchAllConfirmations(result.record, bot);

          // Update the Telegram message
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
      }
    });

    bot.on('polling_error', (error) => {
      // Avoid spamming logs if token is placeholder
      if (error.code === 'EFATAL' || error.message.includes('401')) {
        console.warn('⚠️  [Telegram Bot] Polling authorization error. Please check your TELEGRAM_BOT_TOKEN.');
      } else {
        console.error('⚠️  [Telegram Bot Error]:', error.message);
      }
    });

    return bot;
  } catch (err) {
    console.error('❌ Failed to initialize Telegram Bot:', err.message);
    return null;
  }
}

/**
 * Send an Admin alert with 1-Click Verification buttons when a donor submits the form
 */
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

