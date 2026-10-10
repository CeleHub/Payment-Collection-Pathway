const http = require('http');
const { EventEmitter } = require('events');

process.env.DATABASE_URL = '';
process.env.ADMIN_PIN = '7788';
process.env.HONOREE_NAME = 'Jafino';

const { app } = require('../src/server');
const config = require('../src/config');
const { dbService } = require('../src/db');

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
  });
}

async function runTests() {
  console.log('🧪 Starting Anonymous & Privacy Hardening Verification Suite...');

  try {
    // 1. Create a public donation pledge with is_anonymous = true
    console.log('\n--- Test 1: Creating Anonymous Pledge ---');
    const testLastName = `AnonTest_${Date.now()}`;
    const testPhone = `080${Math.floor(10000000 + Math.random() * 90000000)}`;
    const pledgeRes = await request('POST', '/api/donations/pledge', {
      first_name: 'David',
      last_name: testLastName,
      whatsapp_number: testPhone,
      is_anonymous: true
    });
    console.log('Pledge response status:', pledgeRes.status, pledgeRes.body);

    if (pledgeRes.status !== 201 || !pledgeRes.body.data?.anonymous_code) {
      throw new Error('Failed to create anonymous pledge or assign code');
    }
    const anonCode = pledgeRes.body.data.anonymous_code;
    const refCode = pledgeRes.body.data.reference_code;
    console.log(`✅ Pledge created with ref: ${refCode}, anon code: ${anonCode}`);

    // Verify donation
    await dbService.verifyDonation(refCode, { amount: 5000, rawAlert: 'Alert for David' });

    // 2. Check public dashboard feed
    console.log('\n--- Test 2: Checking Public Dashboard Feed Masking ---');
    const pubRes = await request('GET', '/api/donations/public');
    const found = pubRes.body.donations?.find(d => d.reference_code === refCode);
    console.log('Public record found:', found);

    if (!found) throw new Error('Donation not found in public feed');
    if (found.sender_bank_name !== `Anonymous User ${anonCode}`) {
      throw new Error(`Public name not masked properly! Expected "Anonymous User ${anonCode}", got: "${found.sender_bank_name}"`);
    }
    if (found.nickname !== '') {
      throw new Error(`Privacy Leak: Anonymous donor nickname should be empty on public board, got: "${found.nickname}"`);
    }
    console.log('✅ Real legal bank name and nickname are masked completely on public dashboard!');

    // 2b. Check tribute GET endpoint: nickname must NOT default to first name
    const tributeGetRes = await request('GET', `/api/donations/tribute/${refCode}`);
    if (tributeGetRes.body.donation?.nickname === 'David') {
      throw new Error('Privacy Leak: Tribute endpoint defaulted anonymous nickname to first name "David"');
    }
    console.log('✅ Tribute endpoint does not default nickname to first name for anonymous donor!');

    // 3. Donor tries to un-anonymize via PUT /api/donations/tribute/:ref
    console.log('\n--- Test 3: Checking Donor Link Immutability for Anonymity ---');
    const tributePutRes = await request('PUT', `/api/donations/tribute/${refCode}`, {
      nickname: 'SuperDave',
      final_words: 'Rest well Jafino',
      is_anonymous: false // User tries to un-anonymize on tribute page
    });
    console.log('Tribute PUT status:', tributePutRes.status, tributePutRes.body);

    const checkRecord = await dbService.getDonationByReference(refCode);
    if (!checkRecord.is_anonymous) {
      throw new Error('Security Breach: Donor was able to change anonymity on personal link!');
    }
    console.log('✅ Donor cannot alter anonymity on personal link! is_anonymous remained true.');

    // 4. Admin toggles anonymity via POST /api/admin/toggle-anonymous/:ref
    // Obtain 2FA admin session token
    const authRes = await request('POST', '/api/admin/auth', { pin: config.adminPin || '7788' });
    const verifyRes = await request('POST', '/api/admin/verify-otp', { otpToken: authRes.body.otpToken, otp: authRes.body.testOtp });
    const adminToken = verifyRes.body.token;

    console.log('\n--- Test 4: Admin Toggles Anonymity Status ---');
    const toggleRes = await request('POST', `/api/admin/toggle-anonymous/${refCode}`, null, {
      'x-admin-token': adminToken
    });
    console.log('Admin toggle response:', toggleRes.status, toggleRes.body);
    if (toggleRes.status !== 200 || toggleRes.body.donation?.is_anonymous !== false) {
      throw new Error('Admin toggle failed to switch to public');
    }
    console.log('✅ Admin successfully unmasked donation upon request!');

    // Check public dashboard feed again (unmasked)
    const pubRes2 = await request('GET', '/api/donations/public');
    const found2 = pubRes2.body.donations?.find(d => d.reference_code === refCode);
    if (found2.is_anonymous) {
      throw new Error('Expected unmasked donation to appear public');
    }
    console.log('✅ Unmasked donation correctly displays on public feed.');

    // Toggle back to anonymous
    const toggleBackRes = await request('POST', `/api/admin/toggle-anonymous/${refCode}`, null, {
      'x-admin-token': adminToken
    });
    console.log('Admin toggle back response:', toggleBackRes.status, toggleBackRes.body);
    if (toggleBackRes.status !== 200 || toggleBackRes.body.donation?.is_anonymous !== true) {
      throw new Error('Admin toggle back to anonymous failed');
    }
    console.log('✅ Admin successfully re-anonymized donation!');

    // 5. Test Changing Mind While Pending (In-Place Update of Pending Pledge)
    console.log('\n--- Test 5: Changing Mind Before Transfer (In-Place Update) ---');
    const mindPhone = `081${Math.floor(10000000 + Math.random() * 90000000)}`;
    const mindLastName = `MindChange_${Date.now()}`;
    
    // Step 5a: Pledges anonymously
    const pledge1 = await request('POST', '/api/donations/pledge', {
      first_name: 'Samuel',
      last_name: mindLastName,
      whatsapp_number: mindPhone,
      is_anonymous: true
    });
    if (pledge1.status !== 201 || !pledge1.body.data?.is_anonymous) {
      throw new Error('Step 5a failed: expected anonymous pledge');
    }
    const mindRef = pledge1.body.data.reference_code;
    const initialAnonCode = pledge1.body.data.anonymous_code;
    console.log(`✅ Step 5a: Initial anonymous pledge created: ${mindRef} (${initialAnonCode})`);

    // Step 5b: Changes mind, unchecks anonymous before transferring
    const pledge2 = await request('POST', '/api/donations/pledge', {
      first_name: 'Samuel',
      last_name: mindLastName,
      whatsapp_number: mindPhone,
      is_anonymous: false
    });
    if (pledge2.status !== 201 || pledge2.body.data.reference_code !== mindRef) {
      throw new Error(`Step 5b failed: expected in-place update with same reference code ${mindRef}, got ${pledge2.body.data?.reference_code}`);
    }
    if (pledge2.body.data.is_anonymous !== false) {
      throw new Error('Step 5b failed: expected is_anonymous to update to false');
    }
    console.log(`✅ Step 5b: Pledge updated in-place to non-anonymous with identical ref: ${mindRef}`);

    // Step 5c: Changes mind again, re-checks anonymous (should reuse initial anonymous code)
    const pledge3 = await request('POST', '/api/donations/pledge', {
      first_name: 'Samuel',
      last_name: mindLastName,
      whatsapp_number: mindPhone,
      is_anonymous: true
    });
    if (pledge3.body.data.reference_code !== mindRef) {
      throw new Error(`Step 5c failed: reference code changed!`);
    }
    if (pledge3.body.data.is_anonymous !== true || pledge3.body.data.anonymous_code !== initialAnonCode) {
      throw new Error(`Step 5c failed: expected reuse of anonymous code ${initialAnonCode}, got ${pledge3.body.data?.anonymous_code}`);
    }
    console.log(`✅ Step 5c: Pledge updated in-place back to anonymous, reusing identical code: ${initialAnonCode}`);

    // 6. Clean up
    await request('POST', `/api/admin/delete/${refCode}`, null, {
      'x-admin-token': adminToken
    });
    await request('POST', `/api/admin/delete/${mindRef}`, null, {
      'x-admin-token': adminToken
    });

    console.log('\n🎉 ALL ANONYMOUS & PRIVACY TESTS PASSED WITH 100% SUCCESS!\n');
    process.exit(0);
  } catch (err) {
    console.error('❌ Test failed:', err);
    process.exit(1);
  }
}

runTests();
