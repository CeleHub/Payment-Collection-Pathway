const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const config = require('../config');
const { dbService, isPostgres } = require('../db');
const { scheduleDelayedPledgeAlert, notifyAdminNewPledge, getBotInstance } = require('../services/telegramBot');
const { dispatchAllConfirmations } = require('../services/notifier');
const { processBankAlert } = require('../services/alertMatcher');

/**
 * Bank Integrity Seal (HMAC-SHA256)
 * Generates an unforgeable cryptographic seal of the receiving bank details
 */
function getBankIntegritySeal() {
  const secret = config.webhookSecret || 'bank-integrity-salt';
  const payload = `${config.bank.name}|${config.bank.accountNumber}|${config.bank.accountName}`;
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

/**
 * Anti-Brute-Force Lockout, 2FA OTP Storage & Ephemeral Token Storage
 */
const loginAttempts = new Map(); // ip -> { attempts, lockedUntil, lastAttempt }
const activeAdminTokens = new Map(); // token -> { ip, expiresAt }
const pendingOtps = new Map(); // otpToken -> { otpCode, ip, attemptsLeft, createdAt, expiresAt, lastResentAt }
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutes lockout

// Background cleanup of expired tokens and OTPs
setInterval(() => {
  const now = Date.now();
  for (const [key, val] of pendingOtps.entries()) {
    if (val.expiresAt < now) pendingOtps.delete(key);
  }
  for (const [key, val] of activeAdminTokens.entries()) {
    if (val.expiresAt < now) activeAdminTokens.delete(key);
  }
}, 5 * 60 * 1000).unref();

function maskEmail(email) {
  if (!email || !email.includes('@')) return 'admin email';
  const [local, domain] = email.split('@');
  if (local.length <= 2) return `${local[0]}*@${domain}`;
  return `${local[0]}***${local[local.length - 1]}@${domain}`;
}

function getClientIp(req) {
  return (
    req.headers['x-forwarded-for']?.split(',')[0].trim() ||
    req.socket?.remoteAddress ||
    '127.0.0.1'
  );
}

function checkRateLimitAndLockout(ip) {
  const record = loginAttempts.get(ip);
  if (!record) return { locked: false, attempts: 0 };

  const now = Date.now();
  if (record.lockedUntil && record.lockedUntil > now) {
    const remainingMinutes = Math.ceil((record.lockedUntil - now) / 60000);
    return { locked: true, remainingMinutes, attempts: record.attempts };
  }

  if (record.lockedUntil && record.lockedUntil <= now) {
    loginAttempts.delete(ip);
    return { locked: false, attempts: 0 };
  }

  return { locked: false, attempts: record.attempts };
}

function recordFailedAttempt(ip) {
  const now = Date.now();
  const record = loginAttempts.get(ip) || { attempts: 0, lastAttempt: now };
  record.attempts += 1;
  record.lastAttempt = now;

  if (record.attempts >= MAX_FAILED_ATTEMPTS) {
    record.lockedUntil = now + LOCKOUT_DURATION_MS;
    console.warn(`🚨 [Security Lockout] IP ${ip} exceeded ${MAX_FAILED_ATTEMPTS} failed attempts. Locked out for 15 minutes!`);

    // Proactive Alert to Admin Telegram
    try {
      const bot = getBotInstance();
      if (bot && config.telegram?.adminChatId) {
        bot.sendMessage(config.telegram.adminChatId,
          `🚨 *ADMIN INTRUSION DEFENSE ACTIVATED*\n\n` +
          `An unauthorized IP (\`${ip}\`) failed ${MAX_FAILED_ATTEMPTS} consecutive login attempts.\n` +
          `⛔ Access has been *LOCKED OUT* for 15 minutes.\n` +
          `🕒 Time: ${new Date().toLocaleString('en-US', { timeZone: 'Africa/Lagos' })} WAT`,
          { parse_mode: 'Markdown' }
        ).catch(() => {});
      }
    } catch (e) {}
  }
  loginAttempts.set(ip, record);
}

function clearFailedAttempts(ip) {
  loginAttempts.delete(ip);
}

const revokedAdminTokens = new Set();

function getAdminTokenSecret() {
  return config.webhookSecret || config.adminPin || 'admin-session-secret-salt';
}

function generateAdminSessionToken(ip) {
  const secret = getAdminTokenSecret();
  const sessionId = crypto.randomBytes(16).toString('hex');
  const expiresAt = Date.now() + (2 * 60 * 60 * 1000); // 2 hours
  const payload = `${sessionId}.${expiresAt}`;
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  const token = `${payload}.${sig}`;
  activeAdminTokens.set(token, { ip, expiresAt, sessionId });
  return token;
}

function isValidAdminToken(token) {
  if (!token || typeof token !== 'string') return false;
  if (revokedAdminTokens.has(token)) return false;

  // 1. In-memory fast path
  const session = activeAdminTokens.get(token);
  if (session) {
    if (Date.now() > session.expiresAt) {
      activeAdminTokens.delete(token);
      return false;
    }
    return true;
  }

  // 2. Cryptographic signature check (survives container restarts & redeployments)
  const parts = token.split('.');
  if (parts.length !== 3) {
    return false;
  }
  const [sessionId, expiresAtStr, sig] = parts;
  const expiresAt = parseInt(expiresAtStr, 10);
  if (isNaN(expiresAt) || Date.now() > expiresAt) {
    return false;
  }

  const secret = getAdminTokenSecret();
  const payload = `${sessionId}.${expiresAtStr}`;
  const expectedSig = crypto.createHmac('sha256', secret).update(payload).digest('hex');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return false;
  }

  // Re-cache in memory for fast lookup
  activeAdminTokens.set(token, { expiresAt, sessionId });
  return true;
}

