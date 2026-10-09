const nodemailer = require('nodemailer');
const axios = require('axios');
const config = require('../config');

// Initialize Nodemailer Transport
let mailTransporter = null;
if (config.email.user && config.email.pass) {
  mailTransporter = nodemailer.createTransport({
    host: config.email.host,
    port: config.email.port,
    secure: config.email.secure,
    auth: {
      user: config.email.user,
      pass: config.email.pass
    }
  });
}

/**
 * 1. Email Notification Service
 */
async function sendEmailConfirmation(donor) {
  if (!donor.email) {
    console.log(`[Notifier:Email] Skipped: Donor ${donor.reference_code} provided no email.`);
    return { success: false, reason: 'No email provided' };
  }

  const subject = `Payment Confirmed: Your Donation for ${config.honoreeName} [${donor.reference_code}]`;
  const formattedAmount = `${config.bank.currencySymbol}${Number(donor.amount).toLocaleString()}`;
  const dashboardUrl = `${config.baseUrl}/dashboard`;

  const htmlContent = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f7f9fc; margin: 0; padding: 20px; }
        .container { max-width: 600px; margin: 0 auto; background: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 15px rgba(0,0,0,0.06); }
        .header { background: linear-gradient(135deg, #0f62fe 0%, #0043ce 100%); color: #ffffff; padding: 32px 24px; text-align: center; }
        .header h1 { margin: 0; font-size: 24px; font-weight: 700; }
        .header p { margin: 8px 0 0; opacity: 0.9; font-size: 15px; }
        .content { padding: 32px 24px; color: #21272a; line-height: 1.6; }
        .badge-verified { display: inline-block; background: #defbe6; color: #0e6027; padding: 6px 14px; border-radius: 20px; font-weight: 600; font-size: 13px; margin-bottom: 20px; }
        .details-box { background: #f2f4f8; border-radius: 8px; padding: 20px; margin: 20px 0; }
        .details-row { display: flex; justify-content: space-between; margin-bottom: 10px; font-size: 14px; }
        .details-label { color: #697077; font-weight: 500; }
        .details-value { font-weight: 600; color: #121619; text-align: right; }
        .tribute-box { border-left: 4px solid #0f62fe; background: #edf5ff; padding: 16px 20px; border-radius: 0 8px 8px 0; margin: 25px 0; font-style: italic; }
        .cta-btn { display: inline-block; background: #0f62fe; color: #ffffff !important; text-decoration: none; padding: 12px 28px; border-radius: 8px; font-weight: 600; font-size: 15px; margin-top: 15px; }
        .footer { background: #f2f4f8; padding: 20px; text-align: center; font-size: 12px; color: #878d96; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="header">
          <h1>Payment Confirmed</h1>
          <p>Tribute and Donation for ${config.honoreeName}</p>
        </div>
        <div class="content">
          <div style="text-align: center;">
            <span class="badge-verified">✓ Bank Transfer Verified</span>
          </div>
          <p>Dear <strong>${donor.nickname || donor.sender_bank_name}</strong>,</p>
          <p>Thank you so much! We have successfully received and verified your transfer of <strong>${formattedAmount}</strong>.</p>
          
          <div class="details-box">
            <div class="details-row">
              <span class="details-label">Reference Code:</span>
              <span class="details-value">${donor.reference_code}</span>
            </div>
            <div class="details-row">
              <span class="details-label">Bank Sender Name:</span>
              <span class="details-value">${donor.sender_bank_name}</span>
            </div>
            <div class="details-row">
              <span class="details-label">Amount:</span>
              <span class="details-value">${formattedAmount}</span>
            </div>
            ${donor.remark ? `
            <div class="details-row">
              <span class="details-label">Transfer Remark:</span>
              <span class="details-value">${donor.remark}</span>
            </div>` : ''}
          </div>

          ${donor.final_words ? `
          <p style="margin-bottom: 6px; font-weight: 600;">Your Tribute & Final Words to ${config.honoreeName}:</p>
          <div class="tribute-box">
            "${donor.final_words}"
          </div>` : ''}

          <p>Your tribute has now been published on the live public tribute board.</p>
          
          <div style="text-align: center; margin: 25px 0;">
            <a href="${dashboardUrl}" class="cta-btn" target="_blank">View Live Tribute Board</a>
          </div>
        </div>
        <div class="footer">
          This is an automated confirmation receipt. For any questions, contact the memorial committee.
        </div>
      </div>
    </body>
    </html>
  `;

  if (!mailTransporter) {
    console.log(`[Notifier:Email (Simulated)] Email to ${donor.email}: Subject "${subject}"`);
    return { success: true, simulated: true };
  }

  try {
    const info = await mailTransporter.sendMail({
      from: config.email.from,
      to: donor.email,
      subject: subject,
      html: htmlContent
    });
    console.log(`[Notifier:Email] Sent to ${donor.email} (MsgID: ${info.messageId})`);
    return { success: true, messageId: info.messageId };
  } catch (err) {
    console.error(`[Notifier:Email] Error sending to ${donor.email}:`, err.message);
    return { success: false, error: err.message };
  }
}

/**
 * 2. Telegram Notification Service
 */
async function sendTelegramConfirmation(donor, telegramBotInstance) {
  if (!donor.telegram_id && !donor.whatsapp_number) {
    console.log(`[Notifier:Telegram] Skipped: Donor ${donor.reference_code} provided no Telegram handle.`);
    return { success: false, reason: 'No telegram ID provided' };
  }

  const formattedAmount = `${config.bank.currencySymbol}${Number(donor.amount).toLocaleString()}`;
  const messageText = 
`✅ *PAYMENT CONFIRMED*

Dear *${donor.nickname || donor.sender_bank_name}*,

Your bank transfer of *${formattedAmount}* for *${config.honoreeName}* has been successfully received and verified!

📋 *Receipt Summary:*
• *Reference:* \`${donor.reference_code}\`
• *Bank Sender Name:* ${donor.sender_bank_name}
• *Amount:* ${formattedAmount}
${donor.remark ? `• *Remark:* ${donor.remark}\n` : ''}${donor.final_words ? `• *Final words to ${config.honoreeName}:*\n_"${donor.final_words}"_\n` : ''}
🔗 *Live Tribute Board:*
${config.baseUrl}/dashboard

Thank you for your generous heart and kind words! ❤️`;

  if (!telegramBotInstance || !config.telegram.botToken) {
    console.log(`[Notifier:Telegram (Simulated)] To: ${donor.telegram_id || 'Donor'}\n${messageText}`);
    return { success: true, simulated: true };
  }

  try {
    // If donor provided a numeric Telegram chat ID
    if (donor.telegram_id && /^-?\d+$/.test(donor.telegram_id)) {
      await telegramBotInstance.sendMessage(donor.telegram_id, messageText, { parse_mode: 'Markdown' });
      console.log(`[Notifier:Telegram] Sent directly to chat ID ${donor.telegram_id}`);
      return { success: true };
    } else {
      console.log(`[Notifier:Telegram] Donor provided username @${donor.telegram_id}. (Direct DM requires user to click /start first)`);
      return { success: true, note: 'Username recorded; user can retrieve via bot /start' };
    }
  } catch (err) {
    console.error(`[Notifier:Telegram] Error sending to ${donor.telegram_id}:`, err.message);
    return { success: false, error: err.message };
  }
}

/**
 * 3. WhatsApp Notification Service
 * Supports Meta Cloud API, Custom Gateway (Baileys/Green API), and fallback direct link
 */
async function sendWhatsAppConfirmation(donor) {
  let phone = donor.whatsapp_number;
  if (!phone) {
    console.log(`[Notifier:WhatsApp] Skipped: Donor ${donor.reference_code} provided no phone/WhatsApp number.`);
    return { success: false, reason: 'No phone number provided' };
  }

  // Format Nigerian or international phone numbers to standard E.164 without '+'
  // e.g., 08012345678 -> 2348012345678
  phone = phone.replace(/[^0-9]/g, '');
  if (phone.startsWith('0') && phone.length === 11) {
    phone = '234' + phone.substring(1);
  }

  const formattedAmount = `${config.bank.currencySymbol}${Number(donor.amount).toLocaleString()}`;
  const tributeUrl = `${config.baseUrl}/tribute/${donor.reference_code}`;
  const messageBody = 
`✅ *PAYMENT CONFIRMED*

Dear *${donor.first_name || donor.nickname || donor.sender_bank_name}*,

Thank you! We have successfully received and verified your transfer of *${formattedAmount}* for *${config.honoreeName}*.

🔗 *Tap the link below to add your Nickname, Remark, and Final Words to ${config.honoreeName}:*
${tributeUrl}

You can also view the live public tribute board:
${config.baseUrl}/dashboard

Thank you for your love and support! ❤️`;

  // 1. Baileys Local QR Bridge (Method 2)
  if (config.whatsapp.provider === 'baileys') {
    const { sendBaileysMessage, isWhatsAppReady } = require('./whatsappService');
    if (isWhatsAppReady()) {
      return await sendBaileysMessage(phone, messageBody);
    } else {
      const waDirectUrl = `https://wa.me/${phone}?text=${encodeURIComponent(messageBody)}`;
      console.log(`[Notifier:WhatsApp (Simulated)] Baileys QR bridge is waiting for scan.`);
      console.log(`Direct fallback link: ${waDirectUrl}`);
      return { success: true, simulated: true, directUrl: waDirectUrl };
    }
  }

  // 2. Meta WhatsApp Cloud API (Method 1)
  if (config.whatsapp.token && config.whatsapp.phoneNumberId) {
    try {
      const url = `https://graph.facebook.com/v19.0/${config.whatsapp.phoneNumberId}/messages`;
      const response = await axios.post(
        url,
        {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: phone,
          type: 'text',
          text: { preview_url: true, body: messageBody }
        },
        {
          headers: {
            Authorization: `Bearer ${config.whatsapp.token}`,
            'Content-Type': 'application/json'
          }
        }
      );
      console.log(`[Notifier:WhatsApp Cloud API] Message sent to +${phone}. ID: ${response.data.messages?.[0]?.id}`);
      return { success: true, api: 'meta_cloud_api', messageId: response.data.messages?.[0]?.id };
    } catch (err) {
      console.error(`[Notifier:WhatsApp Cloud API] Error sending to +${phone}:`, err.response?.data || err.message);
      return { success: false, error: err.message };
    }
  }

  // 2. Custom Webhook / Gateway (e.g. Baileys, Evolution API, Green API)
  if (config.whatsapp.customGatewayUrl) {
    try {
      await axios.post(config.whatsapp.customGatewayUrl, {
        phone: phone,
        message: messageBody
      });
      console.log(`[Notifier:WhatsApp Custom Gateway] Message forwarded to +${phone}`);
      return { success: true, api: 'custom_gateway' };
    } catch (err) {
      console.error(`[Notifier:WhatsApp Custom Gateway] Failed:`, err.message);
      return { success: false, error: err.message };
    }
  }

  // 3. Fallback / Simulation
  const waDirectUrl = `https://wa.me/${phone}?text=${encodeURIComponent(messageBody)}`;
  console.log(`[Notifier:WhatsApp (Simulated)] Message generated for +${phone}:`);
  console.log(`Direct wa.me link: ${waDirectUrl}`);
  return { success: true, simulated: true, directUrl: waDirectUrl };
}

/**
 * Single-Channel Dispatcher: Sends confirmation ONLY to the donor's chosen contact method
 * (WhatsApp, Telegram, or Email) to prevent system overload and stay lightweight.
 */
async function dispatchDonorConfirmation(donor, telegramBotInstance) {
  const channel = (donor.preferred_channel || '').toLowerCase();
  console.log(`\n🚀 [Dispatcher] Sending confirmation via [${channel.toUpperCase() || 'AUTO'}] for Donor ${donor.reference_code} (${donor.nickname || donor.sender_bank_name})...`);

  let result = null;

  if (channel === 'whatsapp' || (!channel && donor.whatsapp_number)) {
    result = { channel: 'whatsapp', ...(await sendWhatsAppConfirmation(donor)) };
  } else if (channel === 'telegram' || (!channel && donor.telegram_id)) {
    result = { channel: 'telegram', ...(await sendTelegramConfirmation(donor, telegramBotInstance)) };
  } else if (channel === 'email' || (!channel && donor.email)) {
    result = { channel: 'email', ...(await sendEmailConfirmation(donor)) };
  } else {
    console.log(`[Dispatcher] No contact info available for ${donor.reference_code}`);
    result = { success: false, reason: 'No contact info provided' };
  }

  return result;
}

// Alias for backwards compatibility with existing calls
const dispatchAllConfirmations = dispatchDonorConfirmation;

module.exports = {
  sendEmailConfirmation,
  sendTelegramConfirmation,
  sendWhatsAppConfirmation,
  dispatchDonorConfirmation,
  dispatchAllConfirmations
};

