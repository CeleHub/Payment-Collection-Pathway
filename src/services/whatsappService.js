const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const qrcode = require('qrcode-terminal');
const path = require('path');
const pino = require('pino');
const config = require('../config');
const { authStorage, isPostgres } = require('../db');
const { useDbAuthState } = require('./dbAuthState');

let sock = null;
let isConnected = false;
let isConnecting = false;

// Silence verbose internal logs from Baileys
const logger = pino({ level: 'silent' });

async function initWhatsAppBridge() {
  if (config.whatsapp.provider !== 'baileys') {
    return null;
  }

  if (isConnecting || isConnected) return sock;
  isConnecting = true;

  try {
    let state, saveCreds;

    if (isPostgres && authStorage) {
      console.log('🐘 [WhatsApp] Loading session from Cloud Neon PostgreSQL database...');
      const dbAuth = await useDbAuthState(authStorage);
      state = dbAuth.state;
      saveCreds = dbAuth.saveCreds;
    } else {
      const authFolder = path.resolve(config.dataDir, 'whatsapp_auth');
      const multiFile = await useMultiFileAuthState(authFolder);
      state = multiFile.state;
      saveCreds = multiFile.saveCreds;
    }

    sock = makeWASocket({
      auth: state,
      logger: logger,
      browser: ['DonationPathway', 'Chrome', '1.0.0']
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        console.log('\n======================================================');
        console.log('📱 WHATSAPP LINKING QR CODE (Method 2)');
        console.log('1. Open WhatsApp on your phone');
        console.log('2. Tap Settings (or 3 dots) ➔ Linked Devices ➔ Link a Device');
        console.log('3. Scan this QR code:');
        console.log('======================================================\n');
        qrcode.generate(qr, { small: true });
        console.log('======================================================\n');
      }

      if (connection === 'open') {
        isConnected = true;
        isConnecting = false;
        const userJid = sock.user?.id || 'Connected';
        console.log(`\n✅ [WhatsApp] Connected successfully! (JID: ${userJid})`);
        if (isPostgres) {
          console.log('💾 [WhatsApp] Session saved to Neon PostgreSQL! Survives all Render redeployments and restarts.');
        }
        console.log('🚀 Ready to send automated donation receipts via WhatsApp.\n');
      }

      if (connection === 'close') {
        isConnected = false;
        isConnecting = false;
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const shouldReconnect = statusCode !== DisconnectReason.loggedOut;

        console.log(`ℹ️  [WhatsApp] Connection closed (code: ${statusCode}). Reconnecting: ${shouldReconnect}`);
        if (shouldReconnect) {
          setTimeout(initWhatsAppBridge, 5000);
        } else {
          console.log('⚠️  [WhatsApp] Logged out. Scan the new QR code when prompted to re-authenticate.');
        }
      }
    });

    return sock;
  } catch (err) {
    isConnecting = false;
    console.error('❌ [WhatsApp] Failed to initialize QR Bridge:', err.message);
    return null;
  }
}

/**
 * Sends a WhatsApp message via Baileys
 */
async function sendBaileysMessage(rawPhone, messageText) {
  if (!sock || !isConnected) {
    console.warn('⚠️  [WhatsApp] Cannot send message: WhatsApp QR bridge is not connected yet.');
    return {
      success: false,
      reason: 'WhatsApp not connected. Scan the QR code in terminal.'
    };
  }

  // Format Nigerian or international numbers
  let phone = rawPhone.replace(/[^0-9]/g, '');
  if (phone.startsWith('0') && phone.length === 11) {
    phone = '234' + phone.substring(1);
  }

  const jid = `${phone}@s.whatsapp.net`;

  try {
    // Send typing indicator for natural pacing (protects account from bot heuristics)
    try {
      await sock.sendPresenceUpdate('composing', jid);
      await new Promise(r => setTimeout(r, 1200));
      await sock.sendPresenceUpdate('paused', jid);
    } catch (_) {}

    const result = await sock.sendMessage(jid, { text: messageText });
    console.log(`✅ [WhatsApp:Baileys] Sent confirmation to +${phone} (Msg ID: ${result.key?.id})`);
    return {
      success: true,
      provider: 'baileys',
      messageId: result.key?.id
    };
  } catch (err) {
    console.error(`❌ [WhatsApp:Baileys] Error sending to +${phone}:`, err.message);
    return {
      success: false,
      error: err.message
    };
  }
}

function isWhatsAppReady() {
  return isConnected;
}

module.exports = {
  initWhatsAppBridge,
  sendBaileysMessage,
  isWhatsAppReady
};

