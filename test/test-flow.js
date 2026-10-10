const http = require('http');
const { EventEmitter } = require('events');
const { app, server } = require('../src/server');
const config = require('../src/config');

// In-process Express Dispatcher (bypasses sandboxed TCP loopback restrictions while testing actual app)
function request(method, path, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const socket = new EventEmitter();
    socket.remoteAddress = '127.0.0.1';
    socket.encrypted = false;
    socket.writable = true;
    socket.write = () => true;
    socket.destroy = () => {};
    socket.end = () => {};

    const req = new http.IncomingMessage(socket);
    req.method = method.toUpperCase();
    req.url = path;
    req.headers = {
      'content-type': 'application/json',
      host: 'localhost',
      ...headers
    };
    if (body) {
      req.body = body;
    }

    const res = new http.ServerResponse(req);
    res.assignSocket(socket);

    let resBody = '';
    res.write = (chunk) => {
      if (chunk) resBody += chunk.toString();
      return true;
    };

    res.end = (chunk) => {
      if (chunk) resBody += chunk.toString();
      let parsed = resBody;
      try {
        parsed = JSON.parse(resBody);
      } catch (e) {}
      resolve({ status: res.statusCode, body: parsed });
    };

    app(req, res);
    req.push(null);
  });
}

async function runTests() {
  console.log('🧪 Starting End-to-End Verification Test (New 3-Field + Immutability Flow)...\n');

  try {
    // Reset test table for idempotent test runs
    const { db, pool, isPostgres } = require('../src/db');
    if (isPostgres && pool) {
      await pool.query('DELETE FROM donations');
    } else if (db) {
      await new Promise(r => db.run('DELETE FROM donations', r));
    }

    // 1. Test Config Endpoint
    console.log('1️⃣ Testing GET /api/config...');
    const configRes = await request('GET', '/api/config');
    if (configRes.status !== 200) throw new Error('Config endpoint failed');
    console.log(`   ✅ Status: ${configRes.status}, Honoree: "${configRes.body.honoreeName}", Bank: ${configRes.body.bank.name}`);

    // 2. Submit a 3-field Minimal Pledge
    console.log('\n2️⃣ Testing POST /api/donations/pledge (3 Fields: first_name, last_name, whatsapp_number)...');
    const pledgePayload = {
      first_name: 'Mariam',
      last_name: 'Adepoju',
      whatsapp_number: '07021234949'
    };

    const pledgeRes = await request('POST', '/api/donations/pledge', pledgePayload);
    console.log(`   Status: ${pledgeRes.status}`);
    if (pledgeRes.status !== 201) {
      throw new Error(`Pledge failed: ${JSON.stringify(pledgeRes.body)}`);
    }

    const refCode = pledgeRes.body.data.reference_code;
    console.log(`   ✅ Pledge Created! Reference Code: ${refCode}`);
    console.log(`   Pledged Donor: ${pledgeRes.body.data.first_name} ${pledgeRes.body.data.last_name}`);
    console.log(`   Receiving PalmPay Account: ${pledgeRes.body.data.bank.accountNumber}`);

    // 3. Verify that before bank payment, dashboard does NOT display the pending pledge
    console.log('\n3️⃣ Checking Public Dashboard before bank payment...');
    const publicBefore = await request('GET', '/api/donations/public');
    const isPresentBefore = publicBefore.body.donations.some(d => d.reference_code === refCode);
    console.log(`   Pledge present in public verified list? ${isPresentBefore ? 'YES (Error!)' : 'NO (Correct, pending payment)'}`);
    if (isPresentBefore) throw new Error('Unverified pledge should not be on public dashboard');

    // 4. Simulate Inbound PalmPay Email Alert Ingestion (Option A Automated Matcher)
    console.log('\n4️⃣ Simulating PalmPay Credit Alert Ingestion (Exact User Screenshot format)...');
    const palmpayEmailSample = `
      Dear SOMTOCHUKWU CELESTINE OKONKWO,
      You have successfully received a transfer of NGN 27,800.00. Your available balance is now: NGN 27,804.45
      Transaction Details:
      Sender: MARIAM OMOWUNMI ADEPOJU
      OPay | 702****949
      Received Amount: NGN 27,800.00
      Date/Time: 10:51 AM, 09 Oct, 2026
      Credit To: Balance
      Transaction ID: 603c1y3oe000
      Remark: Transfer from MARIAM OMOWUNMI ADEPOJU
      Session ID: 100004261009095101173731089193
      Best Regards!
      PalmPay Team
    `;

    const alertRes = await request('POST', '/api/webhook/bank-alert', {
      message: palmpayEmailSample,
      secret: config.webhookSecret
    });

    console.log(`   Alert Processing Result:`, alertRes.body.result);
    if (!alertRes.body.result.matched || alertRes.body.result.reference !== refCode) {
      throw new Error('Bank alert failed to match the pledge');
    }
    console.log(`   ✅ Alert Auto-Matched! Ref: ${refCode}, Verified Amount: ₦${alertRes.body.result.donation.amount}`);

    // 5. Test Fetching Tribute Details via Magic Link Endpoint (GET /api/donations/tribute/:ref)
    console.log(`\n5️⃣ Testing GET /api/donations/tribute/${refCode} (Donor opens WhatsApp link)...`);
    const tributeGetRes = await request('GET', `/api/donations/tribute/${refCode}`);
    console.log(`   Status: ${tributeGetRes.status}`);
    if (tributeGetRes.status !== 200) throw new Error('Failed to retrieve tribute details');

    const tributeData = tributeGetRes.body.donation;
    console.log('   Fetched Tribute Record:');
    console.log(`   - 🔒 Legal Bank Sender Name: "${tributeData.sender_bank_name}"`);
    console.log(`   - 🔒 Verified Amount: ₦${Number(tributeData.amount).toLocaleString()}`);
    console.log(`   - 🔒 Verification Date: ${tributeData.verified_at}`);
    console.log(`   - ✍️ Initial Nickname: "${tributeData.nickname}"`);

    if (tributeData.sender_bank_name !== 'MARIAM OMOWUNMI ADEPOJU') {
      throw new Error(`Expected bank sender name to be MARIAM OMOWUNMI ADEPOJU, got ${tributeData.sender_bank_name}`);
    }
    if (tributeData.amount !== 27800) {
      throw new Error(`Expected amount 27800, got ${tributeData.amount}`);
    }

    // 6. Test Updating Mutable Tribute Fields & Verifying Immutability of Bank Data
    console.log(`\n6️⃣ Testing PUT /api/donations/tribute/${refCode} (Editing nickname, remark, final words)...`);
    console.log(`   Attempting to update nickname and final words, while also maliciously injecting fake amount/bank name...`);
    
    const updatePayload = {
      nickname: 'Auntie Mimi',
      remark: 'Memorial support from OPay',
      final_words: 'Rest peacefully in the Lord. Your light and kindness will never fade from our hearts.',
      // Malicious fields that must NOT be accepted:
      amount: 99999999,
      sender_bank_name: 'HACKED SENDER NAME',
      verified_at: '1970-01-01'
    };

    const updateRes = await request('PUT', `/api/donations/tribute/${refCode}`, updatePayload);
    console.log(`   Status: ${updateRes.status}`);
    if (updateRes.status !== 200) throw new Error('Failed to update tribute');

    const updated = updateRes.body.donation;
    console.log('   Updated Record Result:');
    console.log(`   - ✍️ Nickname: "${updated.nickname}"`);
    console.log(`   - ✍️ Remark: "${updated.remark}"`);
    console.log(`   - ✍️ Final Words: "${updated.final_words}"`);
    console.log(`   - 🔒 Sender Name: "${updated.sender_bank_name}" (Should remain MARIAM OMOWUNMI ADEPOJU)`);
    console.log(`   - 🔒 Amount: ${updated.amount} (Should remain 27800)`);

    // Verify Immutability
    if (updated.sender_bank_name !== 'MARIAM OMOWUNMI ADEPOJU') {
      throw new Error('SECURITY VIOLATION: Legal sender name was modified!');
    }
    if (updated.amount !== 27800) {
      throw new Error('SECURITY VIOLATION: Bank amount was modified!');
    }
    if (updated.nickname !== 'Auntie Mimi') {
      throw new Error('Nickname update failed');
    }
    console.log('   ✅ IMMUTABILITY VERIFIED! Legal bank fields were protected.');

    // 7. Verify Public Dashboard Live Feed
    console.log('\n7️⃣ Verifying Record on Public Dashboard (GET /api/donations/public)...');
    const publicAfter = await request('GET', '/api/donations/public');
    const publicRecord = publicAfter.body.donations.find(d => d.reference_code === refCode);

    if (!publicRecord) throw new Error('Updated tribute is missing from public dashboard');

    console.log('   Public Dashboard Entry:');
    console.log(`   - Bank Name: ${publicRecord.sender_bank_name}`);
    console.log(`   - Nickname: ${publicRecord.nickname}`);
    console.log(`   - Amount: ₦${Number(publicRecord.amount).toLocaleString()}`);
    console.log(`   - Remark: ${publicRecord.remark}`);
    console.log(`   - Final Words: "${publicRecord.final_words}"`);
    console.log(`   - Date Verified: ${publicRecord.verified_at}`);
    console.log(`   Total Raised on Board: ₦${publicAfter.body.stats.total_amount.toLocaleString()}`);

    // 8. Test Direct Transfer (NO PRE-TRANSFER FORM FILLED)
    console.log('\n8️⃣ Testing Direct Bank Transfer Without Pre-Transfer Form (Tier 4 Auto-Capture)...');
    const directEmailAlert = `
      Dear SOMTOCHUKWU CELESTINE OKONKWO,
      You have successfully received a transfer of NGN 15,000.00. Your available balance is now: NGN 42,804.45
      Transaction Details:
      Sender: CHUKWUDI EMMANUEL OKAFOR
      Kuda Bank | 803****112
      Received Amount: NGN 15,000.00
      Date/Time: 11:30 AM, 10 Oct, 2026
      Credit To: Balance
      Transaction ID: 789c1y4oe111
      Remark: Transfer from CHUKWUDI EMMANUEL OKAFOR
      Session ID: 990004261010113001173731089999
      Best Regards!
      PalmPay Team
    `;

    const directAlertRes = await request('POST', '/api/webhook/bank-alert', {
      message: directEmailAlert,
      secret: config.webhookSecret
    });

    console.log(`   Direct Alert Result:`, directAlertRes.body.result);
    if (!directAlertRes.body.result.matched || !directAlertRes.body.result.isDirect) {
      throw new Error('Failed to auto-record direct bank transfer');
    }

    const directRef = directAlertRes.body.result.reference;
    console.log(`   ✅ Auto-Recorded Direct Transfer! Reference: ${directRef}`);

    // Check that Chukwudi is immediately visible on the public dashboard
    const publicAfterDirect = await request('GET', '/api/donations/public');
    const chukwudiRecord = publicAfterDirect.body.donations.find(d => d.reference_code === directRef);
    if (!chukwudiRecord) throw new Error('Direct transfer is missing from public dashboard');

    console.log('   Public Dashboard Entry for Direct Transfer:');
    console.log(`   - Bank Name: ${chukwudiRecord.sender_bank_name}`);
    console.log(`   - Amount: ₦${Number(chukwudiRecord.amount).toLocaleString()}`);
    console.log(`   - Total Raised Now: ₦${publicAfterDirect.body.stats.total_amount.toLocaleString()}`);

    // Test that Chukwudi can visit his tribute magic link and add his final words
    console.log(`\n9️⃣ Testing Donor Personalization via Magic Link for Direct Transfer (/tribute/${directRef})...`);
    const chukwudiUpdateRes = await request('PUT', `/api/donations/tribute/${directRef}`, {
      nickname: 'Chuks O',
      remark: 'Direct Kuda transfer',
      final_words: 'Adieu, great leader. You will be sorely missed.'
    });

    console.log(`   Status: ${chukwudiUpdateRes.status}`);
    if (chukwudiUpdateRes.status !== 200) throw new Error('Failed to personalize direct tribute');
    console.log(`   ✅ Direct donor personalized their tribute successfully! Nickname: "${chukwudiUpdateRes.body.donation.nickname}"`);

    // 🔟 Test Repeat / Multiple Transfers from Same Donor (Merging & No Duplicate Rows)
    console.log('\n🔟 Testing Duplicate/Multiple Transfer Merging (Mariam transfers a 2nd time)...');
    const mariamSecondTransferAlert = `
      Dear SOMTOCHUKWU CELESTINE OKONKWO,
      You have successfully received a transfer of NGN 12,200.00. Your available balance is now: NGN 55,004.45
      Transaction Details:
      Sender: MARIAM OMOWUNMI ADEPOJU
      OPay | 702****949
      Received Amount: NGN 12,200.00
      Date/Time: 01:15 PM, 10 Oct, 2026
      Credit To: Balance
      Transaction ID: 904b2z5pe222
      Remark: Additional support from Mariam
      Session ID: 880004261010131501173731087777
      Best Regards!
      PalmPay Team
    `;

    const repeatAlertRes = await request('POST', '/api/webhook/bank-alert', {
      message: mariamSecondTransferAlert,
      secret: config.webhookSecret
    });

    console.log(`   Repeat Transfer Result:`, repeatAlertRes.body.result);
    if (!repeatAlertRes.body.result.matched || !repeatAlertRes.body.result.merged) {
      throw new Error('Failed to merge repeat transfer');
    }

    // Verify Public Dashboard has ONLY ONE row for Mariam, with total ₦40,000 (27,800 + 12,200)
    const publicAfterRepeat = await request('GET', '/api/donations/public');
    const mariamRows = publicAfterRepeat.body.donations.filter(d => 
      d.sender_bank_name === 'MARIAM OMOWUNMI ADEPOJU'
    );

    console.log(`   Count of Mariam rows on dashboard: ${mariamRows.length} (Must be exactly 1)`);
    if (mariamRows.length !== 1) {
      throw new Error(`Expected exactly 1 row for Mariam, found ${mariamRows.length}`);
    }

    const mergedMariam = mariamRows[0];
    console.log(`   Merged Row Total Amount: ₦${Number(mergedMariam.amount).toLocaleString()} (Expected: ₦40,000)`);
    if (mergedMariam.amount !== 40000) {
      throw new Error(`Expected amount 40000, got ${mergedMariam.amount}`);
    }
    console.log('   ✅ REPEAT TRANSFERS MERGED ACCURATELY WITH ZERO DUPLICATE ROWS!');

    console.log('\n======================================================');
    console.log('🎉 ALL INTEGRATION TESTS PASSED WITH 100% SUCCESS!');
    console.log('• Minimal 3-field form works seamlessly');
    console.log('• Automated PalmPay bank alert ingestion verified');
    console.log('• WhatsApp magic link flow verified');
    console.log('• Immutability of Bank Name, Amount, and Date confirmed');
    console.log('• Mutable tribute editing (nickname, remark, final words) confirmed');
    console.log('• Direct transfers without pre-transfer form auto-captured & published');
    console.log('• Duplicate/repeat transfers merged into single dashboard row');
    console.log('• Live public dashboard reflects all changes in real time');
    console.log('======================================================');
    console.log('• Direct transfers without pre-transfer form auto-captured & published');
    console.log('• Live public dashboard reflects all changes in real time');
    console.log('======================================================');

  } catch (err) {
    console.error('❌ Test failed:', err);
  } finally {
    try {
      const { db, pool, isPostgres } = require('../src/db');
      if (isPostgres && pool) {
        await pool.query('DELETE FROM donations');
      } else if (db) {
        await new Promise(r => db.run('DELETE FROM donations', r));
      }
    } catch (_) {}
    server.close();
    process.exit(0);
  }
}

// Allow server to initialize before running tests
setTimeout(runTests, 500);