function verifyPinConstantTime(candidatePin, expectedPin) {
  if (!candidatePin || !expectedPin) return false;
  const candBuf = Buffer.from(candidatePin.toString().trim());
  const expBuf = Buffer.from(expectedPin.toString().trim());
  if (candBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(candBuf, expBuf);
}

/**
 * Admin Authentication Middleware with Brute Force Defense & Ephemeral Token Validation
 * Production mode requires a valid 2FA session token.
 */
function requireAdminPin(req, res, next) {
  const ip = getClientIp(req);
  const { locked, remainingMinutes } = checkRateLimitAndLockout(ip);
  if (locked) {
    return res.status(429).json({
      success: false,
      error: `Security Lockout: Too many failed authentication attempts. Access from your address is locked for ${remainingMinutes} more minute(s).`
    });
  }

  // 1. Check Ephemeral 2FA Session Token Header
  const token = req.headers['x-admin-token'] || (req.headers['authorization']?.startsWith('Bearer ') ? req.headers['authorization'].slice(7) : null);
  if (token && isValidAdminToken(token)) {
    return next();
  }

  // 2. Allow direct PIN ONLY in unit test mode (NODE_ENV=test or explicit env flag)
  if (process.env.NODE_ENV === 'test' || process.env.ALLOW_DIRECT_PIN === 'true') {
    const pin = req.headers['x-admin-pin'] || req.query.pin || req.body?.pin;
    const expectedPin = (config.adminPin || '7788').toString().trim();
    if (pin && verifyPinConstantTime(pin.toString().trim(), expectedPin)) {
      return next();
    }
  }

  // If invalid credentials provided, penalize attempt
  if (req.headers['x-admin-pin'] || req.headers['x-admin-token']) {
    recordFailedAttempt(ip);
  }

  return res.status(401).json({ success: false, error: 'Unauthorized: Valid 2FA Admin Session Required' });
}

/**
 * 1. Public Configuration Endpoint (Includes Cryptographic Bank Seal)
 */
router.get('/config', (req, res) => {
  res.json({
    honoreeName: config.honoreeName,
    bank: {
      name: config.bank.name,
      accountNumber: config.bank.accountNumber,
      accountName: config.bank.accountName,
      currencyCode: config.bank.currencyCode,
      currencySymbol: config.bank.currencySymbol,
      seal: getBankIntegritySeal()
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
    const is_anonymous = req.body.is_anonymous === true || req.body.is_anonymous === 'true' || req.body.is_anonymous === 1 || req.body.is_anonymous === '1';

    // 1. Check if donor already has an active pending pledge (e.g. went back to change anonymity or fix typos before transferring)
    const pendingExisting = await dbService.findPendingDonor({
      whatsapp_number: cleanPhone
    });

    if (pendingExisting) {
      console.log(`ℹ️ [Pledge] Pending pledge updated for ${pendingExisting.reference_code} (${cleanFirst} ${cleanLast}). Anonymity: ${is_anonymous}`);
      
      let anonCode = pendingExisting.anonymous_code;
      if (is_anonymous && !anonCode) {
        anonCode = await dbService.getNextAnonymousCode();
      }

      const updated = await dbService.updatePendingPledge(pendingExisting.reference_code, {
        first_name: cleanFirst,
        last_name: cleanLast,
        sender_bank_name: `${cleanFirst} ${cleanLast}`,
        is_anonymous,
        anonymous_code: anonCode
      });

      await dbService.addSystemLog('pledge', 'info', `Updated pending pledge: ${pendingExisting.reference_code} (${cleanFirst} ${cleanLast}) [Anonymous: ${updated.is_anonymous}]`);

      return res.status(201).json({
        success: true,
        message: 'Details updated! Please make your transfer to the PalmPay account below.',
        data: {
          reference_code: updated.reference_code,
          first_name: cleanFirst,
          last_name: cleanLast,
          is_anonymous: Boolean(updated.is_anonymous),
          anonymous_code: updated.anonymous_code,
          bank: {
            ...config.bank,
            seal: getBankIntegritySeal()
          },
          transfer_narration: updated.reference_code,
          is_pending_update: true
        }
      });
    }

    // 2. Option 1 Dual Identity: Check if donor already has an existing verified record with the SAME anonymity setting
    // Merging happens only when privacy status matches. If privacy status is different, we create a separate record so anonymity is never compromised.
    const existingSamePrivacy = await dbService.findVerifiedDonor({
      whatsapp_number: cleanPhone,
      is_anonymous
    });

    if (existingSamePrivacy) {
      console.log(`ℹ️ [Pledge] Returning donor detected with same privacy: ${existingSamePrivacy.reference_code} (${existingSamePrivacy.sender_bank_name}). Reusing reference code.`);
      
      // Update phone number and name in case it was missing (e.g. from a direct bank transfer) or updated
      await dbService.updateDonorContact(existingSamePrivacy.reference_code, {
        whatsapp_number: cleanPhone,
        first_name: cleanFirst,
        last_name: cleanLast
      });
      console.log(`📱 [Pledge] Updated donor contact for ${existingSamePrivacy.reference_code}: Phone=${cleanPhone}`);
      await dbService.addSystemLog('pledge', 'info', `Returning donor pledge (same privacy): ${existingSamePrivacy.reference_code} (${cleanFirst} ${cleanLast}) [Anonymous: ${existingSamePrivacy.is_anonymous}]`);

      return res.status(201).json({
        success: true,
        message: is_anonymous
          ? `Welcome back! Your transfer will be automatically merged into your existing anonymous donation (${existingSamePrivacy.anonymous_code || 'Anonymous'}) on the live board.`
          : `Welcome back, ${cleanFirst}! Your transfer will be automatically merged into your existing donation on the live board.`,
        data: {
          reference_code: existingSamePrivacy.reference_code,
          first_name: cleanFirst,
          last_name: cleanLast,
          is_anonymous: Boolean(existingSamePrivacy.is_anonymous),
          anonymous_code: existingSamePrivacy.anonymous_code,
          bank: {
            ...config.bank,
            seal: getBankIntegritySeal()
          },
          transfer_narration: existingSamePrivacy.reference_code,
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
      preferred_channel: 'whatsapp',
      is_anonymous
    });

    await dbService.addSystemLog('pledge', 'info', `New pledge created: ${record.reference_code} (${cleanFirst} ${cleanLast}) [Anonymous: ${record.is_anonymous}]`);

    // Schedule delayed Telegram alert (30-minute grace period to prevent alert spam)
    scheduleDelayedPledgeAlert(record);

    res.status(201).json({
      success: true,
      message: 'Details recorded! Please make your transfer to the PalmPay account below.',
      data: {
        reference_code: record.reference_code,
        first_name: cleanFirst,
        last_name: cleanLast,
        is_anonymous: record.is_anonymous,
        anonymous_code: record.anonymous_code,
        bank: {
          ...config.bank,
          seal: getBankIntegritySeal()
        },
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
        nickname: donation.is_anonymous ? (donation.nickname || '') : (donation.nickname || donation.first_name), // MUTABLE
        remark: donation.remark || '',               // MUTABLE
        final_words: donation.final_words || '',     // MUTABLE
        is_anonymous: Boolean(donation.is_anonymous),
        anonymous_code: donation.anonymous_code || null
      }
    });
  } catch (err) {
    console.error('Error fetching tribute record:', err);
    res.status(500).json({ error: 'Failed to retrieve tribute details.' });
  }
});

/**
 * 4. Update Mutable Donor Details (Nickname, Remark, Final Words)
 * Name, Amount, Date, and Anonymity setting remain strictly immutable.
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

    const isAnon = Boolean(donation.is_anonymous);

    // Update ONLY mutable fields (sender_bank_name, amount, verified_at, and anonymity are untouched)
    const updated = await dbService.updateTributeDetails(ref, {
      nickname: isAnon 
        ? (nickname !== undefined ? nickname.trim() : (donation.nickname || ''))
        : (nickname !== undefined ? (nickname.trim() || donation.nickname || donation.first_name) : (donation.nickname || donation.first_name)),
      remark: remark !== undefined ? remark.trim() : donation.remark,
      final_words: final_words !== undefined ? final_words.trim() : donation.final_words
    });

    res.json({
      success: true,
      message: 'Your words have been updated and published to the live board!',
      donation: updated
    });
  } catch (err) {
    console.error('Error updating tribute details:', err);
    res.status(500).json({ error: 'Failed to update tribute details.' });
  }
});

/**
 * 3. Public Dashboard Data (Live Verified Feed with Server-Side Identity Masking)
 */
router.get(['/public', '/donations/public'], async (req, res) => {
  try {
    const [donations, stats] = await Promise.all([
      dbService.getPublicVerifiedDonations(),
      dbService.getSummaryStats()
    ]);

    // Sanitize anonymous records to prevent legal bank names and real names from leaking
    const sanitizedDonations = (donations || []).map(item => {
      if (item.is_anonymous) {
        const anonCode = item.anonymous_code || 'JAF-001';
        return {
          ...item,
          sender_bank_name: `Anonymous User ${anonCode}`,
          nickname: '', // Strictly empty on public board so firstname/real identity never leaks
          first_name: 'Anonymous',
          last_name: 'User',
          is_anonymous: true,
          anonymous_code: anonCode
        };
      }
      return {
        ...item,
        is_anonymous: false
      };
    });

    res.json({
      success: true,
      honoreeName: config.honoreeName,
      currencySymbol: config.bank.currencySymbol,
      stats: {
        total_amount: stats.total_amount,
        verified_count: stats.verified_count,
        pending_count: stats.pending_count
      },
      donations: sanitizedDonations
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

// Step 1: Check PIN validity & Dispatch 2FA Email OTP
router.post('/admin/auth', async (req, res) => {
  const ip = getClientIp(req);
  const { locked, remainingMinutes } = checkRateLimitAndLockout(ip);
  if (locked) {
    return res.status(429).json({
      success: false,
      error: `Security Lockout: Too many failed PIN attempts. Access from your address is locked for ${remainingMinutes} more minute(s).`
    });
  }

  const { pin } = req.body;
  const expectedPin = (config.adminPin || '7788').toString().trim();

  const isValid = pin && verifyPinConstantTime(pin.toString(), expectedPin);

  if (!isValid) {
    recordFailedAttempt(ip);
    // Artificial throttle delay (500ms) to neutralize automated brute force in console
    await new Promise(r => setTimeout(r, 500));

    const updated = checkRateLimitAndLockout(ip);
    const attemptsLeft = Math.max(0, MAX_FAILED_ATTEMPTS - (updated.attempts || 1));
    const warning = attemptsLeft > 0 
      ? `Incorrect Admin PIN. ${attemptsLeft} attempt(s) remaining before 15-minute security lockout.`
      : `Security Lockout: Too many failed PIN attempts. Access locked for 15 minutes.`;

    await dbService.addSystemLog('admin', 'warn', `Failed admin login attempt from ${ip}. Attempts remaining: ${attemptsLeft}`);

    return res.status(updated.locked ? 429 : 401).json({
      success: false,
      error: warning
    });
  }

  // Clear failed attempts upon valid PIN
  clearFailedAttempts(ip);

  // Generate 6-digit cryptographic OTP and ephemeral session request token
  const otpCode = crypto.randomInt(100000, 999999).toString();
  const otpToken = crypto.randomBytes(24).toString('hex');

  pendingOtps.set(otpToken, {
    otpCode,
    ip,
    attemptsLeft: 3,
    createdAt: Date.now(),
    expiresAt: Date.now() + (10 * 60 * 1000), // 10 minutes
    lastResentAt: Date.now()
  });

  // Dispatch OTP exclusively to Telegram Bot (instant, reliable, zero delay)
  try {
    const bot = getBotInstance();
    if (bot && config.telegram?.adminChatId) {
      await bot.sendMessage(config.telegram.adminChatId,
        `🔐 *ADMIN TWO-FACTOR AUTHENTICATION*\n\n` +
        `Your 6-digit login verification code is:\n` +
        `👉 *${otpCode}*\n\n` +
        `📍 Requesting IP: \`${ip}\`\n` +
        `⏱️ Valid for: 10 minutes\n\n` +
        `⚠️ _If you did not initiate this login, your Admin Password may be compromised!_`,
        { parse_mode: 'Markdown' }
      );
    }
  } catch (err) {
    console.error('⚠️ [Admin 2FA] Failed to deliver OTP to Telegram:', err.message);
  }

  await dbService.addSystemLog('admin', 'info', `Admin 2FA OTP dispatched to Telegram for IP ${ip}`);

  res.json({
    success: true,
    requireOtp: true,
    otpToken,
    channel: 'telegram',
    maskedEmail: 'Admin Telegram',
    message: 'A 6-digit verification code has been dispatched to your Admin Telegram.',
    ...(process.env.NODE_ENV !== 'production' ? { testOtp: otpCode } : {})
  });
});

// Step 2: Verify 6-digit OTP and Issue Ephemeral 2-Hour Session Token
router.post('/admin/verify-otp', async (req, res) => {
  const ip = getClientIp(req);
  const { locked, remainingMinutes } = checkRateLimitAndLockout(ip);
  if (locked) {
    return res.status(429).json({
      success: false,
      error: `Security Lockout: Too many failed attempts. Access from your address is locked for ${remainingMinutes} more minute(s).`
    });
  }

  const { otpToken, otp } = req.body;
  if (!otpToken || !otp) {
    return res.status(400).json({ success: false, error: 'Verification token and 6-digit code are required.' });
  }

  const entry = pendingOtps.get(otpToken);
  if (!entry) {
    return res.status(400).json({ success: false, error: 'Verification code has expired or is invalid. Please sign in again.' });
  }

  if (Date.now() > entry.expiresAt) {
    pendingOtps.delete(otpToken);
    return res.status(400).json({ success: false, error: 'Verification code has expired. Please sign in again.' });
  }

  if (entry.ip !== ip) {
    recordFailedAttempt(ip);
    pendingOtps.delete(otpToken);
    return res.status(403).json({ success: false, error: 'Security Exception: IP address mismatch. Session terminated.' });
  }

  const candidateOtp = otp.toString().trim();
  const isMatch = verifyPinConstantTime(candidateOtp, entry.otpCode);

  if (!isMatch) {
    entry.attemptsLeft -= 1;
    if (entry.attemptsLeft <= 0) {
      pendingOtps.delete(otpToken);
      recordFailedAttempt(ip);
      return res.status(400).json({
        success: false,
        error: 'Too many incorrect verification attempts. Code invalidated. Please sign in again.'
      });
    }

    return res.status(400).json({
      success: false,
      error: `Incorrect verification code. ${entry.attemptsLeft} attempt(s) remaining.`
    });
  }

  // Success! Invalidate OTP immediately (single-use)
  pendingOtps.delete(otpToken);
  clearFailedAttempts(ip);

  // Generate ephemeral 2-hour cryptographic session token
  const token = generateAdminSessionToken(ip);

  // Notify Telegram of authorized session
  try {
    const bot = getBotInstance();
    if (bot && config.telegram?.adminChatId) {
      bot.sendMessage(config.telegram.adminChatId,
        `✅ *ADMIN SESSION AUTHORIZED*\n\n` +
        `Administrator authenticated via 2FA successfully.\n` +
        `📍 IP: \`${ip}\`\n` +
        `🕒 Time: ${new Date().toLocaleString('en-US', { timeZone: 'Africa/Lagos' })} WAT`,
        { parse_mode: 'Markdown' }
      ).catch(() => {});
    }
  } catch (e) {}

  await dbService.addSystemLog('admin', 'info', `Successful 2FA admin session created from ${ip}`);

  res.json({
    success: true,
    message: 'Authenticated successfully',
    token,
    honoreeName: config.honoreeName
  });
});

// Step 3: Resend OTP Code
router.post('/admin/resend-otp', async (req, res) => {
  const ip = getClientIp(req);
  const { locked, remainingMinutes } = checkRateLimitAndLockout(ip);
  if (locked) {
    return res.status(429).json({ success: false, error: `Locked out for ${remainingMinutes} more minute(s).` });
  }

  const { otpToken } = req.body;
  const entry = pendingOtps.get(otpToken);
  if (!entry || Date.now() > entry.expiresAt) {
    return res.status(400).json({ success: false, error: 'Session expired. Please sign in again.' });
  }

  if (Date.now() - (entry.lastResentAt || 0) < 45000) {
    const waitSecs = Math.ceil((45000 - (Date.now() - entry.lastResentAt)) / 1000);
    return res.status(429).json({ success: false, error: `Please wait ${waitSecs} seconds before requesting a new code.` });
  }

  // Generate new OTP for this session
  const newOtpCode = crypto.randomInt(100000, 999999).toString();
  entry.otpCode = newOtpCode;
  entry.lastResentAt = Date.now();
  entry.attemptsLeft = 3;

  // Dispatch new OTP exclusively to Telegram Bot (instant, reliable, zero delay)
  try {
    const bot = getBotInstance();
    if (bot && config.telegram?.adminChatId) {
      bot.sendMessage(config.telegram.adminChatId,
        `🔄 *NEW ADMIN 2FA CODE REQUESTED*\n\n` +
        `Your new 6-digit verification code is:\n` +
        `👉 *${newOtpCode}*\n\n` +
        `📍 IP: \`${ip}\``,
        { parse_mode: 'Markdown' }
      ).catch(() => {});
    }
  } catch (e) {}

  await dbService.addSystemLog('admin', 'info', `New Admin 2FA OTP dispatched to Telegram for IP ${ip}`);

  res.json({
    success: true,
    channel: 'telegram',
    message: 'A new verification code has been dispatched to your Admin Telegram.',
    ...(process.env.NODE_ENV !== 'production' ? { testOtp: newOtpCode } : {})
  });
});

// Step 4: Admin Session Revocation (Logout)
router.post('/admin/logout', (req, res) => {
  const token = req.headers['x-admin-token'] || (req.headers['authorization']?.startsWith('Bearer ') ? req.headers['authorization'].slice(7) : null);
  if (token) {
    activeAdminTokens.delete(token);
    revokedAdminTokens.add(token);
  }
  res.json({ success: true, message: 'Admin session terminated successfully.' });
});

// Admin Overview & Full State
router.get('/admin/overview', requireAdminPin, async (req, res) => {
  try {
    const data = await dbService.getAdminOverview();
    const waStatus = getWhatsAppStatus();
    const userNumber = waStatus.userJid ? `+${waStatus.userJid.split(':')[0].replace(/[^0-9]/g, '')}` : 'Online';
    const normalizedWa = {
      ...waStatus,
      state: waStatus.connected ? 'connected' : (waStatus.qr ? 'qr_ready' : (waStatus.isConnecting ? 'connecting' : 'disconnected')),
      userNumber: waStatus.connected ? userNumber : null
    };

    res.json({
      success: true,
      honoreeName: config.honoreeName,
      currencySymbol: config.bank.currencySymbol,
      stats: data.stats,
      pending: data.pending,
      unlinked: data.unlinked,
      verified: data.verified,
      personal: data.personal,
      system: {
        whatsapp: normalizedWa,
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

// Admin Exclude Personal Transaction (Removes from total raised & public dashboard)
router.post('/admin/exclude-personal/:ref', requireAdminPin, async (req, res) => {
  try {
    const ref = req.params.ref.toUpperCase();
    const reason = req.body.reason || 'Personal non-donation transfer from account owner';
    const record = await dbService.markDonationAsPersonal(ref, reason);

    if (!record) {
      return res.status(404).json({ success: false, error: `Record with reference ${ref} not found.` });
    }

    await dbService.addSystemLog('admin', 'warn', `Admin marked transfer ${ref} (₦${record.amount}) as personal (excluded from total raised)`);

    res.json({
      success: true,
      message: `Transaction ${ref} (₦${record.amount}) marked as personal. It has been deducted from the total raised and removed from the public board.`,
      record
    });
  } catch (err) {
    console.error('Error marking as personal:', err);
    res.status(500).json({ success: false, error: err.message || 'Failed to exclude personal transaction.' });
  }
});

// Admin Restore Excluded Personal Transaction Back to Verified Donations
router.post('/admin/restore/:ref', requireAdminPin, async (req, res) => {
  try {
    const ref = req.params.ref.toUpperCase();
    const record = await dbService.restorePersonalDonation(ref);

    if (!record) {
      return res.status(404).json({ success: false, error: `Record with reference ${ref} not found.` });
    }

    await dbService.addSystemLog('admin', 'info', `Admin restored transfer ${ref} (₦${record.amount}) back to verified donations`);

    res.json({
      success: true,
      message: `Transaction ${ref} restored to verified donations. Added back to the total raised and live board.`,
      record
    });
  } catch (err) {
    console.error('Error restoring transaction:', err);
    res.status(500).json({ success: false, error: err.message || 'Failed to restore transaction.' });
  }
});

// Admin Delete Record Permanently
router.delete('/admin/donation/:ref', requireAdminPin, async (req, res) => {
  try {
    const ref = req.params.ref.toUpperCase();
    await dbService.deleteDonationByReference(ref);

    await dbService.addSystemLog('admin', 'warn', `Admin permanently deleted record ${ref}`);

    res.json({
      success: true,
      message: `Record ${ref} was successfully deleted.`
    });
  } catch (err) {
    console.error('Error deleting donation:', err);
    res.status(500).json({ success: false, error: err.message || 'Failed to delete record.' });
  }
});

// Admin Toggle Anonymity on a Donation
router.post('/admin/toggle-anonymous/:ref', requireAdminPin, async (req, res) => {
  try {
    const ref = req.params.ref.toUpperCase();
    const updated = await dbService.toggleDonationAnonymous(ref);

    if (!updated) {
      return res.status(404).json({ success: false, error: `Donation reference ${ref} not found.` });
    }

    const stateDesc = updated.is_anonymous ? `Anonymous (${updated.anonymous_code || 'JAF-XXX'})` : 'Public (Real Name)';
    await dbService.addSystemLog('admin', 'info', `Admin toggled anonymity for ${ref} to: ${stateDesc}`);

    res.json({
      success: true,
      message: `Donation ${ref} is now set to ${stateDesc}.`,
      donation: updated
    });
  } catch (err) {
    console.error('Error toggling anonymity:', err);
    res.status(500).json({ success: false, error: err.message || 'Failed to toggle donation anonymity.' });
  }
});

module.exports = router;
