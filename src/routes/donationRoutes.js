const express = require('express');
const router = express.Router();
const config = require('../config');
const { dbService, isPostgres } = require('../db');
const { scheduleDelayedPledgeAlert, notifyAdminNewPledge, getBotInstance } = require('../services/telegramBot');
const { dispatchAllConfirmations } = require('../services/notifier');
const { processBankAlert } = require('../services/alertMatcher');

/**
 * Admin PIN Authentication Middleware
 */
function requireAdminPin(req, res, next) {
  const pin = req.headers['x-admin-pin'] || req.query.pin || req.body?.pin;
  if (!pin || pin.toString().trim() !== (config.adminPin || '7788').toString().trim()) {
    return res.status(401).json({ success: false, error: 'Unauthorized: Invalid Admin PIN' });
  }
  next();
}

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

    // Check if donor already has an existing verified record by phone number (prevents name spoofing)
    const existing = await dbService.findVerifiedDonor({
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
      await dbService.addSystemLog('pledge', 'info', `Returning donor pledge: ${existing.reference_code} (${cleanFirst} ${cleanLast})`);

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
      nickname: '',
      whatsapp_number: cleanPhone,
      preferred_channel: 'whatsapp'
    });

    await dbService.addSystemLog('pledge', 'info', `New pledge created: ${record.reference_code} (${cleanFirst} ${cleanLast})`);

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

    if (nickname && typeof nickname === 'string' && nickname.trim().length > 100) {
      return res.status(400).json({ error: 'Preferred name / nickname cannot exceed 100 characters.' });
    }
    if (final_words && typeof final_words === 'string' && final_words.trim().length > 2500) {
      return res.status(400).json({ error: 'Final words cannot exceed 2,500 characters.' });
    }
    if (remark && typeof remark === 'string' && remark.trim().length > 250) {
      return res.status(400).json({ error: 'Remark cannot exceed 250 characters.' });
    }

    const donation = await dbService.getDonationByReference(ref);
    if (!donation) {
      return res.status(404).json({ error: 'Donation reference not found.' });
    }

    // Update ONLY mutable fields (sender_bank_name, amount, verified_at are untouched)
    const updated = await dbService.updateTributeDetails(ref, {
      nickname: nickname !== undefined ? (nickname.trim() || donation.nickname || donation.first_name) : (donation.nickname || donation.first_name),
      remark: remark !== undefined ? remark.trim() : donation.remark,
      final_words: final_words !== undefined ? final_words.trim() : donation.final_words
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
 * 4. Verification Endpoint (Protected by ADMIN_PIN)
 */
router.post(['/verify/:ref', '/donations/verify/:ref'], requireAdminPin, async (req, res) => {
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
 * 6. WhatsApp Bridge Status & Diagnostic Endpoints (Protected by ADMIN_PIN)
 */
const { getWhatsAppStatus, sendBaileysMessage, initWhatsAppBridge, getPersistentLogs } = require('../services/whatsappService');

router.get('/whatsapp/status', requireAdminPin, (req, res) => {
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

router.get('/whatsapp/logs', requireAdminPin, async (req, res) => {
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

router.get('/system/logs', requireAdminPin, async (req, res) => {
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

router.post('/whatsapp/test', requireAdminPin, async (req, res) => {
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

router.post('/whatsapp/reconnect', requireAdminPin, async (req, res) => {
  try {
    await initWhatsAppBridge();
    res.json({ success: true, message: 'Reconnection triggered.' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * 7. Admin Dashboard Endpoints (Protected by ADMIN_PIN)
 */

// Check PIN validity
router.post('/admin/auth', (req, res) => {
  const { pin } = req.body;
  if (!pin || pin.toString().trim() !== (config.adminPin || '7788').toString().trim()) {
    return res.status(401).json({ success: false, error: 'Incorrect Admin PIN. Access denied.' });
  }
  res.json({
    success: true,
    message: 'Authenticated successfully',
    honoreeName: config.honoreeName
  });
});

// Admin Overview & Full State
router.get('/admin/overview', requireAdminPin, async (req, res) => {
  try {
    const data = await dbService.getAdminOverview();
    const waStatus = getWhatsAppStatus();

    res.json({
      success: true,
      honoreeName: config.honoreeName,
      currencySymbol: config.bank.currencySymbol,
      stats: data.stats,
      pending: data.pending,
      unlinked: data.unlinked,
      verified: data.verified,
      system: {
        whatsapp: waStatus,
        imap: {
          enabled: config.imap.enabled,
          user: config.imap.user ? config.imap.user.replace(/(.{2})(.*)(@.*)/, '$1***$3') : 'Not Configured',
          pollInterval: config.imap.pollIntervalSeconds
        },
        database: isPostgres ? 'Neon Cloud PostgreSQL' : 'Local SQLite',
        bank: config.bank,
        pledgeGracePeriodMinutes: config.telegram.pledgeGracePeriodMinutes
      }
    });
  } catch (err) {
    console.error('Error fetching admin overview:', err);
    res.status(500).json({ success: false, error: 'Failed to fetch admin overview.' });
  }
});

// Admin Force Verify a Pending Pledge
router.post('/admin/verify/:ref', requireAdminPin, async (req, res) => {
  try {
    const ref = req.params.ref.toUpperCase();
    const amount = req.body.amount ? parseFloat(req.body.amount) : null;
    const adminRemark = req.body.remark || 'Manually verified via Admin Dashboard';

    const result = await dbService.verifyDonation(ref, {
      amount,
      rawAlert: adminRemark
    });

    if (!result.record) {
      return res.status(404).json({ success: false, error: `Donation with reference ${ref} not found.` });
    }

    // Trigger WhatsApp & Notifier
    const bot = getBotInstance();
    const notificationSummary = await dispatchAllConfirmations(result.record, bot);

    await dbService.addSystemLog('admin', 'info', `Force-verified pledge ${ref} (${result.record.sender_bank_name}) for ₦${result.record.amount || 0}`);

    res.json({
      success: true,
      message: `Pledge ${ref} verified successfully! Magic tribute link sent via WhatsApp.`,
      record: result.record,
      notifications: notificationSummary
    });
  } catch (err) {
    console.error('Error in admin verify:', err);
    res.status(500).json({ success: false, error: err.message || 'Failed to verify donation.' });
  }
});

// Admin Link an Unlinked Direct Transfer to a Pending Pledge
router.post('/admin/reassign', requireAdminPin, async (req, res) => {
  try {
    const { directRef, targetRef } = req.body;
    if (!directRef || !targetRef) {
      return res.status(400).json({ success: false, error: 'Both directRef and targetRef are required.' });
    }

    const cleanDirect = directRef.trim().toUpperCase();
    const cleanTarget = targetRef.trim().toUpperCase();

    const result = await dbService.reassignDirectDonation(cleanDirect, cleanTarget);
    if (!result.success) {
      return res.status(400).json({ success: false, error: result.reason || 'Failed to link records.' });
    }

    // Trigger notifications for target record
    const bot = getBotInstance();
    const notificationSummary = await dispatchAllConfirmations(result.record, bot);

    await dbService.addSystemLog('admin', 'info', `Linked direct transfer ${cleanDirect} to pending pledge ${cleanTarget} (${result.record.sender_bank_name})`);

    res.json({
      success: true,
      message: `Direct transfer ${cleanDirect} successfully linked to ${cleanTarget}! Tribute link sent via WhatsApp.`,
      record: result.record,
      notifications: notificationSummary
    });
  } catch (err) {
    console.error('Error reassigning donation:', err);
    res.status(500).json({ success: false, error: err.message || 'Failed to link donation.' });
  }
});

// Admin Assign Phone & Contact Info to an Unlinked Record
router.post('/admin/assign-phone/:ref', requireAdminPin, async (req, res) => {
  try {
    const ref = req.params.ref.toUpperCase();
    const { phone, firstName, lastName, sendWhatsApp } = req.body;

    if (!phone || !phone.trim()) {
      return res.status(400).json({ success: false, error: 'Phone number is required.' });
    }

    const updated = await dbService.updateDonorContact(ref, {
      whatsapp_number: phone.trim(),
      first_name: firstName ? firstName.trim() : null,
      last_name: lastName ? lastName.trim() : null
    });

    let notificationSummary = null;
    if (sendWhatsApp !== false) {
      const bot = getBotInstance();
      notificationSummary = await dispatchAllConfirmations(updated, bot);
    }

    await dbService.addSystemLog('admin', 'info', `Assigned phone ${phone} to record ${ref}`);

    res.json({
      success: true,
      message: `Contact info updated for ${ref}. ${sendWhatsApp !== false ? 'Tribute link sent via WhatsApp.' : ''}`,
      record: updated,
      notifications: notificationSummary
    });
  } catch (err) {
    console.error('Error assigning phone:', err);
    res.status(500).json({ success: false, error: err.message || 'Failed to update contact info.' });
  }
});

// Admin Resend WhatsApp Tribute Link
router.post('/admin/resend-whatsapp/:ref', requireAdminPin, async (req, res) => {
  try {
    const ref = req.params.ref.toUpperCase();
    const donation = await dbService.getDonationByReference(ref);

    if (!donation) {
      return res.status(404).json({ success: false, error: `Donation reference ${ref} not found.` });
    }

    if (!donation.whatsapp_number) {
      return res.status(400).json({ success: false, error: `Donation ${ref} has no WhatsApp number on record.` });
    }

    const bot = getBotInstance();
    const notificationSummary = await dispatchAllConfirmations(donation, bot);

    await dbService.addSystemLog('admin', 'info', `Resent WhatsApp tribute link for ${ref} to ${donation.whatsapp_number}`);

    res.json({
      success: true,
      message: `Tribute link resent successfully to ${donation.whatsapp_number}!`,
      notifications: notificationSummary
    });
  } catch (err) {
    console.error('Error resending WhatsApp:', err);
    res.status(500).json({ success: false, error: err.message || 'Failed to resend WhatsApp link.' });
  }
});

// Admin Delete Record
router.delete('/admin/donation/:ref', requireAdminPin, async (req, res) => {
  try {
    const ref = req.params.ref.toUpperCase();
    await dbService.deleteDonationByReference(ref);

    await dbService.addSystemLog('admin', 'warn', `Admin deleted record ${ref}`);

    res.json({
      success: true,
      message: `Record ${ref} was successfully deleted.`
    });
  } catch (err) {
    console.error('Error deleting donation:', err);
    res.status(500).json({ success: false, error: err.message || 'Failed to delete record.' });
  }
});

module.exports = router;
