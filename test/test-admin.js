const http = require('http');
const { EventEmitter } = require('events');
const { app, server } = require('../src/server');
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
    req.push(null);
  });
}

async function runAdminTests() {
  console.log('🧪 Starting Phase 3 Admin Dashboard Verification Tests...\n');

  try {
    // 1. Test /admin HTML page
    console.log('Step 1: Testing GET /admin page delivery...');
    const pageRes = await request('GET', '/admin');
    if (pageRes.status !== 200 || typeof pageRes.body !== 'string' || !pageRes.body.includes('Admin Access')) {
      throw new Error(`Expected GET /admin to return 200 with HTML, got status ${pageRes.status}`);
    }
    console.log('✅ GET /admin served HTML correctly.');

    // 2. Test Admin PIN Authentication
    console.log('\nStep 2: Testing POST /api/admin/auth with invalid PIN...');
    const failAuth = await request('POST', '/api/admin/auth', { pin: '0000' });
    if (failAuth.status !== 401 || failAuth.body.success) {
      throw new Error(`Expected 401 for wrong PIN, got ${failAuth.status}`);
    }
    console.log('✅ Rejected invalid PIN (401 Unauthorized).');

    console.log('Testing POST /api/admin/auth with valid PIN (7788)...');
    const successAuth = await request('POST', '/api/admin/auth', { pin: '7788' });
    if (successAuth.status !== 200 || !successAuth.body.success) {
      throw new Error(`Expected 200 for correct PIN, got ${successAuth.status}`);
    }
    console.log('✅ Accepted valid PIN (7788).');

    // 3. Test Admin Overview endpoint (protected)
    console.log('\nStep 3: Testing GET /api/admin/overview without PIN header...');
    const unauthOverview = await request('GET', '/api/admin/overview');
    if (unauthOverview.status !== 401) {
      throw new Error(`Expected 401 without PIN header, got ${unauthOverview.status}`);
    }
    console.log('✅ Protected /api/admin/overview blocked unauthorized call.');

    console.log('Testing GET /api/admin/overview with x-admin-pin header...');
    const authOverview = await request('GET', '/api/admin/overview', null, { 'x-admin-pin': '7788' });
    if (authOverview.status !== 200 || !authOverview.body.success) {
      throw new Error(`Expected 200 with PIN header, got ${authOverview.status}`);
    }
    console.log('✅ Admin overview returned stats and system status:', {
      verified_count: authOverview.body.stats?.verified_count,
      pending_count: authOverview.body.stats?.pending_count,
      unlinked_count: authOverview.body.stats?.unlinked_count,
      database: authOverview.body.system?.database,
      whatsapp: authOverview.body.system?.whatsapp?.state
    });

    // 4. Create a test pledge to test Admin Force Verify
    console.log('\nStep 4: Creating a test pledge...');
    const pledgeRes = await request('POST', '/api/pledge', {
      first_name: 'AdminTest',
      last_name: 'PledgeUser',
      whatsapp_number: '08099887766'
    });
    if (pledgeRes.status !== 201 || !pledgeRes.body.success) {
      throw new Error(`Failed to create test pledge: ${JSON.stringify(pledgeRes.body)}`);
    }
    const testRef = pledgeRes.body.data.reference_code;
    console.log(`✅ Test pledge created: ${testRef}`);

    // 5. Test Force Verify via Admin endpoint
    console.log(`\nStep 5: Testing POST /api/admin/verify/${testRef} with amount ₦7,500...`);
    const verifyRes = await request('POST', `/api/admin/verify/${testRef}`, {
      amount: 7500,
      remark: 'Verified by Admin Test'
    }, { 'x-admin-pin': '7788' });

    if (verifyRes.status !== 200 || !verifyRes.body.success) {
      throw new Error(`Force verify failed: ${JSON.stringify(verifyRes.body)}`);
    }
    console.log(`✅ Successfully force-verified ${testRef}:`, {
      status: verifyRes.body.record.status,
      amount: verifyRes.body.record.amount
    });

    // 6. Test Resend WhatsApp tribute link
    console.log(`\nStep 6: Testing POST /api/admin/resend-whatsapp/${testRef}...`);
    const resendRes = await request('POST', `/api/admin/resend-whatsapp/${testRef}`, {}, { 'x-admin-pin': '7788' });
    if (resendRes.status !== 200 || !resendRes.body.success) {
      throw new Error(`Resend WhatsApp failed: ${JSON.stringify(resendRes.body)}`);
    }
    console.log(`✅ Resend WhatsApp executed successfully.`);

    // 7. Test Direct Transfer Linking
    console.log('\nStep 7: Creating a pending pledge and an unlinked direct transfer to test linking...');
    const targetPledge = await request('POST', '/api/pledge', {
      first_name: 'LinkTarget',
      last_name: 'Person',
      whatsapp_number: '08123450987'
    });
    const targetRef = targetPledge.body.data.reference_code;

    // Direct bank transfer
    const directRecord = await dbService.createDirectVerifiedDonation({
      sender_bank_name: 'LINK TARGET PERSON',
      amount: 15000,
      rawAlert: 'Test PalmPay Direct Alert'
    });
    const directRef = directRecord.reference_code;
    console.log(`Created target pledge ${targetRef} and direct transfer ${directRef}`);

    console.log(`Testing POST /api/admin/reassign to link ${directRef} -> ${targetRef}...`);
    const linkRes = await request('POST', '/api/admin/reassign', {
      directRef,
      targetRef
    }, { 'x-admin-pin': '7788' });

    if (linkRes.status !== 200 || !linkRes.body.success) {
      throw new Error(`Linking direct transfer failed: ${JSON.stringify(linkRes.body)}`);
    }
    console.log(`✅ Direct transfer ${directRef} linked to ${targetRef} successfully:`, {
      amount: linkRes.body.record.amount,
      phone: linkRes.body.record.whatsapp_number
    });

    // 8. Test Exclude Personal Transaction & Restore
    console.log('\nStep 8: Testing personal non-donation transfer exclusion and restore...');
    const personalAlert = await dbService.createDirectVerifiedDonation({
      sender_bank_name: 'PERSONAL SENDER FRIEND',
      amount: 50000,
      rawAlert: 'Personal funds transfer alert'
    });
    const personalRef = personalAlert.reference_code;
    console.log(`Created test direct transfer for personal money: ${personalRef} (₦50,000)`);

    // Check stats before exclusion
    const overviewBefore = await request('GET', '/api/admin/overview', null, { 'x-admin-pin': '7788' });
    const totalBefore = overviewBefore.body.stats?.total_amount || 0;

    // Exclude as personal
    console.log(`Excluding ${personalRef} as personal transaction...`);
    const excludeRes = await request('POST', `/api/admin/exclude-personal/${personalRef}`, {
      reason: 'Personal transfer from friend'
    }, { 'x-admin-pin': '7788' });

    if (excludeRes.status !== 200 || !excludeRes.body.success) {
      throw new Error(`Failed to exclude personal transfer: ${JSON.stringify(excludeRes.body)}`);
    }
    console.log('✅ Excluded transaction successfully.');

    // Check stats after exclusion
    const overviewAfter = await request('GET', '/api/admin/overview', null, { 'x-admin-pin': '7788' });
    const totalAfter = overviewAfter.body.stats?.total_amount || 0;
    if (totalBefore - totalAfter !== 50000) {
      throw new Error(`Expected total_amount to decrease by 50000, was ${totalBefore} now ${totalAfter}`);
    }
    console.log(`✅ Total amount was immediately deducted by ₦50,000 (from ${totalBefore} to ${totalAfter}).`);

    // Verify it is in personal array
    const personalRecord = (overviewAfter.body.personal || []).find(p => p.reference_code === personalRef);
    if (!personalRecord) {
      throw new Error(`Expected ${personalRef} to appear in personal list.`);
    }
    console.log(`✅ Transaction ${personalRef} found in admin personal list with reason: ${personalRecord.remark}`);

    // Verify it is NOT on the public dashboard
    const publicRes = await request('GET', '/api/donations/public');
    const publicList = publicRes.body?.donations || [];
    if (publicList.some(d => d.reference_code === personalRef)) {
      throw new Error(`Security/Privacy failure: Excluded transaction ${personalRef} found on public board!`);
    }
    console.log(`✅ Verified excluded transaction is 100% hidden from the public feed.`);

    // Test Restore
    console.log(`Testing restoration of ${personalRef} back to verified donations...`);
    const restoreRes = await request('POST', `/api/admin/restore/${personalRef}`, {}, { 'x-admin-pin': '7788' });
    if (restoreRes.status !== 200 || !restoreRes.body.success) {
      throw new Error(`Failed to restore personal transfer: ${JSON.stringify(restoreRes.body)}`);
    }
    const overviewRestored = await request('GET', '/api/admin/overview', null, { 'x-admin-pin': '7788' });
    if (overviewRestored.body.stats?.total_amount !== totalBefore) {
      throw new Error(`Expected total_amount to be restored to ${totalBefore}, got ${overviewRestored.body.stats?.total_amount}`);
    }
    console.log(`✅ Transaction successfully restored to verified donations and total raised!`);

    // 9. Clean up test records
    console.log('\nStep 9: Cleaning up test records...');
    await request('DELETE', `/api/admin/donation/${testRef}`, {}, { 'x-admin-pin': '7788' });
    await request('DELETE', `/api/admin/donation/${targetRef}`, {}, { 'x-admin-pin': '7788' });
    await request('DELETE', `/api/admin/donation/${personalRef}`, {}, { 'x-admin-pin': '7788' });
    console.log('✅ Cleaned up test records.');

    console.log('\n🎉 ALL PHASE 3 ADMIN DASHBOARD TESTS PASSED SUCCESSFULLY! 🚀\n');
  } catch (err) {
    console.error('\n❌ Admin Test Failed:', err);
    process.exit(1);
  } finally {
    if (server && server.close) {
      server.close();
    }
    setTimeout(() => process.exit(0), 500);
  }
}

runAdminTests();

