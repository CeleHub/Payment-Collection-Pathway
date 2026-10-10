const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const config = require('../config');
const { processBankAlert } = require('./alertMatcher');

let imapClient = null;
let pollTimer = null;
let isChecking = false;

/**
 * Initializes and starts the background IMAP email listener
 */
async function startEmailListener() {
  if (!config.imap.enabled) {
    console.log('ℹ️  [Email Listener] Automated PalmPay Email Ingestion is disabled (IMAP_ENABLED=false).');
    return null;
  }

  if (!config.imap.user || !config.imap.pass) {
    console.warn('⚠️  [Email Listener] IMAP_ENABLED is true, but IMAP_USER or IMAP_PASS is missing in .env.');
    return null;
  }

  console.log(`📬 [Email Listener] Connecting to IMAP server ${config.imap.host}:${config.imap.port} (${config.imap.user})...`);

  try {
    imapClient = new ImapFlow({
      host: config.imap.host,
      port: config.imap.port,
      secure: config.imap.secure,
      auth: {
        user: config.imap.user,
        pass: config.imap.pass
      },
      logger: false
    });

    await imapClient.connect();
    console.log('✅ [Email Listener] Connected to mailbox! Watching for PalmPay credit alert emails...');

    // Perform initial check
    await checkUnreadPalmpayEmails();

    // Schedule periodic polling (defaults to 5s for near-instant reception)
    const intervalMs = (config.imap.pollIntervalSeconds || 5) * 1000;
    pollTimer = setInterval(checkUnreadPalmpayEmails, intervalMs);

    imapClient.on('error', (err) => {
      console.error('⚠️  [Email Listener] IMAP connection error:', err.message);
    });

    imapClient.on('close', () => {
      console.log('ℹ️  [Email Listener] IMAP connection closed. Reconnecting in 15s...');
      clearInterval(pollTimer);
      setTimeout(startEmailListener, 15000);
    });

    return imapClient;

  } catch (err) {
    console.error('❌ [Email Listener] Failed to connect to IMAP:', err.message);
    console.log('ℹ️  Retrying IMAP connection in 30s...');
    setTimeout(startEmailListener, 30000);
    return null;
  }
}

const { dbService } = require('../db');

/**
 * Checks for credit alert emails from PalmPay with ultra-fast two-stage fetching:
 * Stage 1: Search unread or recent envelopes (5ms lightweight header check)
 * Stage 2: Download full body ONLY if the email is confirmed to be an incoming PalmPay alert
 */
async function checkUnreadPalmpayEmails() {
  if (isChecking || !imapClient || !imapClient.usable) return;
  isChecking = true;

  try {
    const lock = await imapClient.getMailboxLock('INBOX');

    try {
      // 1. Search unread (unseen) messages first for instant response
      let messages = await imapClient.search({ seen: false }, { uid: true });
      
      // Fallback: If no unread, search messages from the last lookback window (default 15 mins)
      if (!messages || messages.length === 0) {
        const lookbackMinutes = config.imap.lookbackMinutes || 15;
        const searchSince = new Date(Date.now() - lookbackMinutes * 60 * 1000);
        messages = await imapClient.search({ since: searchSince }, { uid: true });
      }

      if (messages && messages.length > 0) {
        // Inspect only the latest 10 messages max to prevent looping over hundreds of past emails
        const recentUids = messages.slice(-10).reverse();
        for (const uid of recentUids) {
          try {
            // STAGE 1: Ultra-fast envelope fetch (downloads only headers, ~5ms)
            const meta = await imapClient.fetchOne(String(uid), { envelope: true }, { uid: true });
            if (!meta || !meta.envelope) continue;

            const envelope = meta.envelope;
            const subject = envelope.subject || '';
            const subjectLower = subject.toLowerCase();
            const fromAddr = envelope.from?.[0]?.address || '';
            const messageId = envelope.messageId || `palmpay_${uid}_${envelope.date?.getTime()}`;

            // Quick skip if already processed in database
            const alreadyProcessed = await dbService.isEmailProcessed(messageId);
            if (alreadyProcessed) continue;

            // Reject outgoing transfers / debits / airtime
            if (
              subjectLower.includes('transfer successful') ||
              subjectLower.includes('sent a transfer') ||
              subjectLower.includes('debit') ||
              subjectLower.includes('airtime') ||
              subjectLower.includes('bill')
            ) {
              continue;
            }

            // Check if this is an incoming PalmPay credit alert
            const isPalmpayCredit = 
              subjectLower.includes('receive transfer') || 
              subjectLower.includes('credit') ||
              (fromAddr.toLowerCase().includes('palmpay') && (subjectLower.includes('receive') || subjectLower.includes('transfer')));

            if (!isPalmpayCredit) continue;

            // STAGE 2: Download full body ONLY for confirmed PalmPay credit alerts
            const messageData = await imapClient.fetchOne(String(uid), { source: true }, { uid: true });
            if (!messageData || !messageData.source) continue;

            console.log(`📬 [Email Listener] Found incoming PalmPay alert: "${subject}" from ${fromAddr}`);

            // Parse full email body (handles text & HTML)
            const parsedEmail = await simpleParser(messageData.source);
            const emailContent = `Subject: ${parsedEmail.subject}\n\n${parsedEmail.text || ''}\n\n${parsedEmail.html || ''}`;

            // Process via AlertMatcher regex
            const matchResult = await processBankAlert(emailContent);

            if (matchResult.matched) {
              console.log(`🎉 [Email Listener] Successfully auto-reconciled: ${matchResult.reference}!`);
              await dbService.markEmailProcessed(messageId);
              await imapClient.messageFlagsAdd({ uid }, ['\\Seen']);
            }

          } catch (msgErr) {
            console.error(`[Email Listener] Error processing email UID ${uid}:`, msgErr.message);
          }
        }
      }
    } finally {
      lock.release();
    }

  } catch (err) {
    console.error('[Email Listener] Error checking emails:', err.message);
  } finally {
    isChecking = false;
  }
}

module.exports = {
  startEmailListener
};

