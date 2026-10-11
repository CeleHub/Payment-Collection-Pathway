const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

module.exports = {
  port: process.env.PORT || 5050,
  nodeEnv: process.env.NODE_ENV || 'development',
  baseUrl: process.env.RENDER_EXTERNAL_URL || process.env.BASE_URL || `http://localhost:${process.env.PORT || 5050}`,
  dataDir: process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.resolve(__dirname, '..'),
  databaseUrl: process.env.DATABASE_URL || '',

  // Tribute / Honoree config
  honoreeName: process.env.HONOREE_NAME || 'Our Honoree',
  adminPin: process.env.ADMIN_PIN || '7788',

  // Receiving Bank details (PalmPay or any bank)
  bank: {
    name: process.env.BANK_NAME || 'PalmPay',
    accountNumber: process.env.ACCOUNT_NUMBER || '8012345678',
    accountName: process.env.ACCOUNT_NAME || 'Donation Account',
    currencyCode: process.env.CURRENCY_CODE || 'NGN',
    currencySymbol: process.env.CURRENCY_SYMBOL || '₦'
  },

  // Telegram credentials & alerts
  telegram: {
    botToken: process.env.TELEGRAM_BOT_TOKEN || '',
    adminChatId: process.env.TELEGRAM_ADMIN_CHAT_ID || '',
    pledgeGracePeriodMinutes: parseInt(process.env.PLEDGE_GRACE_PERIOD_MINUTES || '30', 10)
  },

  // WhatsApp Bridge (Zero-fee Baileys QR code)
  whatsapp: {
    provider: process.env.WHATSAPP_PROVIDER || 'baileys'
  },

  // Automated PalmPay Email Alert Ingestion (IMAP)
  imap: {
    enabled: process.env.IMAP_ENABLED === 'true',
    host: process.env.IMAP_HOST || 'imap.gmail.com',
    port: parseInt(process.env.IMAP_PORT || '993', 10),
    secure: process.env.IMAP_SECURE !== 'false',
    user: process.env.IMAP_USER || '',
    pass: process.env.IMAP_PASS || '',
    pollIntervalSeconds: parseInt(process.env.IMAP_POLL_INTERVAL || '20', 10),
    lookbackMinutes: parseInt(process.env.IMAP_LOOKBACK_MINUTES || '15', 10)
  },

  // Outbound Email (SMTP) & Admin 2FA Notifications
  email: {
    service: process.env.SMTP_SERVICE || 'gmail',
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: parseInt(process.env.SMTP_PORT || '465', 10),
    secure: process.env.SMTP_SECURE !== 'false',
    user: process.env.SMTP_USER || process.env.IMAP_USER || 'celestine4321@gmail.com',
    pass: process.env.SMTP_PASS || process.env.IMAP_PASS || '',
    adminEmail: process.env.ADMIN_EMAIL || 'okonzcelestine1@gmail.com'
  },

  webhookSecret: process.env.WEBHOOK_SECRET || 'palmpay-webhook-secret-key'
};

