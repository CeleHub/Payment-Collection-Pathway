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

    // Schedule periodic polling
    const intervalMs = (config.imap.pollIntervalSeconds || 20) * 1000;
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
 * Checks for credit alert emails from PalmPay (searches recent emails to ensure
 * none are missed even if already opened on mobile or laptop)
 */
async function checkUnreadPalmpayEmails() {
  if (isChecking || !imapClient || !imapClient.usable) return;
  isChecking = true;

  try {
    const lock = await imapClient.getMailboxLock('INBOX');

    try {
      // Look back 48 hours so we never miss an alert even if the user opened it
      const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000);
      const searchCriteria = { since: twoDaysAgo };
      const messages = await imapClient.search(searchCriteria, { uid: true });

      if (messages && messages.length > 0) {
        for (const uid of messages) {
          try {
            const messageData = await imapClient.fetchOne(uid, { source: true, envelope: true });
            if (!messageData || !messageData.source) continue;

            const envelope = messageData.envelope || {};
            const subject = envelope.subject || '';
            const fromAddr = envelope.from?.[0]?.address || '';
            const messageId = envelope.messageId || `palmpay_${uid}_${envelope.date?.getTime()}`;

            // 1. Skip if already processed in our database
            const alreadyProcessed = await dbService.isEmailProcessed(messageId);
            if (alreadyProcessed) continue;

            // 2. Filter for PalmPay alerts
            const isPalmpay = 
              fromAddr.toLowerCase().includes('palmpay') || 
              subject.toLowerCase().includes('palmpay') || 
              subject.toLowerCase().includes('receive transfer') ||
              subject.toLowerCase().includes('credit');

            if (!isPalmpay) continue;

            console.log(`📬 [Email Listener] Found PalmPay alert email: "${subject}" from ${fromAddr}`);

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

