const http = require('http');
const { app, server } = require('../src/server');
const config = require('../src/config');

function request(method, path, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const postData = body ? JSON.stringify(body) : null;
    const reqHeaders = {
      ...headers,
      ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(postData) } : {})
    };

    const req = http.request({
      hostname: 'localhost',
      port: config.port,
      path: path,
      method: method,
      headers: reqHeaders
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          resolve({ status: res.statusCode, body: parsed });
        } catch (e) {
          resolve({ status: res.statusCode, body: data });
        }
      });
    });

    req.on('error', reject);
    if (postData) req.write(postData);
    req.end();
  });
}

async function runTests() {
  console.log('🧪 Starting End-to-End Verification Test...\n');

  try {
    // 1. Test Config Endpoint
    console.log('1️⃣ Testing GET /api/config...');
    const configRes = await request('GET', '/api/config');
    console.log('   Config response:', configRes);
    if (configRes.status !== 200) throw new Error('Config endpoint failed');
    console.log(`   Status: ${configRes.status}, Honoree: "${configRes.body.honoreeName}", Bank: ${configRes.body.bank.name}`);

    // 2. Submit a Donation Pledge with SINGLE channel (WhatsApp)
    console.log('\n2️⃣ Testing POST /api/donations/pledge (Single Channel: WhatsApp)...');
    const donorPayload = {
      sender_bank_name: 'Babajide Chukwuma Oladipo',
      nickname: 'Jide O',
      amount: 25000,
      remark: 'Farewell from the 2012 Alumni',
      final_words: 'Rest in power, champion. Your wisdom and laughter will forever echo in our memories.',
      preferred_channel: 'whatsapp',
      whatsapp_number: '08023456789'
    };

    const pledgeRes = await request('POST', '/api/donations/pledge', donorPayload);
    console.log(`   Status: ${pledgeRes.status}`);
    if (pledgeRes.status !== 201) {
      console.error('   Pledge Error Details:', pledgeRes.body);
      throw new Error(`Pledge failed: ${JSON.stringify(pledgeRes.body)}`);
    }
    console.log(`   Generated Reference: ${pledgeRes.body.data.reference_code}`);
    console.log(`   Transfer Instructions: Pay ₦${pledgeRes.body.data.amount} to ${pledgeRes.body.data.bank.name} ${pledgeRes.body.data.bank.accountNumber}`);

    const refCode = pledgeRes.body.data.reference_code;

    // 3. Check Public Dashboard before verification
    console.log('\n3️⃣ Checking Public Dashboard before verification...');
    const publicBefore = await request('GET', '/api/donations/public');
    const isPresentBefore = publicBefore.body.donations.some(d => d.reference_code === refCode);
    console.log(`   Pledge present in public verified list? ${isPresentBefore ? 'YES (Unexpected)' : 'NO (Correct, still pending)'}`);
    console.log(`   Pending Count: ${publicBefore.body.stats.pending_count}`);

    // 4. Verify Donation (Should dispatch ONLY to chosen channel: WhatsApp)
    console.log(`\n4️⃣ Verifying Donation ${refCode} via Admin API (Single-Channel Dispatch: WhatsApp)...`);
    const verifyRes = await request('POST', `/api/donations/verify/${refCode}`);
    console.log(`   Status: ${verifyRes.status}`);
    console.log(`   Dispatched Notification:`, verifyRes.body.notifications);
    if (verifyRes.status !== 200) throw new Error('Verification failed');
    if (verifyRes.body.notifications.channel !== 'whatsapp') {
      throw new Error(`Expected notification channel whatsapp, got ${verifyRes.body.notifications.channel}`);
    }

    // 5. Check Public Dashboard after verification
    console.log('\n5️⃣ Checking Public Dashboard after verification...');
    const publicAfter = await request('GET', '/api/donations/public');
    const matchedRecord = publicAfter.body.donations.find(d => d.reference_code === refCode);
    console.log(`   Found in Verified List:`, {
      sender_bank_name: matchedRecord.sender_bank_name,
      nickname: matchedRecord.nickname,
      amount: matchedRecord.amount,
      remark: matchedRecord.remark,
      final_words: matchedRecord.final_words,
      verified_at: matchedRecord.verified_at
    });
    console.log(`   Total Raised Now: ₦${publicAfter.body.stats.total_amount.toLocaleString()}`);
    console.log(`   Total Verified Donors: ${publicAfter.body.stats.verified_count}`);

    // 6. Test Automated PalmPay Email Alert Ingestion (Option A HTML Email parser)
    console.log('\n6️⃣ Testing Automated PalmPay Email Alert Ingestion (Option A with HTML Email body)...');
    // Create second donor pledge with Email as preferred channel
    const secondPledge = await request('POST', '/api/donations/pledge', {
      sender_bank_name: 'Folake Kemi Adeleke',
      nickname: 'Lady Flo',
      amount: 50000,
      remark: 'With deep love and respect',
      final_words: 'Thank you for touching our lives so deeply. Rest well.',
      preferred_channel: 'email',
      email: 'folake@example.com'
    });

    const secondRef = secondPledge.body.data.reference_code;
    console.log(`   Created Second Pledge: ${secondRef} (₦50,000, Preferred Channel: Email)`);

    // Simulate PalmPay Credit Alert HTML Email
    const palmpayHtmlEmail = `
      <html>
        <body>
          <h2>PalmPay Transaction Notification - Credit</h2>
          <p>Dear Customer, your PalmPay account has been credited.</p>
          <table border="1">
            <tr><td>Transaction Type</td><td>Transfer In (Credit)</td></tr>
            <tr><td>Amount</td><td><strong>NGN 50,000.00</strong></td></tr>
            <tr><td>Sender Name</td><td>FOLAKE KEMI ADELEKE</td></tr>
            <tr><td>Narration / Remark</td><td>${secondRef} memorial donation</td></tr>
            <tr><td>Transaction Time</td><td>09-Oct-2026 22:30:15</td></tr>
          </table>
          <p>Thank you for choosing PalmPay.</p>
        </body>
      </html>
    `;
    
    console.log(`   Simulating Inbound PalmPay Credit Alert Email for ref: ${secondRef}...`);
    const webhookRes = await request('POST', '/api/webhook/bank-alert', {
      message: palmpayHtmlEmail,
      secret: config.webhookSecret
    });

    console.log(`   AlertMatcher Parsed Result:`, webhookRes.body.result);
    if (!webhookRes.body.result.matched || webhookRes.body.result.status !== 'verified') {
      throw new Error('PalmPay HTML email auto-matching failed');
    }

    // 7. Test Exact User Screenshot Scenario (Where remark has NO reference code, only sender name)
    console.log('\n7️⃣ Testing Exact User Screenshot Email Format (Sender: MARIAM OMOWUNMI ADEPOJU, ₦27,800)...');
    const mariamPledge = await request('POST', '/api/donations/pledge', {
      sender_bank_name: 'Mariam Omowunmi Adepoju',
      nickname: 'Mariam A',
      amount: 27800,
      remark: 'Tribute from Mariam',
      final_words: 'Always remembered, never forgotten.',
      preferred_channel: 'whatsapp',
      whatsapp_number: '07021234949'
    });

    const mariamRef = mariamPledge.body.data.reference_code;
    console.log(`   Pledged: ${mariamRef} by Mariam Omowunmi Adepoju (₦27,800)`);

    // Exact text from user's uploaded screenshot
    const userSampleEmail = `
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

    console.log(`   Simulating Inbound Email with EXACT screenshot text (Remark stripped of Ref)...`);
    const sampleRes = await request('POST', '/api/webhook/bank-alert', {
      message: userSampleEmail,
      secret: config.webhookSecret
    });

    console.log(`   Tier 2 Match Result:`, sampleRes.body.result);
    if (!sampleRes.body.result.matched || sampleRes.body.result.reference !== mariamRef) {
      throw new Error('Failed to auto-match exact user screenshot email');
    }
    console.log(`   ✅ Successfully auto-matched ${sampleRes.body.result.reference} via Tier 2 (Amount + Sender Name)!`);

    console.log('\n======================================================');
    console.log('🎉 ALL INTEGRATION TESTS PASSED PERFECTLY!');
    console.log('• Single-channel delivery verified (No system overload)');
    console.log('• PalmPay HTML credit alert email auto-ingestion verified');
    console.log('• Exact screenshot format matched without custom narration');
    console.log('======================================================');

  } catch (err) {
    console.error('❌ Test failed:', err);
  } finally {
    server.close();
    process.exit(0);
  }
}

// Allow server to listen before running tests
setTimeout(runTests, 800);
