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

  // 1. Look for reference code pattern: DON-XXXX
  const refMatch = text.match(/DON-[A-Z0-9]{4}/i);
  let matchedRef = refMatch ? refMatch[0].toUpperCase() : null;

  // 2. Extract potential amount: looks for currency or amount numbers
  let detectedAmount = null;
  const amountMatch = text.match(/(?:NGN|₦|Amt|Amount|Credit:?|Received:?)\s*([0-9,]+(?:\.[0-9]{2})?)/i) 
    || text.match(/([0-9,]+(?:\.[0-9]{2})?)\s*(?:NGN|₦)/i);

  if (amountMatch) {
    detectedAmount = parseFloat(amountMatch[1].replace(/,/g, ''));
  }

  console.log(`[AlertMatcher] Parsed Ref: ${matchedRef || 'None found'}, Amount: ${detectedAmount || 'None found'}`);

  // Scenario 1: Reference code found directly in bank narration/description
  if (matchedRef) {
    const donation = await dbService.getDonationByReference(matchedRef);
    if (donation && donation.status === 'pending') {
      const result = await dbService.verifyDonation(matchedRef, `Auto-matched via Bank Alert: ${text.substring(0, 150)}`);
      
      console.log(`✅ [AlertMatcher] Auto-verified donation ${matchedRef} for ${donation.sender_bank_name}!`);
      
      // Dispatch all notifications immediately
      const bot = getBotInstance();
      dispatchAllConfirmations(result.record, bot);

      return {
        matched: true,
        reference: matchedRef,
        status: 'verified',
        donation: result.record
      };
    } else if (donation && donation.status === 'verified') {
      return {
        matched: true,
        reference: matchedRef,
        status: 'already_verified',
        donation
      };
    }
  }

  // Scenario 2: Search by amount & pending status if no exact reference code
  if (detectedAmount) {
    const all = await dbService.getAllDonations(20);
    const candidates = all.filter(d => d.status === 'pending' && Math.abs(d.amount - detectedAmount) < 0.01);
    
    if (candidates.length === 1) {
      const candidate = candidates[0];
      const result = await dbService.verifyDonation(candidate.reference_code, `Auto-matched via Amount (₦${detectedAmount}): ${text.substring(0, 150)}`);
      
      console.log(`✅ [AlertMatcher] Auto-matched single candidate by amount: ${candidate.reference_code}`);
      const bot = getBotInstance();
      dispatchAllConfirmations(result.record, bot);

      return {
        matched: true,
        reference: candidate.reference_code,
        status: 'verified',
        donation: result.record
      };
    }
  }

  return {
    matched: false,
    reason: 'No unique pending donation found matching the alert parameters',
    parsed: { matchedRef, detectedAmount }
  };
}

module.exports = {
  processBankAlert
};

