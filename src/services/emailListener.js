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
 * Checks for credit alert emails from PalmPay (searches recent emails to ensure
 * none are missed even if already opened on mobile or laptop)
 */
async function checkUnreadPalmpayEmails() {
  if (isChecking || !imapClient || !imapClient.usable) return;
  isChecking = true;

  try {
    const lock = await imapClient.getMailboxLock('INBOX');

    try {
      // Look back only recent minutes (default: 60 mins) to catch new alerts without reprocessing historical emails
      const lookbackMinutes = config.imap.lookbackMinutes || 60;
      const searchSince = new Date(Date.now() - lookbackMinutes * 60 * 1000);
      const searchCriteria = { since: searchSince };
      const messages = await imapClient.search(searchCriteria, { uid: true });

      if (messages && messages.length > 0) {
        // Process newest messages first
        const orderedUids = messages.slice().reverse();
        for (const uid of orderedUids) {
          try {
            const messageData = await imapClient.fetchOne(String(uid), { source: true, envelope: true }, { uid: true });
            if (!messageData || !messageData.source) continue;

            const envelope = messageData.envelope || {};
            const emailDate = envelope.date ? new Date(envelope.date) : new Date();

            // Strict time filter: IMAP 'since' only checks date (not time).
            // This ensures we never re-read emails sent before our lookback window.
            if (emailDate < searchSince) {
              continue;
            }

            const subject = envelope.subject || '';
            const subjectLower = subject.toLowerCase();
            const fromAddr = envelope.from?.[0]?.address || '';
            const messageId = envelope.messageId || `palmpay_${uid}_${envelope.date?.getTime()}`;

            // 1. Skip if already processed in our database
            const alreadyProcessed = await dbService.isEmailProcessed(messageId);
            if (alreadyProcessed) continue;

            // 2. Reject outgoing / debit transfer receipts (money sent OUT of PalmPay)
            if (
              subjectLower.includes('transfer successful') ||
              subjectLower.includes('sent a transfer') ||
              subjectLower.includes('debit') ||
              subjectLower.includes('airtime') ||
              subjectLower.includes('bill')
            ) {
              continue;
            }

            // 3. Filter strictly for incoming PalmPay credit transfers (money received INTO account)
            const isPalmpayCredit = 
              subjectLower.includes('receive transfer') || 
              subjectLower.includes('credit') ||
              (fromAddr.toLowerCase().includes('palmpay') && (subjectLower.includes('receive') || subjectLower.includes('transfer')));

            if (!isPalmpayCredit) continue;

            console.log(`📬 [Email Listener] Found incoming PalmPay alert: "${subject}" from ${fromAddr}`);

            // Parse full email body (handles text & HTML)
            const parsedEmail = await simpleParser(messageData.source);
            const emailContent = `Subject: ${parsedEmail.subject}\n\n${parsedEmail.text || ''}\n\n${parsedEmail.html || ''}`;

            // Process via AlertMatcher regex
            const matchResult = await processBankAlert(emailContent);

            if (matchResult.matched) {
              console.log(`🎉 [Email Listener] Successfully auto-reconciled: ${matchResult.reference}!`);
              await dbService.markEmailProcessed(messageId);
              await dbService.addSystemLog('email-listener', 'info', `Auto-reconciled ${matchResult.reference} via PalmPay alert ("${subject}")`);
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
    try {
      await dbService.addSystemLog('email-listener', 'error', `IMAP check error: ${err.message}`);
    } catch (e) {}
  } finally {
    isChecking = false;
  }
}

module.exports = {
  startEmailListener
};

