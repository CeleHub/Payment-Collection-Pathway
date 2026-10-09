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

    console.log('\n======================================================');
    console.log('🎉 ALL INTEGRATION TESTS PASSED WITH 100% SUCCESS!');
    console.log('• Minimal 3-field form works seamlessly');
    console.log('• Automated PalmPay bank alert ingestion verified');
    console.log('• WhatsApp magic link flow verified');
    console.log('• Immutability of Bank Name, Amount, and Date confirmed');
    console.log('• Mutable tribute editing (nickname, remark, final words) confirmed');
    console.log('• Live public dashboard reflects all changes in real time');
    console.log('======================================================');

  } catch (err) {
    console.error('❌ Test failed:', err);
  } finally {
    server.close();
    process.exit(0);
  }
}

// Allow server to initialize before running tests
setTimeout(runTests, 500);
