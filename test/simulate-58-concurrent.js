/**
 * 58-Concurrent-Transaction Chaotic Stress Test Simulation
 * 
 * Simulates 58 simultaneous, asynchronous transactions with randomized jitter:
 * - 20 Prompt Payments (Form -> Rapid Alert -> Reconciled -> WhatsApp dispatched -> Tribute updated)
 * - 12 Delayed Transfers (Form -> Delayed Alert after jitter -> Reconciled)
 * - 10 Abandoned Pledges (Form submitted -> Money NEVER sent -> Stays pending)
 * - 10 Direct Transfers (Money sent without form -> Tier 4 auto-recorded -> Linked/assigned)
 * -  6 Repeat Donors (Existing donor donates 2nd time -> Merged into existing record)
 * 
 * Total = 58 concurrent operations running in parallel.
 */

const http = require('http');
const { EventEmitter } = require('events');
const { app, server } = require('../src/server');
const config = require('../src/config');
const { dbService } = require('../src/db');
const { processBankAlert } = require('../src/services/alertMatcher');

// In-process Express Dispatcher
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

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function randomJitter(minMs = 20, maxMs = 500) {
  return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
}

// Generate realistic PalmPay alert text
function generatePalmPayAlert({ ref, amount, senderName, sessionId }) {
  const sess = sessionId || `1000042610100${Math.floor(10000000000000 + Math.random() * 90000000000000)}`;
  let alert = `Receive Transfer\nReceived Amount: NGN ${amount.toLocaleString('en-US', { minimumFractionDigits: 2 })}\nSender: ${senderName}\nSession ID: ${sess}\n`;
  if (ref) {
    alert += `Description: Transfer for ${ref}\n`;
  }
  alert += `Date/Time: 2026-10-10 ${new Date().toISOString().slice(11, 19)}`;
  return alert;
}

