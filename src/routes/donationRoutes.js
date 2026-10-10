const express = require('express');
const router = express.Router();
const config = require('../config');
const { dbService } = require('../db');
const { scheduleDelayedPledgeAlert, notifyAdminNewPledge, getBotInstance } = require('../services/telegramBot');
const { dispatchAllConfirmations } = require('../services/notifier');
const { processBankAlert } = require('../services/alertMatcher');

/**
 * 1. Public Configuration Endpoint
 */
router.get('/config', (req, res) => {
  res.json({
    honoreeName: config.honoreeName,
    bank: {
      name: config.bank.name,
      accountNumber: config.bank.accountNumber,
      accountName: config.bank.accountName,
      currencyCode: config.bank.currencyCode,
      currencySymbol: config.bank.currencySymbol
    }
  });
});

/**
 * 2. Donor Form Submission (First Name, Last Name, WhatsApp Number)
 */
router.post(['/pledge', '/donations/pledge'], async (req, res) => {
  try {
    const {
      first_name,
      last_name,
      whatsapp_number
    } = req.body;

    if (!first_name || !first_name.trim()) {
      return res.status(400).json({ error: 'Please enter your First Name (as on your bank account).' });
    }
    if (!last_name || !last_name.trim()) {
      return res.status(400).json({ error: 'Please enter your Last Name (as on your bank account).' });
    }
    if (!whatsapp_number || !whatsapp_number.trim()) {
      return res.status(400).json({ error: 'Please provide a functional WhatsApp phone number for confirmation.' });
    }

    const cleanFirst = first_name.trim();
    const cleanLast = last_name.trim();
    const cleanPhone = whatsapp_number.trim();

    // Check if donor already has an existing verified record
    const existing = await dbService.findVerifiedDonor({
      sender_bank_name: `${cleanFirst} ${cleanLast}`,
      whatsapp_number: cleanPhone
    });

    if (existing) {
      console.log(`ℹ️ [Pledge] Returning donor detected: ${existing.reference_code} (${existing.sender_bank_name}). Reusing reference code.`);
      
      // Update phone number and name in case it was missing (e.g. from a direct bank transfer) or updated
      await dbService.updateDonorContact(existing.reference_code, {
        whatsapp_number: cleanPhone,
        first_name: cleanFirst,
        last_name: cleanLast
      });
      console.log(`📱 [Pledge] Updated donor contact for ${existing.reference_code}: Phone=${cleanPhone}`);

      return res.status(201).json({
        success: true,
        message: `Welcome back, ${cleanFirst}! Your transfer will be automatically merged into your existing donation on the live board.`,
        data: {
          reference_code: existing.reference_code,
          first_name: cleanFirst,
          last_name: cleanLast,
          bank: config.bank,
          transfer_narration: existing.reference_code,
          is_returning_donor: true
        }
      });
    }

    // Create database entry with pending status
    const record = await dbService.createDonation({
      first_name: cleanFirst,
      last_name: cleanLast,
      sender_bank_name: `${cleanFirst} ${cleanLast}`,
      nickname: cleanFirst,
      whatsapp_number: cleanPhone,
      preferred_channel: 'whatsapp'
    });

    // Schedule delayed Telegram alert (30-minute grace period to prevent alert spam)
    scheduleDelayedPledgeAlert(record);

    res.status(201).json({
      success: true,
      message: 'Details recorded! Please make your transfer to the PalmPay account below.',
      data: {
        reference_code: record.reference_code,
        first_name: cleanFirst,
        last_name: cleanLast,
        bank: config.bank,
        transfer_narration: record.reference_code
      }
    });
  } catch (err) {
    console.error('Error creating donation pledge:', err.message, err.stack);
    res.status(500).json({ error: err.message || 'Internal server error while processing your submission.' });
  }
});

/**
 * 3. Fetch Tribute Details for Donor Edit Page
 */
router.get(['/tribute/:ref', '/donations/tribute/:ref'], async (req, res) => {
  try {
    const ref = req.params.ref.toUpperCase();
    const donation = await dbService.getDonationByReference(ref);

    if (!donation) {
      return res.status(404).json({ error: 'Donation reference not found.' });
    }

    res.json({
      success: true,
      honoreeName: config.honoreeName,
      currencySymbol: config.bank.currencySymbol,
      donation: {
        reference_code: donation.reference_code,
        sender_bank_name: donation.sender_bank_name, // IMMUTABLE
        amount: donation.amount,                     // IMMUTABLE
        verified_at: donation.verified_at,           // IMMUTABLE
        status: donation.status,
        nickname: donation.nickname || donation.first_name, // MUTABLE
        remark: donation.remark || '',               // MUTABLE
        final_words: donation.final_words || ''      // MUTABLE
      }
    });
  } catch (err) {
    console.error('Error fetching tribute record:', err);
    res.status(500).json({ error: 'Failed to retrieve tribute details.' });
  }
});

/**
 * 4. Update Mutable Tribute Details (Nickname, Remark, Final Words)
 * Name, Amount, and Date remain strictly immutable.
 */
