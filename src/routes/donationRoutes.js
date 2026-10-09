const express = require('express');
const router = express.Router();
const config = require('../config');
const { dbService } = require('../db');
const { notifyAdminNewPledge, getBotInstance } = require('../services/telegramBot');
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
 * 2. Donor Form Submission (Pledge & Intent to Transfer)
 */
router.post(['/pledge', '/donations/pledge'], async (req, res) => {
  try {
    const {
      sender_bank_name,
      nickname,
      amount,
      remark,
      final_words,
      preferred_channel = 'whatsapp',
      email,
      whatsapp_number,
      telegram_id
    } = req.body;

    if (!sender_bank_name || !sender_bank_name.trim()) {
      return res.status(400).json({ error: 'Please provide the Sender Name on your bank transfer.' });
    }
    if (!nickname || !nickname.trim()) {
      return res.status(400).json({ error: 'Please provide your common name or nickname.' });
    }
    const parsedAmount = parseFloat(amount);
    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      return res.status(400).json({ error: 'Please enter a valid donation amount.' });
    }

    // Validate the single chosen contact channel
    const channel = (preferred_channel || 'whatsapp').toLowerCase();
    if (channel === 'whatsapp' && (!whatsapp_number || !whatsapp_number.trim())) {
      return res.status(400).json({ error: 'Please provide your WhatsApp phone number for confirmation.' });
    }
    if (channel === 'telegram' && (!telegram_id || !telegram_id.trim())) {
      return res.status(400).json({ error: 'Please provide your Telegram username or chat ID for confirmation.' });
    }
    if (channel === 'email' && (!email || !email.trim())) {
      return res.status(400).json({ error: 'Please provide your Email address for confirmation.' });
    }

    // Create database entry with single contact method
    const record = await dbService.createDonation({
      sender_bank_name,
      nickname,
      amount: parsedAmount,
      remark,
      final_words,
      preferred_channel: channel,
      email: channel === 'email' && email ? email.trim() : '',
      whatsapp_number: channel === 'whatsapp' && whatsapp_number ? whatsapp_number.trim() : '',
      telegram_id: channel === 'telegram' && telegram_id ? telegram_id.trim() : ''
    });

    // Notify Admin on Telegram with 1-Click Verification buttons
    notifyAdminNewPledge(record);

    res.status(201).json({
      success: true,
      message: 'Pledge recorded successfully! Please complete the bank transfer using the details below.',
      data: {
        reference_code: record.reference_code,
        amount: parsedAmount,
        currency_symbol: config.bank.currencySymbol,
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

module.exports = router;
