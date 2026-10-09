const axios = require('axios');
const config = require('../config');

/**
 * WhatsApp Confirmation Service
 * Sends the personalized tribute magic link (/tribute/:ref) to the donor's WhatsApp number.
 */
async function sendWhatsAppConfirmation(donor, options = {}) {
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

  // 1. Baileys Local QR Bridge (Method 2)
  if (config.whatsapp.provider === 'baileys') {
    const { sendBaileysMessage, isWhatsAppReady } = require('./whatsappService');
    if (isWhatsAppReady()) {
      return await sendBaileysMessage(phone, messageBody);
    } else {
      const waDirectUrl = `https://wa.me/${phone}?text=${encodeURIComponent(messageBody)}`;
      console.log(`[Notifier:WhatsApp (Simulated)] Baileys QR bridge waiting for scan. Fallback: ${waDirectUrl}`);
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
      console.log(`[Notifier:WhatsApp Cloud API] Sent to +${phone}. ID: ${response.data.messages?.[0]?.id}`);
      return { success: true, api: 'meta_cloud_api', messageId: response.data.messages?.[0]?.id };
    } catch (err) {
      console.error(`[Notifier:WhatsApp Cloud API] Error sending to +${phone}:`, err.response?.data || err.message);
      return { success: false, error: err.message };
    }
  }

  // 3. Fallback / Direct Link
  const waDirectUrl = `https://wa.me/${phone}?text=${encodeURIComponent(messageBody)}`;
  console.log(`[Notifier:WhatsApp (Simulated)] Direct link for +${phone}: ${waDirectUrl}`);
  return { success: true, simulated: true, directUrl: waDirectUrl };
}

async function dispatchDonorConfirmation(donor, options = {}) {
  return await sendWhatsAppConfirmation(donor, options);
}

module.exports = {
  sendWhatsAppConfirmation,
  dispatchDonorConfirmation,
  dispatchAllConfirmations: dispatchDonorConfirmation
};
