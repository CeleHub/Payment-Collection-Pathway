const { dbService } = require('../db');
const { dispatchAllConfirmations } = require('./notifier');
const { getBotInstance } = require('./telegramBot');

/**
 * Service to parse inbound bank alerts (SMS, push notification, email text)
 * and automatically reconcile matching pending donations.
 */
async function processBankAlert(rawPayload) {
  const rawText = typeof rawPayload === 'string' ? rawPayload : JSON.stringify(rawPayload);
  // Strip HTML tags and normalize whitespace so HTML emails from PalmPay are clean
  const text = rawText.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ');
  console.log(`[AlertMatcher] Processing incoming bank alert payload (cleaned length: ${text.length})...`);

  // Ignore outgoing debit receipts (money sent OUT of PalmPay)
  if (/Transfer Successful|successfully sent a transfer|successfully transferred|Airtime Purchase/i.test(text)) {
    console.log('ℹ️ [AlertMatcher] Ignored outgoing debit transfer receipt (not an incoming payment).');
    return { matched: false, reason: 'Ignored debit alert (outgoing transfer)' };
  }

  // 1. Look for reference code pattern: DON-XXXX
  const refMatch = text.match(/DON-[A-Z0-9]{4}/i);
  let matchedRef = refMatch ? refMatch[0].toUpperCase() : null;

  // 2. Extract potential amount: looks for currency or amount numbers
  let detectedAmount = null;
  const amountMatch = text.match(/(?:Received Amount:?|transfer of)\s*(?:NGN|₦)?\s*([0-9,]+(?:\.[0-9]{2})?)/i)
    || text.match(/(?:NGN|₦|Amt|Amount|Credit:?|Received:?)\s*([0-9,]+(?:\.[0-9]{2})?)/i) 
    || text.match(/([0-9,]+(?:\.[0-9]{2})?)\s*(?:NGN|₦)/i);

  if (amountMatch) {
    detectedAmount = parseFloat(amountMatch[1].replace(/,/g, ''));
  }

  // 3. Extract sender name (e.g., "Sender: SOMTOCHUKWU CELESTINE OKONKWO" from PalmPay email)
  let detectedSender = null;
  const senderMatch = text.match(/Sender:\s*([A-Za-z\s]+?)(?:\s*(?:OPay|PalmPay|Kuda|Access|GTBank|Zenith|UBA|First\s*Bank|Moniepoint|Wema|Fidelity|Sterling|Union|FCMB|Standard\s*Chartered|[A-Za-z]+\s*Bank|\b[A-Za-z]+\s*\|\s*\d{3}\*{4}\d{3}|\d{3}\*{4}\d{3}|Received Amount|Date\/Time|$|\n|\r))/i)
    || text.match(/Sender:\s*([A-Za-z\s]{3,60})/i)
    || text.match(/Transfer from\s+([A-Za-z\s]+?)(?:to|\.|\n|\r|Balance|Session|$)/i)
    || text.match(/from\s+([A-Za-z\s]+?)(?:to|\.|\n|\r|Balance|Session|$)/i);
  if (senderMatch) {
    detectedSender = senderMatch[1].trim().replace(/\s+/g, ' ');
    detectedSender = detectedSender.replace(/\s+(OPay|PalmPay|Kuda|Bank|Moniepoint)$/i, '').trim();
  }

  // 4. Extract Session ID or Transaction ID
  const sessionMatch = text.match(/Session ID:\s*([0-9]+)/i);
  const detectedSessionId = sessionMatch ? sessionMatch[1].trim() : null;

  console.log(`[AlertMatcher] Parsed -> Ref: ${matchedRef || 'None'}, Amount: ${detectedAmount || 'None'}, Sender: "${detectedSender || 'None'}", Session: ${detectedSessionId || 'None'}`);

  // Tier 1: Reference code found directly in bank narration/description
  if (matchedRef) {
    const donation = await dbService.getDonationByReference(matchedRef);
    if (donation && donation.status === 'pending') {
      // Check if this donor already has an existing verified record on the board
      const existingVerified = await dbService.findVerifiedDonor({
        sender_bank_name: detectedSender || donation.sender_bank_name,
        whatsapp_number: donation.whatsapp_number
      });

      if (existingVerified) {
        console.log(`🔄 [AlertMatcher:Tier 1] Donor previously verified (${existingVerified.reference_code}) submitted a new pledge (${matchedRef})! Merging transfer into primary record...`);
        const mergedResult = await dbService.mergeAdditionalTransfer(existingVerified.reference_code, {
          additionalAmount: detectedAmount,
          senderBankName: detectedSender || existingVerified.sender_bank_name,
          rawAlert: `Merged repeat pledge ${matchedRef}: ${text.substring(0, 150)}`
        });

        // Ensure primary record has whatsapp_number if pending pledge had it
        if (!mergedResult.record.whatsapp_number && donation.whatsapp_number) {
          await dbService.updateDonorContact(existingVerified.reference_code, {
            whatsapp_number: donation.whatsapp_number
          });
          mergedResult.record.whatsapp_number = donation.whatsapp_number;
        }

        // Clean up redundant pending pledge
        await dbService.deleteDonationByReference(matchedRef);

        dispatchAllConfirmations(mergedResult.record, { isAdditional: true, additionalAmount: detectedAmount });

        const bot = getBotInstance();
        const config = require('../config');
        if (bot && config.telegram.adminChatId) {
          bot.sendMessage(
            config.telegram.adminChatId,
            `🔄 *REPEAT PLEDGE MERGED (Different Ref Code)*\n\n` +
            `• *Donor:* ${mergedResult.record.nickname || mergedResult.record.sender_bank_name}\n` +
            `• *Additional Received:* ₦${Number(detectedAmount).toLocaleString()}\n` +
            `• *New Total Donation:* ₦${Number(mergedResult.record.amount).toLocaleString()}\n\n` +
            `✅ Redundant pledge \`${matchedRef}\` merged into \`${existingVerified.reference_code}\`. Zero duplicate rows.`,
            { parse_mode: 'Markdown' }
          ).catch(() => {});
        }

        return { matched: true, reference: existingVerified.reference_code, status: 'verified', merged: true, donation: mergedResult.record, tier: 1 };
      }

      const result = await dbService.verifyDonation(matchedRef, {
        amount: detectedAmount,
        sender_bank_name: detectedSender,
        rawAlert: `Auto-matched via Ref Code in Alert: ${text.substring(0, 150)}`
      });
      console.log(`✅ [AlertMatcher:Tier 1] Auto-verified donation ${matchedRef} for ${donation.sender_bank_name}!`);
      
      dispatchAllConfirmations(result.record);

      return { matched: true, reference: matchedRef, status: 'verified', donation: result.record, tier: 1 };
    } else if (donation && donation.status === 'verified') {
      // Repeat transfer using the exact reference code -> MERGE!
      console.log(`🔄 [AlertMatcher:Tier 1] Repeat transfer detected for ${matchedRef}! Merging additional ₦${detectedAmount}...`);
      const mergedResult = await dbService.mergeAdditionalTransfer(matchedRef, {
        additionalAmount: detectedAmount,
        senderBankName: detectedSender,
        rawAlert: `Repeat transfer merged: ${text.substring(0, 150)}`
      });

      dispatchAllConfirmations(mergedResult.record, { isAdditional: true, additionalAmount: detectedAmount });

      const bot = getBotInstance();
      const config = require('../config');
      if (bot && config.telegram.adminChatId) {
        bot.sendMessage(
          config.telegram.adminChatId,
          `🔄 *REPEAT TRANSFER MERGED (Same Ref Code)*\n\n` +
          `• *Donor:* ${mergedResult.record.nickname || mergedResult.record.sender_bank_name} (${matchedRef})\n` +
          `• *Additional Received:* ₦${Number(detectedAmount).toLocaleString()}\n` +
          `• *New Total Donation:* ₦${Number(mergedResult.record.amount).toLocaleString()}\n\n` +
          `✅ Single row on public dashboard updated automatically.`,
          { parse_mode: 'Markdown' }
        ).catch(() => {});
      }

      return { matched: true, reference: matchedRef, status: 'verified', merged: true, donation: mergedResult.record, tier: 1 };
    }
  }

  // Tier 2: Check by Sender Name
  if (detectedSender) {
    const all = await dbService.getAllDonations(100);
    const verifiedDonations = all.filter(d => d.status === 'verified');
    const senderWords = detectedSender.toLowerCase().split(/\s+/).filter(w => w.length >= 2);

    // 2a. Check if this sender ALREADY has a verified row on the dashboard -> MERGE!
    const matchedVerified = verifiedDonations.find(d => {
      const dbName = (d.sender_bank_name || `${d.first_name || ''} ${d.last_name || ''}`).toLowerCase();
      const fn = (d.first_name || '').toLowerCase();
      const ln = (d.last_name || '').toLowerCase();

      if (fn && ln && senderWords.includes(fn) && senderWords.includes(ln)) return true;
      if (dbName && (dbName.includes(detectedSender.toLowerCase()) || detectedSender.toLowerCase().includes(dbName))) return true;

      const matchCount = senderWords.filter(w => dbName.includes(w)).length;
      return matchCount >= 2;
    });

    if (matchedVerified) {
      console.log(`🔄 [AlertMatcher:Tier 2] Verified donor "${matchedVerified.sender_bank_name}" transferred again! Merging additional ₦${detectedAmount}...`);
      const mergedResult = await dbService.mergeAdditionalTransfer(matchedVerified.reference_code, {
        additionalAmount: detectedAmount,
        senderBankName: detectedSender,
        rawAlert: `Additional transfer merged: ${text.substring(0, 150)}`
      });

      // Clean up any pending pledge that this donor might have filed prior to this transfer
      const pendingDonations = all.filter(d => d.status === 'pending');
      const redundantPledge = pendingDonations.find(d => {
        const fn = (d.first_name || '').toLowerCase();
        const ln = (d.last_name || '').toLowerCase();
        return fn && ln && senderWords.includes(fn) && senderWords.includes(ln);
      });
      if (redundantPledge) {
        // If the verified record had no whatsapp number, transfer it from the pending pledge!
        if (!mergedResult.record.whatsapp_number && redundantPledge.whatsapp_number) {
          await dbService.updateDonorContact(matchedVerified.reference_code, {
            whatsapp_number: redundantPledge.whatsapp_number
          });
          mergedResult.record.whatsapp_number = redundantPledge.whatsapp_number;
        }
        await dbService.deleteDonationByReference(redundantPledge.reference_code);
      }

      dispatchAllConfirmations(mergedResult.record, { isAdditional: true, additionalAmount: detectedAmount });

      const bot = getBotInstance();
      const config = require('../config');
      if (bot && config.telegram.adminChatId) {
        bot.sendMessage(
          config.telegram.adminChatId,
          `🔄 *REPEAT TRANSFER MERGED (Matched by Name)*\n\n` +
          `• *Donor:* ${mergedResult.record.nickname || mergedResult.record.sender_bank_name} (${mergedResult.record.reference_code})\n` +
          `• *Additional Received:* ₦${Number(detectedAmount).toLocaleString()}\n` +
          `• *New Total Donation:* ₦${Number(mergedResult.record.amount).toLocaleString()}\n\n` +
          `✅ Single row on public dashboard updated (zero duplicates).`,
          { parse_mode: 'Markdown' }
        ).catch(() => {});
      }

      return { matched: true, reference: matchedVerified.reference_code, status: 'verified', merged: true, donation: mergedResult.record, tier: 2 };
    }

    // 2b. If not previously verified, match pending pledge
    const pendingDonations = all.filter(d => d.status === 'pending');
    const matchedByName = pendingDonations.find(d => {
      const dbName = (d.sender_bank_name || `${d.first_name || ''} ${d.last_name || ''}`).toLowerCase();
      const fn = (d.first_name || '').toLowerCase();
      const ln = (d.last_name || '').toLowerCase();

      if (fn && ln && senderWords.includes(fn) && senderWords.includes(ln)) return true;
      if (dbName && (dbName.includes(detectedSender.toLowerCase()) || detectedSender.toLowerCase().includes(dbName))) return true;

      const matchCount = senderWords.filter(w => dbName.includes(w)).length;
      return matchCount >= 2;
    });

    if (matchedByName) {
      const result = await dbService.verifyDonation(matchedByName.reference_code, {
        amount: detectedAmount,
        sender_bank_name: detectedSender,
        rawAlert: `Auto-matched via Name ("${detectedSender}") & Amount (₦${detectedAmount})`
      });
      console.log(`✅ [AlertMatcher:Tier 2] Auto-verified by Name: ${matchedByName.reference_code} (${result.record.sender_bank_name}) with Amount ₦${detectedAmount}!`);
      
      dispatchAllConfirmations(result.record);

      return { matched: true, reference: matchedByName.reference_code, status: 'verified', donation: result.record, tier: 2 };
    }
  }

  // Tier 3: Match single candidate by amount
  if (detectedAmount) {
    const all = await dbService.getAllDonations(20);
    const candidates = all.filter(d => d.status === 'pending' && Math.abs(d.amount - detectedAmount) < 0.01);
    
    if (candidates.length === 1) {
      const candidate = candidates[0];
      const result = await dbService.verifyDonation(candidate.reference_code, `Auto-matched single candidate by Amount (₦${detectedAmount}): ${text.substring(0, 150)}`);
      
      console.log(`✅ [AlertMatcher:Tier 3] Auto-matched single candidate by amount: ${candidate.reference_code}`);
      dispatchAllConfirmations(result.record);

      return { matched: true, reference: candidate.reference_code, status: 'verified', donation: result.record, tier: 3 };
    }
  }

  // Tier 4: Auto-Record Direct Transfer to Database & Live Dashboard
  const isIncomingCredit = 
    /received a transfer/i.test(text) || 
    /Received Amount/i.test(text) || 
    /Credit To/i.test(text) ||
    /Receive Transfer/i.test(text);

  if (detectedAmount && isIncomingCredit) {
    console.log(`⚡ [AlertMatcher:Tier 4] No matching pending pledge. Auto-creating direct verified donation for "${detectedSender || 'Bank Donor'}" (₦${detectedAmount})...`);

    const directRecord = await dbService.createDirectVerifiedDonation({
      sender_bank_name: detectedSender || 'Anonymous Bank Donor',
      amount: detectedAmount,
      remark: detectedSender ? `Transfer from ${detectedSender}` : 'Direct Bank Transfer',
      rawAlert: `Auto-recorded Direct Transfer: ${text.substring(0, 150)}`
    });

    console.log(`✅ [AlertMatcher:Tier 4] Direct donation recorded! Ref: ${directRecord.reference_code}. Live on public dashboard.`);

    const bot = getBotInstance();
    const config = require('../config');
    if (bot && config.telegram.adminChatId) {
      const all = await dbService.getAllDonations(10);
      const pending = all.filter(d => d.status === 'pending' && d.reference_code !== directRecord.reference_code);

      let keyboard = undefined;
      if (pending.length > 0) {
        keyboard = {
          inline_keyboard: pending.map(p => [
            { text: `👉 Link to ${p.nickname || p.sender_bank_name} (${p.reference_code})`, callback_data: `reassign:${directRecord.reference_code}:${p.reference_code}` }
          ])
        };
      }

      const formattedAmount = `${config.bank.currencySymbol}${Number(detectedAmount).toLocaleString()}`;
      const tributeUrl = `${config.baseUrl}/tribute/${directRecord.reference_code}`;

      bot.sendMessage(
        config.telegram.adminChatId,
        `🎉 *DIRECT BANK TRANSFER RECORDED ON DASHBOARD!*\n\n` +
        `• *Amount:* ${formattedAmount}\n` +
        `• *Legal Bank Sender:* ${detectedSender || 'Bank Donor'}\n` +
        `• *Session ID:* \`${detectedSessionId || 'N/A'}\`\n` +
        `• *Public Reference:* \`${directRecord.reference_code}\`\n\n` +
        `🔗 *Tribute Link for Donor:*\n${tributeUrl}\n\n` +
        (pending.length > 0
          ? `💡 _Already visible on public dashboard! If this transfer belongs to a pending donor with a misspelled name, tap below to re-link:_`
          : `💡 _Published live to public dashboard! Share the tribute link above with the sender if they wish to add a nickname or message._`),
        { parse_mode: 'Markdown', reply_markup: keyboard }
      ).catch(() => {});
    }

    return {
      matched: true,
      reference: directRecord.reference_code,
      status: 'verified',
      donation: directRecord,
      tier: 4,
      isDirect: true
    };
  }

  return {
    matched: false,
    reason: 'No unique pending donation found matching the alert parameters',
    parsed: { matchedRef, detectedAmount, detectedSender, detectedSessionId }
  };
}

module.exports = {
  processBankAlert
};

