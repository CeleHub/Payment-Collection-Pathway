const axios = require('axios');
const config = require('../config');

/**
 * WhatsApp Confirmation Service
 * Sends the personalized tribute magic link (/tribute/:ref) to the donor's WhatsApp number.
 */
async function sendWhatsAppConfirmation(donor, rawOptions = {}) {
  const options = (rawOptions && typeof rawOptions === 'object') ? rawOptions : {};
  let phone = donor.whatsapp_number;
  if (!phone) {
    console.log(`[Notifier:WhatsApp] Skipped: Donor ${donor.reference_code} provided no phone number.`);
    return { success: false, reason: 'No phone number provided' };
  }

  // Format Nigerian or international phone numbers to standard format without '+'
  // e.g., 08012345678 -> 2348012345678
  phone = phone.replace(/[^0-9]/g, '');
  if (phone.startsWith('0') && phone.length === 11) {
    phone = '234' + phone.substring(1);
  }

  const formattedAmount = `${config.bank.currencySymbol}${Number(donor.amount).toLocaleString()}`;
  const tributeUrl = `${config.baseUrl}/tribute/${donor.reference_code}`;

  let messageBody = '';
  if (options.isAdditional) {
    const additionalFormatted = options.additionalAmount 
      ? `${config.bank.currencySymbol}${Number(options.additionalAmount).toLocaleString()}`
      : 'funds';

    messageBody = 
`✅ *ADDITIONAL PAYMENT RECEIVED & MERGED*

Dear *${donor.first_name || donor.nickname || donor.sender_bank_name}*,

Thank you so much! We have received your additional transfer of *${additionalFormatted}*.

Your total confirmed contribution for *${config.honoreeName}* is now *${formattedAmount}*!

Your record on the live public tribute board has been updated.

🔗 *Tap the link below to review or update your tribute:*
${tributeUrl}

You can also view the live public tribute board:
${config.baseUrl}/dashboard

Thank you for your extraordinary kindness! ❤️`;
  } else {
    messageBody = 
`✅ *PAYMENT CONFIRMED*

Dear *${donor.first_name || donor.nickname || donor.sender_bank_name}*,

Thank you! We have successfully received and verified your transfer of *${formattedAmount}* for *${config.honoreeName}*.

🔗 *Tap the link below to add your Nickname, Remark, and Final Words to ${config.honoreeName}:*
${tributeUrl}

You can also view the live public tribute board:
${config.baseUrl}/dashboard

Thank you for your love and support! ❤️`;
  }

  // 1. Baileys WhatsApp QR Bridge
  const { sendBaileysMessage, isWhatsAppReady } = require('./whatsappService');
  if (isWhatsAppReady()) {
    console.log(`📱 [Notifier:WhatsApp] WhatsApp bridge is CONNECTED. Dispatching live message to +${phone}...`);
    return await sendBaileysMessage(phone, messageBody);
  } else {
    // Fallback when terminal QR hasn't been scanned yet
    const waDirectUrl = `https://wa.me/${phone}?text=${encodeURIComponent(messageBody)}`;
    console.warn(`⚠️  [Notifier:WhatsApp] WhatsApp QR bridge is NOT CONNECTED yet!`);
    console.warn(`👉 Open ${config.baseUrl}/whatsapp in your browser to scan the QR code and link your phone.`);
    console.warn(`👉 Manual WhatsApp link fallback: ${waDirectUrl}`);
    return { success: false, notConnected: true, simulated: true, directUrl: waDirectUrl };
  }
}

async function dispatchDonorConfirmation(donor, options = {}) {
  return await sendWhatsAppConfirmation(donor, options);
}

module.exports = {
  sendWhatsAppConfirmation,
  dispatchDonorConfirmation,
  dispatchAllConfirmations: dispatchDonorConfirmation
};
