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

  const anonNotice = donor.is_anonymous
    ? `\n🕵️ *Public Identity:* Set to *Anonymous User ${donor.anonymous_code || 'JAF-001'}* (Your real bank name is hidden from all public viewers).\n`
    : '';

  let messageBody = '';
  if (options.isAdditional) {
    const additionalFormatted = options.additionalAmount 
      ? `${config.bank.currencySymbol}${Number(options.additionalAmount).toLocaleString()}`
      : 'funds';

    messageBody = 
`✅ *ADDITIONAL PAYMENT RECEIVED & MERGED*

Dear *${donor.first_name || donor.nickname || donor.sender_bank_name}*,

Thank you so much! We have received your additional transfer of *${additionalFormatted}*.

Your total confirmed contribution towards the burial of our friend and brother *${config.honoreeName}* is now *${formattedAmount}*!${anonNotice}
Your donation is deeply appreciated, and God will reward you. Your record on the records table has been automatically updated.

🔗 *Tap the link below to review or update your preferred name, final words, and privacy:*
${tributeUrl}

⚠️ *SECURITY & PRIVACY NOTICE:*
Keep this personal tribute link strictly private. Do NOT share or forward it to anyone, as anyone with this link can view or edit your tribute details and privacy settings.

You can also view the records of other donor's and yours too:
${config.baseUrl}/dashboard

You are at liberty to donate more if you wish so and it will also be automatically updated on the records table.

_This is an automated message to confirm reception of your donation._`;
  } else {
    messageBody = 
`✅ *PAYMENT CONFIRMED*

Dear *${donor.first_name || donor.nickname || donor.sender_bank_name}*,

Thank you! We have successfully received and verified your transfer of *${formattedAmount}*.

Your donation towards the burial of our friend and brother *${config.honoreeName}* is deeply appreciated, and God will reward you.${anonNotice}
🔗 *Tap the link below to add your preferred name, final words, or adjust your privacy:*
${tributeUrl}

⚠️ *SECURITY & PRIVACY NOTICE:*
Keep this personal tribute link strictly private. Do NOT share or forward it to anyone, as anyone with this link can view or edit your tribute details and privacy settings.

You can also view the records of other donor's and yours too:
${config.baseUrl}/dashboard

You are at liberty to donate more if you wish so and it will also be automatically updated on the records table.

_This is an automated message to confirm reception of your donation._`;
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