async function runSimulation() {
  console.log('\n================================================================');
  console.log('🚀 INITIATING 58 CONCURRENT CHAOTIC TRANSACTION SIMULATION');
  console.log('================================================================');
  console.log('Simulating 58 real-world donors interacting simultaneously:');
  console.log('  • 20 Prompt Payments (Form ➔ Transfer ➔ Auto-Reconciled ➔ WhatsApp)');
  console.log('  • 12 Delayed Transfers (Form ➔ Delayed Bank Email ➔ Auto-Reconciled)');
  console.log('  • 10 Abandoned Pledges (Form filled ➔ Money NEVER sent)');
  console.log('  • 10 Direct Transfers (Sent money with NO prior form ➔ Tier 4)');
  console.log('  •  6 Repeat Donors (Transferring 2nd time ➔ Merging into record)');
  console.log('================================================================\n');

  const startTime = Date.now();
  const summary = {
    totalTransactions: 58,
    successfulActions: 0,
    failedActions: 0,
    expectedTotalAmount: 0,
    promptCount: 0,
    delayedCount: 0,
    abandonedCount: 0,
    directCount: 0,
    repeatCount: 0,
    errors: []
  };

  // Clean local SQLite if running offline test
  const { db, pool, isPostgres } = require('../src/db');
  if (!isPostgres && db) {
    await new Promise(r => db.run('DELETE FROM donations', r));
  }
  
  // Baseline stats to support both empty DB and non-empty DB safely
  const initialOverview = await request('GET', '/api/admin/overview', null, { 'x-admin-pin': '7788' });
  const initialTotal = initialOverview.body.stats?.total_amount || 0;

  // Pre-generate unique test donor profiles
  const firstNames = ['Emeka', 'Chinedu', 'Fatima', 'Amina', 'Babajide', 'Olumide', 'Ifeoma', 'Ngozi', 'Tunde', 'Kelechi', 'Zainab', 'Damilola', 'Femi', 'Adaeze', 'Yusuf', 'Chioma', 'Obinna', 'Chiamaka', 'Bolanle', 'Uche', 'Sadiq', 'Eunice', 'Kazeem', 'Blessing', 'Halima', 'Tochukwu', 'Bukola', 'Segun', 'Ogechi', 'Sunday'];
  const lastNames = ['Okonkwo', 'Adeyemi', 'Bello', 'Ibrahim', 'Okafor', 'Balogun', 'Nwosu', 'Danladi', 'Eze', 'Ogunleye', 'Aliyu', 'Oluwaseun', 'Chukwu', 'Abubakar', 'Adebayo', 'Musa', 'Nnamdi', 'Garba', 'Igwe', 'Ajayi', 'Mohammed', 'Eniola', 'Yakubu', 'Onyeka', 'Suleiman'];

  function getUniqueDonor(idx) {
    if (idx >= 42 && idx < 52) {
      const directNames = [
        'TARIQ VANGUARD', 'GODWIN STERLING', 'NAFISAT DIAMOND', 'OLUWATOBI ZENITH', 'MANSUR FIDELITY',
        'EFE KEYSTONE', 'NONSO STANDARD', 'SOMTO HERITAGE', 'VICTOR UNITY', 'IBRAHIM POLARIS'
      ];
      const fullName = directNames[idx - 42];
      const parts = fullName.split(' ');
      return {
        first_name: parts[0],
        last_name: parts[1],
        fullName: fullName,
        phone: `08099${idx}0000`
      };
    }
    const fn = firstNames[idx % firstNames.length];
    const ln = lastNames[Math.floor(idx / firstNames.length) % lastNames.length];
    const num = String(10000000 + idx).padStart(8, '0');
    return {
      first_name: `${fn}${idx}`,
      last_name: ln,
      fullName: `${fn}${idx} ${ln}`.toUpperCase(),
      phone: `080${num}`
    };
  }

  // Task lists
  const tasks = [];
  const createdPledges = []; // For repeat donor references

  // -------------------------------------------------------------
  // 1. Group A: 20 Prompt Payments (Idx 0 - 19)
  // -------------------------------------------------------------
  for (let i = 0; i < 20; i++) {
    const donor = getUniqueDonor(i);
    const amount = 2500 + (i * 500); // 2500, 3000, 3500...
    summary.expectedTotalAmount += amount;

    tasks.push((async () => {
      try {
        await delay(randomJitter(10, 200)); // Staggered arrival

        // Step 1: Donor fills form
        const pledgeRes = await request('POST', '/api/pledge', {
          first_name: donor.first_name,
          last_name: donor.last_name,
          whatsapp_number: donor.phone
        });

        if (pledgeRes.status !== 201 || !pledgeRes.body.success) {
          throw new Error(`Pledge failed for ${donor.fullName}: ${JSON.stringify(pledgeRes.body)}`);
        }
        const ref = pledgeRes.body.data.reference_code;
        createdPledges.push({ ref, donor, amount });

        // Step 2: Transfer arrives after short jitter
        await delay(randomJitter(50, 300));
        const alertText = generatePalmPayAlert({
          ref: i % 2 === 0 ? ref : null, // 50% include ref in narration, 50% rely on sender name matching
          amount,
          senderName: donor.fullName
        });

        const alertRes = await request('POST', '/api/webhook/bank-alert', { text: alertText }, { 'x-webhook-secret': config.webhookSecret });
        if (alertRes.status !== 200 || !alertRes.body.success || !alertRes.body.result.matched) {
          throw new Error(`Bank alert match failed for ${ref} (${donor.fullName}): ${JSON.stringify(alertRes.body)}`);
        }

        // Step 3: Donor submits tribute details
        await delay(randomJitter(20, 150));
        await request('PUT', `/api/tribute/${ref}`, {
          nickname: donor.first_name,
          remark: `Proudly supporting in honor of our dear friend - ${donor.first_name}`,
          final_words: 'Rest in power. You live on in our hearts.'
        });

        summary.successfulActions++;
        summary.promptCount++;
      } catch (err) {
        summary.failedActions++;
        summary.errors.push(`[Prompt #${i}] ${err.message}`);
      }
    })());
  }

  // -------------------------------------------------------------
  // 2. Group B: 12 Delayed Transfers (Idx 20 - 31)
  // -------------------------------------------------------------
  for (let i = 20; i < 32; i++) {
    const donor = getUniqueDonor(i);
    const amount = 5000 + ((i - 20) * 1000); // 5000, 6000, 7000...
    summary.expectedTotalAmount += amount;

    tasks.push((async () => {
      try {
        await delay(randomJitter(20, 250));

        // Step 1: Donor fills form
        const pledgeRes = await request('POST', '/api/pledge', {
          first_name: donor.first_name,
          last_name: donor.last_name,
          whatsapp_number: donor.phone
        });

        if (pledgeRes.status !== 201 || !pledgeRes.body.success) {
          throw new Error(`Delayed pledge failed for ${donor.fullName}: ${JSON.stringify(pledgeRes.body)}`);
        }
        const ref = pledgeRes.body.data.reference_code;
        createdPledges.push({ ref, donor, amount });

        // Step 2: Delayed transfer arrives later (simulating bank lag)
        await delay(randomJitter(600, 1500));
        const alertText = generatePalmPayAlert({
          ref: null, // Test pure name matching under delayed concurrent arrival
          amount,
          senderName: donor.fullName
        });

        const alertRes = await request('POST', '/api/webhook/bank-alert', { text: alertText }, { 'x-webhook-secret': config.webhookSecret });
        if (alertRes.status !== 200 || !alertRes.body.success || !alertRes.body.result.matched) {
          throw new Error(`Delayed alert match failed for ${ref} (${donor.fullName}): ${JSON.stringify(alertRes.body)}`);
        }

        summary.successfulActions++;
        summary.delayedCount++;
      } catch (err) {
        summary.failedActions++;
        summary.errors.push(`[Delayed #${i}] ${err.message}`);
      }
    })());
  }

  // -------------------------------------------------------------
  // 3. Group C: 10 Abandoned Pledges (Idx 32 - 41)
  // (Filled form, but NEVER sent money)
  // -------------------------------------------------------------
  for (let i = 32; i < 42; i++) {
    const donor = getUniqueDonor(i);

    tasks.push((async () => {
      try {
        await delay(randomJitter(10, 400));

        // Donor creates pledge but never pays
        const pledgeRes = await request('POST', '/api/pledge', {
          first_name: donor.first_name,
          last_name: donor.last_name,
          whatsapp_number: donor.phone
        });

        if (pledgeRes.status !== 201 || !pledgeRes.body.success) {
          throw new Error(`Abandoned pledge creation failed: ${JSON.stringify(pledgeRes.body)}`);
        }

        summary.successfulActions++;
        summary.abandonedCount++;
      } catch (err) {
        summary.failedActions++;
        summary.errors.push(`[Abandoned #${i}] ${err.message}`);
      }
    })());
  }

  // -------------------------------------------------------------
  // 4. Group D: 10 Direct Bank Transfers (Idx 42 - 51)
  // (Money sent directly with NO prior form)
  // -------------------------------------------------------------
  for (let i = 42; i < 52; i++) {
    const donor = getUniqueDonor(i);
    const amount = 3000 + ((i - 42) * 500); // 3000, 3500...
    summary.expectedTotalAmount += amount;

    tasks.push((async () => {
      try {
        await delay(randomJitter(50, 600));

        // Alert arrives in PalmPay with NO matching pledge
        const alertText = generatePalmPayAlert({
          ref: null,
          amount,
          senderName: donor.fullName
        });

        const alertRes = await request('POST', '/api/webhook/bank-alert', { text: alertText }, { 'x-webhook-secret': config.webhookSecret });
        if (alertRes.status !== 200 || !alertRes.body.success || !alertRes.body.result.matched || !alertRes.body.result.isDirect) {
          throw new Error(`Direct transfer Tier 4 failed for ${donor.fullName}: ${JSON.stringify(alertRes.body)}`);
        }

        const directRef = alertRes.body.result.reference;

        // Admin intervenes on some direct transfers (testing admin concurrent operations!)
        if (i % 2 === 0) {
          await delay(randomJitter(100, 300));
          // Admin assigns phone
          await request('POST', `/api/admin/assign-phone/${directRef}`, {
            phone: donor.phone,
            firstName: donor.first_name,
            lastName: donor.last_name,
            sendWhatsApp: true
          }, { 'x-admin-pin': '7788' });
        }

        summary.successfulActions++;
        summary.directCount++;
      } catch (err) {
        summary.failedActions++;
        summary.errors.push(`[Direct #${i}] ${err.message}`);
      }
    })());
  }

  // -------------------------------------------------------------
  // 5. Group E: 6 Repeat / Returning Donors (Idx 52 - 57)
  // (Previous donors from Group A send an extra transfer)
  // -------------------------------------------------------------
  for (let i = 52; i < 58; i++) {
    const targetAIdx = i - 52; // Targets donor 0, 1, 2, 3, 4, 5
    const repeatAmount = 1500 + ((i - 52) * 500);
    summary.expectedTotalAmount += repeatAmount;

    tasks.push((async () => {
      try {
        // Wait until earlier initial pledges have begun
        await delay(randomJitter(400, 900));
        const donor = getUniqueDonor(targetAIdx);

        if (i % 2 === 0) {
          // Returning donor fills /pledge again -> detected as returning, then pays
          const returnPledge = await request('POST', '/api/pledge', {
            first_name: donor.first_name,
            last_name: donor.last_name,
            whatsapp_number: donor.phone
          });

          if (returnPledge.status !== 201) {
            throw new Error(`Returning pledge failed: ${JSON.stringify(returnPledge.body)}`);
          }

          // Then money arrives
          await delay(randomJitter(50, 200));
          const alertText = generatePalmPayAlert({
            ref: null,
            amount: repeatAmount,
            senderName: donor.fullName
          });
          const alertRes = await request('POST', '/api/webhook/bank-alert', { text: alertText }, { 'x-webhook-secret': config.webhookSecret });
          if (!alertRes.body.result?.merged) {
            throw new Error(`Expected repeat transfer to merge for ${donor.fullName}`);
          }
        } else {
          // Direct 2nd transfer by sender name (Tier 2 repeat merge)
          await delay(randomJitter(100, 400));
          const alertText = generatePalmPayAlert({
            ref: null,
            amount: repeatAmount,
            senderName: donor.fullName
          });
          const alertRes = await request('POST', '/api/webhook/bank-alert', { text: alertText }, { 'x-webhook-secret': config.webhookSecret });
          if (!alertRes.body.result?.merged) {
            throw new Error(`Expected direct repeat transfer to merge for ${donor.fullName}`);
          }
        }

        summary.successfulActions++;
        summary.repeatCount++;
      } catch (err) {
        summary.failedActions++;
        summary.errors.push(`[Repeat #${i}] ${err.message}`);
      }
    })());
  }

  // -------------------------------------------------------------
  // RUN ALL 58 TRANSACTIONS SIMULTANEOUSLY!
  // -------------------------------------------------------------
  console.log(`⚡ Dispatching all 58 concurrent transactions simultaneously with randomized asynchronous jitter...`);
  await Promise.all(tasks);

  const durationSec = ((Date.now() - startTime) / 1000).toFixed(2);
  console.log(`\n⏱️ All 58 concurrent actors finished in ${durationSec}s!\n`);

  // -------------------------------------------------------------
  // VERIFY DATABASE INTEGRITY & METRICS
  // -------------------------------------------------------------
  console.log('🔍 Running Post-Stress Verification Checks against Database...');

  const overviewRes = await request('GET', '/api/admin/overview', null, { 'x-admin-pin': '7788' });
  const stats = overviewRes.body.stats || {};
  const verifiedList = overviewRes.body.verified || [];
  const pendingList = overviewRes.body.pending || [];
  const unlinkedList = overviewRes.body.unlinked || [];

  // Check 1: Reference Code Uniqueness
  const allRefs = [...verifiedList, ...pendingList].map(r => r.reference_code);
  const uniqueRefs = new Set(allRefs);
  const refCollision = allRefs.length !== uniqueRefs.size;

  // Check 2: Total verified money collected
  const deltaAmount = (stats.total_amount || 0) - initialTotal;
  console.log('\n--- FINANCIAL RECONCILIATION ---');
  console.log(`Expected Verified Funds Raised : ₦${summary.expectedTotalAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}`);
  console.log(`Database Recorded Net Increase : ₦${deltaAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}`);

  // Check 3: Check system logs count
  const logsRes = await request('GET', '/api/system/logs?limit=500');
  const totalSystemLogs = logsRes.body.total || 0;

  console.log('\n--- CONCURRENCY TEST REPORT ---');
  console.log(`Total Simulated Actors : 58`);
  console.log(`Successful Executions  : ${summary.successfulActions} / 58`);
  console.log(`Failed Executions      : ${summary.failedActions} / 58`);
  console.log(`  • Prompt Payments    : ${summary.promptCount} / 20`);
  console.log(`  • Delayed Transfers  : ${summary.delayedCount} / 12`);
  console.log(`  • Abandoned Pledges  : ${summary.abandonedCount} / 10`);
  console.log(`  • Direct Transfers   : ${summary.directCount} / 10`);
  console.log(`  • Repeat Donors      : ${summary.repeatCount} / 6`);
  console.log(`Total System Logs      : ${totalSystemLogs} events logged`);
  console.log(`Reference Collisions   : ${refCollision ? '❌ COLLISION DETECTED!' : '✅ ZERO COLLISIONS (100% Unique)'}`);
  console.log(`Execution Time         : ${durationSec} seconds`);
  console.log(`Throughput Rate        : ${(58 / durationSec).toFixed(1)} operations/sec`);

  if (summary.errors.length > 0) {
    console.error('\n⚠️ Errors encountered during chaos run:');
    summary.errors.forEach(e => console.error('  - ' + e));
  }

  const success = summary.failedActions === 0 && !refCollision && Math.abs(deltaAmount - summary.expectedTotalAmount) < 0.01;

  if (success) {
    console.log('\n🎉 STRESS TEST PASSED: 58 CONCURRENT CHAOTIC TRANSACTIONS HANDLED FLAWLESSLY! 🚀\n');
  } else {
    console.error('\n❌ STRESS TEST FAILED: Discrepancies detected.\n');
    process.exitCode = 1;
  }
}

runSimulation().finally(() => {
  if (server && server.close) server.close();
  setTimeout(() => process.exit(process.exitCode || 0), 600);
});
