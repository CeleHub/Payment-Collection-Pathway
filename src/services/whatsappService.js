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
let currentQr = null;
let currentJid = null;

const MAX_LOGS = 50;
const memoryLogs = [];

function logEvent(level, message) {
  const timestamp = new Date().toLocaleTimeString('en-GB', { hour12: false });
  const entry = {
    timestamp,
    level,
    message
  };
  memoryLogs.unshift(entry);
  if (memoryLogs.length > MAX_LOGS) memoryLogs.pop();

  const icon = level === 'error' ? '❌' : level === 'warn' ? '⚠️' : '📱';
  console.log(`${icon} [WhatsApp ${timestamp}] ${message}`);

  // Persist to Neon DB / SQLite system_logs table
  try {
    const { dbService } = require('../db');
    if (dbService && dbService.addSystemLog) {
      dbService.addSystemLog('whatsapp', level, message).catch(() => {});
    }
  } catch (_) {}
}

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
      logEvent('info', 'Loading session from Cloud Neon PostgreSQL database...');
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
        currentQr = qr;
        logEvent('info', 'New QR Code generated. Scan to link WhatsApp.');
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
        currentQr = null;
        currentJid = sock.user?.id || 'Connected';
        logEvent('info', `Connected successfully as ${currentJid}`);
        console.log(`\n✅ [WhatsApp] Connected successfully! (JID: ${currentJid})`);
        if (isPostgres) {
          console.log('💾 [WhatsApp] Session saved to Neon PostgreSQL! Survives all Render redeployments and restarts.');
        }
        console.log('🚀 Ready to send automated donation receipts via WhatsApp.\n');
      }

      if (connection === 'close') {
        isConnected = false;
        isConnecting = false;
        currentJid = null;
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const shouldReconnect = statusCode !== DisconnectReason.loggedOut;

        logEvent('warn', `Connection closed (code: ${statusCode}). Reconnecting: ${shouldReconnect}`);
        console.log(`ℹ️  [WhatsApp] Connection closed (code: ${statusCode}). Reconnecting: ${shouldReconnect}`);
        if (shouldReconnect) {
          setTimeout(initWhatsAppBridge, 5000);
        } else {
          currentQr = null;
          logEvent('error', 'Logged out of WhatsApp. A new QR code will be generated on next connection.');
          console.log('⚠️  [WhatsApp] Logged out. Scan the new QR code when prompted to re-authenticate.');
        }
      }
    });

    return sock;
  } catch (err) {
    isConnecting = false;
    logEvent('error', `Failed to initialize QR Bridge: ${err.message}`);
    console.error('❌ [WhatsApp] Failed to initialize QR Bridge:', err.message);
    return null;
  }
}

let baileysQueue = Promise.resolve();

/**
 * Sends a WhatsApp message via Baileys (Queued sequentially for anti-spam rate pacing)
 */
async function sendBaileysMessage(rawPhone, messageText) {
  const task = async () => {
    return await executeBaileysSend(rawPhone, messageText);
  };
  const result = baileysQueue.then(task, task);
  baileysQueue = result.catch(() => {});
  return result;
}

async function executeBaileysSend(rawPhone, messageText) {
  if (!sock || !isConnected) {
    logEvent('warn', `Cannot send message to ${rawPhone}: QR bridge not connected yet.`);
    console.warn('⚠️  [WhatsApp] Cannot send message: WhatsApp QR bridge is not connected yet.');
    return {
      success: false,
      reason: 'WhatsApp not connected. Scan the QR code in terminal or /whatsapp.'
    };
  }

  // Format Nigerian or international numbers
  let phone = (rawPhone || '').replace(/[^0-9]/g, '');
  if (phone.startsWith('0') && phone.length === 11) {
    phone = '234' + phone.substring(1);
  } else if (phone.length === 10) {
    phone = '234' + phone;
  }

  const jid = `${phone}@s.whatsapp.net`;
  logEvent('info', `Dispatching message to +${phone}...`);

  try {
    // Send typing indicator for natural pacing (protects account from bot heuristics)
    try {
      await sock.sendPresenceUpdate('composing', jid);
      await new Promise(r => setTimeout(r, 1200));
      await sock.sendPresenceUpdate('paused', jid);
    } catch (_) {}

    const result = await sock.sendMessage(jid, { text: messageText });
    logEvent('info', `✅ Sent confirmation to +${phone} (Msg ID: ${result.key?.id})`);
    console.log(`✅ [WhatsApp:Baileys] Sent confirmation to +${phone} (Msg ID: ${result.key?.id})`);
    return {
      success: true,
      provider: 'baileys',
      messageId: result.key?.id
    };
  } catch (err) {
    logEvent('error', `❌ Error sending to +${phone}: ${err.message}`);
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

function getWhatsAppStatus() {
  return {
    connected: isConnected,
    isConnecting: isConnecting,
    userJid: currentJid,
    qr: currentQr,
    logs: memoryLogs
  };
}

async function getPersistentLogs({ limit = 100, offset = 0, search } = {}) {
  try {
    const { dbService } = require('../db');
    if (dbService && dbService.getSystemLogs) {
      return await dbService.getSystemLogs({ service: 'whatsapp', limit, offset, search });
    }
  } catch (_) {}
  return { total: memoryLogs.length, logs: memoryLogs };
}

module.exports = {
  initWhatsAppBridge,
  sendBaileysMessage,
  isWhatsAppReady,
  getWhatsAppStatus,
  getPersistentLogs
};

