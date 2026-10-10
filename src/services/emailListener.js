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
 * Stage 1: Bulk stream envelopes for all messages in the 60-minute window (lightweight headers only)
 * Stage 2: Download full body on-demand ONLY if the email is confirmed to be an unprocessed PalmPay alert
 */
async function checkUnreadPalmpayEmails() {
  if (isChecking || !imapClient || !imapClient.usable) return;
  isChecking = true;

  try {
    const lock = await imapClient.getMailboxLock('INBOX');

    try {
      // 1. Search for unread messages first (immediate priority)
      const unreadUids = (await imapClient.search({ seen: false }, { uid: true })) || [];

      // 2. Search for any messages within the lookback window (default 60 mins)
      const lookbackMinutes = config.imap.lookbackMinutes || 60;
      const cutoffTime = new Date(Date.now() - lookbackMinutes * 60 * 1000);
      const sinceUids = (await imapClient.search({ since: cutoffTime }, { uid: true })) || [];

      // Combine and deduplicate UIDs, ordered NEWEST first so recent transfers process immediately
      const allUids = Array.from(new Set([...unreadUids, ...sinceUids].map(Number))).sort((a, b) => b - a);

      if (allUids.length === 0) {
        return;
      }

      for (const uid of allUids) {
        try {
          // STAGE 1: Ultra-fast envelope fetch (downloads only headers, ~5ms)
          const meta = await imapClient.fetchOne(String(uid), { envelope: true }, { uid: true });
          if (!meta || !meta.envelope) continue;

          const envelope = meta.envelope;
          const emailDate = envelope.date ? new Date(envelope.date) : new Date();

          // Time filter: If it's already read and older than our lookback cutoff, skip
          if (emailDate < cutoffTime && !unreadUids.includes(uid)) {
            continue;
          }

          const messageId = envelope.messageId || `palmpay_${uid}_${emailDate.getTime()}`;

          // Quick skip if already verified and recorded in our database
          const alreadyProcessed = await dbService.isEmailProcessed(messageId);
          if (alreadyProcessed) continue;

          const subject = envelope.subject || '';
          const subjectLower = subject.toLowerCase();
          const fromAddr = envelope.from?.[0]?.address || '';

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
          console.log(`📬 [Email Listener] Processing incoming PalmPay alert UID ${uid}: "${subject}" from ${fromAddr}`);
          const messageData = await imapClient.fetchOne(String(uid), { source: true }, { uid: true });
          if (!messageData || !messageData.source) continue;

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
          } else {
            console.warn(`⚠️ [Email Listener] PalmPay alert UID ${uid} parsed but could not be matched:`, matchResult.reason);
            await dbService.addSystemLog('email-listener', 'warn', `Unmatched alert UID ${uid}: ${matchResult.reason}`);
          }

        } catch (msgErr) {
          console.error(`[Email Listener] Error processing email UID ${uid}:`, msgErr.message);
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

