const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

module.exports = {
  port: process.env.PORT || 3000,
  nodeEnv: process.env.NODE_ENV || 'development',
  baseUrl: process.env.BASE_URL || 'http://localhost:3000',
  dataDir: process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.resolve(__dirname, '..'),

  // Tribute / Honoree config
  honoreeName: process.env.HONOREE_NAME || 'Our Honoree',

  // Receiving Bank details (PalmPay or any bank)
  bank: {
    name: process.env.BANK_NAME || 'PalmPay',
    accountNumber: process.env.ACCOUNT_NUMBER || '8012345678',
    accountName: process.env.ACCOUNT_NAME || 'Donation Account',
    currencyCode: process.env.CURRENCY_CODE || 'NGN',
    currencySymbol: process.env.CURRENCY_SYMBOL || '₦'
  },

  // Telegram credentials
  telegram: {
    botToken: process.env.TELEGRAM_BOT_TOKEN || '',
    adminChatId: process.env.TELEGRAM_ADMIN_CHAT_ID || ''
  },

  // Email (SMTP / Nodemailer)
  email: {
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.EMAIL_FROM || 'Tribute Committee <noreply@example.com>'
  },

  // WhatsApp (Provider: 'baileys' for QR Code scan, or 'meta' for Cloud API)
  whatsapp: {
    provider: process.env.WHATSAPP_PROVIDER || 'baileys',
    token: process.env.WHATSAPP_TOKEN || '',
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
    customGatewayUrl: process.env.WHATSAPP_CUSTOM_GATEWAY_URL || ''
  },

  // Automated PalmPay Email Alert Ingestion (IMAP)
  imap: {
    enabled: process.env.IMAP_ENABLED === 'true',
    host: process.env.IMAP_HOST || 'imap.gmail.com',
    port: parseInt(process.env.IMAP_PORT || '993', 10),
    secure: process.env.IMAP_SECURE !== 'false',
    user: process.env.IMAP_USER || '',
    pass: process.env.IMAP_PASS || '',
    pollIntervalSeconds: parseInt(process.env.IMAP_POLL_INTERVAL || '20', 10)
  },

  webhookSecret: process.env.WEBHOOK_SECRET || 'palmpay-webhook-secret-key'
};