router.put(['/tribute/:ref', '/donations/tribute/:ref'], async (req, res) => {
  try {
    const ref = req.params.ref.toUpperCase();
    const { nickname, remark, final_words } = req.body;

    const donation = await dbService.getDonationByReference(ref);
    if (!donation) {
      return res.status(404).json({ error: 'Donation reference not found.' });
    }

    // Update ONLY mutable fields (sender_bank_name, amount, verified_at are untouched)
    const updated = await dbService.updateTributeDetails(ref, {
      nickname: nickname || donation.nickname || donation.first_name,
      remark: remark !== undefined ? remark : donation.remark,
      final_words: final_words !== undefined ? final_words : donation.final_words
    });

    res.json({
      success: true,
      message: 'Your tribute has been updated and published to the live board!',
      donation: updated
    });
  } catch (err) {
    console.error('Error updating tribute details:', err);
    res.status(500).json({ error: 'Failed to update tribute details.' });
  }
});

/**
 * 3. Public Dashboard Data (Live Verified Feed)
 */
router.get(['/public', '/donations/public'], async (req, res) => {
  try {
    const [donations, stats] = await Promise.all([
      dbService.getPublicVerifiedDonations(),
      dbService.getSummaryStats()
    ]);

    res.json({
      success: true,
      honoreeName: config.honoreeName,
      currencySymbol: config.bank.currencySymbol,
      stats: {
        total_amount: stats.total_amount,
        verified_count: stats.verified_count,
        pending_count: stats.pending_count
      },
      donations
    });
  } catch (err) {
    console.error('Error fetching public donations:', err);
    res.status(500).json({ error: 'Failed to load public dashboard data.' });
  }
});

/**
 * 4. Verification Endpoint (Admin or Dashboard Quick Verify)
 */
router.post(['/verify/:ref', '/donations/verify/:ref'], async (req, res) => {
  try {
    const ref = req.params.ref.toUpperCase();
    const result = await dbService.verifyDonation(ref, 'Verified via API Endpoint');

    if (!result.record) {
      return res.status(404).json({ error: `Donation with reference ${ref} not found.` });
    }

    // Trigger Email, Telegram and WhatsApp notifications
    const bot = getBotInstance();
    const notificationSummary = await dispatchAllConfirmations(result.record, bot);

    res.json({
      success: true,
      message: `Donation ${ref} verified successfully!`,
      record: result.record,
      notifications: notificationSummary
    });
  } catch (err) {
    console.error('Error verifying donation:', err);
    res.status(500).json({ error: 'Failed to verify donation.' });
  }
});

/**
 * 5. Automated Bank Alert Webhook (Option A: SMS/Notification/Email forwarder)
 */
router.post('/webhook/bank-alert', async (req, res) => {
  try {
    const secret = req.headers['x-webhook-secret'] || req.query.secret || req.body.secret;
    if (config.webhookSecret && secret !== config.webhookSecret) {
      return res.status(401).json({ error: 'Unauthorized webhook call. Invalid secret key.' });
    }

    const payload = req.body.message || req.body.text || req.body;
    const matchResult = await processBankAlert(payload);

    res.json({
      success: true,
      result: matchResult
    });
  } catch (err) {
    console.error('Error handling bank alert webhook:', err);
    res.status(500).json({ error: 'Error processing bank alert webhook.' });
  }
});

/**
 * 6. WhatsApp Bridge Status & Diagnostic Endpoints
 */
const { getWhatsAppStatus, sendBaileysMessage, initWhatsAppBridge, getPersistentLogs } = require('../services/whatsappService');

router.get('/whatsapp/status', (req, res) => {
  try {
    const status = getWhatsAppStatus();
    res.json({
      success: true,
      ...status
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/whatsapp/logs', async (req, res) => {
  try {
    const limit = parseInt(req.query.limit || '100', 10);
    const offset = parseInt(req.query.offset || '0', 10);
    const search = req.query.search || null;
    const result = await getPersistentLogs({ limit, offset, search });
    res.json({
      success: true,
      total: result.total,
      logs: result.logs
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/system/logs', async (req, res) => {
  try {
    const limit = parseInt(req.query.limit || '100', 10);
    const offset = parseInt(req.query.offset || '0', 10);
    const service = req.query.service || null;
    const level = req.query.level || null;
    const search = req.query.search || null;
    const result = await dbService.getSystemLogs({ service, level, search, limit, offset });
    res.json({
      success: true,
      total: result.total,
      logs: result.logs
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/whatsapp/test', async (req, res) => {
  try {
    const { phone, message } = req.body;
    if (!phone) {
      return res.status(400).json({ success: false, error: 'Phone number is required.' });
    }
    const testMessage = message || `👋 Hello from Payment Collection & Tribute Pathway!\n\nYour automated WhatsApp notification system is working perfectly. 🚀`;
    const result = await sendBaileysMessage(phone, testMessage);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/whatsapp/reconnect', async (req, res) => {
  try {
    await initWhatsAppBridge();
    res.json({ success: true, message: 'Reconnection triggered.' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
