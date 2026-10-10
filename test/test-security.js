const http = require('http');
const { EventEmitter } = require('events');
const { app, server } = require('../src/server');
const { dbService } = require('../src/db');
const config = require('../src/config');

function request(method, path, body = null, headers = {}) {
  return new Promise((resolve) => {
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
      resolve({ status: res.statusCode, headers: res.getHeaders(), body: parsed });
    };

    app(req, res);
    req.push(null);
  });
}

async function runSecurityAudit() {
  console.log('🔒 ============================================================');
  console.log('🛡️  PAYMENT COLLECTION & TRIBUTE PATHWAY: SECURITY AUDIT SUITE');
  console.log('🔒 ============================================================\n');

  let passed = 0;
  let total = 0;

  function assert(condition, testName) {
    total++;
    if (condition) {
      console.log(`✅ [PASS] ${testName}`);
      passed++;
    } else {
      console.error(`❌ [FAIL] ${testName}`);
      process.exitCode = 1;
    }
  }

  // --- VECTOR 1: DATABASE CREDENTIALS & SENSITIVE FILE LEAKAGE ---
  console.log('--- 1. Testing Credential Isolation & Environment Protection ---');
  
  // 1.1 Direct .env probe
  const envRes = await request('GET', '/.env');
  assert(envRes.status === 404, 'Direct request to /.env is blocked (404 Not Found)');

  // 1.2 Path traversal to .env
  const traversalRes = await request('GET', '/../.env');
  assert(traversalRes.status === 404, 'Path traversal probe /../.env is blocked (404 Not Found)');

  // 1.3 Git repository probe
  const gitRes = await request('GET', '/.git/config');
  assert(gitRes.status === 404, 'Dotfile probe /.git/config is blocked (404 Not Found)');

  // 1.4 Public config leaks check
  const configRes = await request('GET', '/api/config');
  const configStr = JSON.stringify(configRes.body);
  assert(
    !configStr.includes('postgres') &&
    !configStr.includes('neon.tech') &&
    !configStr.includes('DATABASE_URL') &&
    !configStr.includes('ADMIN_PIN') &&
    !configStr.includes(config.adminPin || '7788'),
    'Public /api/config does NOT expose DATABASE_URL, Neon host, or Admin PIN'
  );

  // 1.5 Security headers verification
  const dashRes = await request('GET', '/dashboard');
  assert(dashRes.headers['x-content-type-options'] === 'nosniff', 'X-Content-Type-Options: nosniff header present');
  assert(dashRes.headers['x-frame-options'] === 'SAMEORIGIN', 'X-Frame-Options: SAMEORIGIN header present');

  // --- VECTOR 2: UNAUTHORIZED VERIFICATION & RECORD TAMPERING ---
  console.log('\n--- 2. Testing Access Control & Tampering Prevention ---');

  // 2.1 Unauthenticated Legacy Verify
  const unauthVerify = await request('POST', '/api/verify/DON-TEST123');
  assert(unauthVerify.status === 401, 'Unauthenticated POST /api/verify/:ref is rejected (401 Unauthorized)');

  // 2.2 Unauthenticated Alternate Verify path
  const unauthAltVerify = await request('POST', '/api/donations/verify/DON-TEST123');
  assert(unauthAltVerify.status === 401, 'Unauthenticated POST /api/donations/verify/:ref is rejected (401 Unauthorized)');

  // 2.3 Unauthenticated Diagnostic Routes
  const unauthStatus = await request('GET', '/api/whatsapp/status');
  assert(unauthStatus.status === 401, 'GET /api/whatsapp/status requires Admin PIN (401 Unauthorized)');

  const unauthWaLogs = await request('GET', '/api/whatsapp/logs');
  assert(unauthWaLogs.status === 401, 'GET /api/whatsapp/logs requires Admin PIN (401 Unauthorized)');

  const unauthSysLogs = await request('GET', '/api/system/logs');
  assert(unauthSysLogs.status === 401, 'GET /api/system/logs requires Admin PIN (401 Unauthorized)');

  const unauthWaTest = await request('POST', '/api/whatsapp/test', { phone: '08012345678', message: 'test' });
  assert(unauthWaTest.status === 401, 'POST /api/whatsapp/test requires Admin PIN (401 Unauthorized)');

  // 2.4 Authenticated Diagnostic Routes (should allow admin)
  const authStatus = await request('GET', '/api/whatsapp/status', null, { 'x-admin-pin': config.adminPin || '7788' });
  assert(authStatus.status === 200 && authStatus.body.success, 'GET /api/whatsapp/status succeeds with valid Admin PIN');

  // --- VECTOR 3: FINANCIAL FIELD IMMUTABILITY ---
  console.log('\n--- 3. Testing Financial Field Immutability ---');

  // Create a verified test donation
  const testPledge = await dbService.createDonation({
    first_name: 'Audit',
    last_name: 'Target',
    sender_bank_name: 'Audit Target Original',
    nickname: 'Original Nickname',
    whatsapp_number: '08099990001',
    preferred_channel: 'whatsapp'
  });
  await dbService.verifyDonation(testPledge.reference_code, { amount: 10000, rawAlert: 'Bank Test' });

  // Attacker tries to tamper with amount, status, sender name, and verified_at via PUT /api/tribute/:ref
  const tamperAttempt = await request('PUT', `/api/tribute/${testPledge.reference_code}`, {
    amount: 1,                          // Attacker tries to change amount
    status: 'pending',                  // Attacker tries to revoke verified status
    sender_bank_name: 'Hacker Name',    // Attacker tries to change legal sender name
    verified_at: null,                  // Attacker tries to wipe date
    nickname: 'Friendly Nickname',      // Legitimate mutable field
    final_words: 'Rest in peace.'       // Legitimate mutable field
  });

  assert(tamperAttempt.status === 200, 'PUT /api/tribute/:ref handles tribute submission cleanly');

  // Verify database record
  const recordAfter = await dbService.getDonationByReference(testPledge.reference_code);
  assert(recordAfter.amount === 10000, 'Tamper Resistance: amount remains strictly ₦10,000 (ignored attacker amount: 1)');
  assert(recordAfter.status === 'verified', 'Tamper Resistance: status remains "verified" (ignored attacker status: pending)');
  assert(recordAfter.sender_bank_name === 'Audit Target Original', 'Tamper Resistance: sender_bank_name remains uncompromised');
  assert(recordAfter.nickname === 'Friendly Nickname', 'Legitimate mutable field (nickname) updated correctly');
  assert(recordAfter.final_words === 'Rest in peace.', 'Legitimate mutable field (final_words) updated correctly');

  // --- VECTOR 4: INPUT BOUNDS & BUFFER OVERFLOW DEFENSE ---
  console.log('\n--- 4. Testing Input Bounds & DoS Resistance ---');

  // 4.1 Nickname length limit (100 max)
  const hugeNickname = 'A'.repeat(105);
  const oversizedNickRes = await request('PUT', `/api/tribute/${testPledge.reference_code}`, {
    nickname: hugeNickname
  });
  assert(oversizedNickRes.status === 400, 'Oversized nickname (>100 chars) rejected with 400 Bad Request');

  // 4.2 Final words length limit (2500 max)
  const hugeFinalWords = 'W'.repeat(2600);
  const oversizedWordsRes = await request('PUT', `/api/tribute/${testPledge.reference_code}`, {
    final_words: hugeFinalWords
  });
  assert(oversizedWordsRes.status === 400, 'Oversized final words (>2500 chars) rejected with 400 Bad Request');

  // --- VECTOR 5: SQL INJECTION DEFENSE ---
  console.log('\n--- 5. Testing SQL Injection Defenses ---');

  const sqliPayload = "' OR '1'='1'; DROP TABLE donations; --";
  const sqliPledge = await request('POST', '/api/pledge', {
    first_name: sqliPayload,
    last_name: "Tester",
    whatsapp_number: "08055554444"
  });
  assert(sqliPledge.status === 201, 'SQLi payload safely handled as literal string without executing injection');

  // Check that the donations table still exists and functions
  const countAfterSqli = await dbService.getSummaryStats();
  assert(typeof countAfterSqli.verified_count === 'number', 'Donations table intact and operational after SQL injection test');

  // Cleanup test records
  await dbService.deleteDonationByReference(testPledge.reference_code);
  if (sqliPledge.body?.data?.reference_code) {
    await dbService.deleteDonationByReference(sqliPledge.body.data.reference_code);
  }

  // --- SUMMARY ---
  console.log('\n============================================================');
  console.log(`🎯 AUDIT COMPLETE: ${passed} / ${total} CHECKS PASSED (${Math.round((passed / total) * 100)}%)`);
  console.log('============================================================\n');

  if (passed === total) {
    console.log('🛡️  SECURITY POSTURE VERIFIED: System is robust against DevTools credential snooping, endpoint manipulation, and SQL injection.\n');
  } else {
    console.error('⚠️  SOME CHECKS FAILED. Review output above.');
  }

  setTimeout(() => {
    process.exit(passed === total ? 0 : 1);
  }, 500);
}

runSecurityAudit().catch(err => {
  console.error('Security audit runtime error:', err);
  process.exit(1);
});

