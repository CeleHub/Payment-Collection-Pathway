(() => {
/**
 * Payment Collection & Tribute Pathway - Admin Dashboard Controller
 * Hardened Module Scope: Sensitive system and financial data are encapsulated
 * in closure scope and cannot be inspected or leaked via the browser Developer Tools console.
 */

let currentData = {
  stats: {},
  pending: [],
  unlinked: [],
  verified: [],
  personal: [],
  system: {}
};

let activeTab = 'pendingTab';

// DOM Elements
const loginScreen = document.getElementById('loginScreen');
const stepPin = document.getElementById('stepPin');
const stepOtp = document.getElementById('stepOtp');
const adminApp = document.getElementById('adminApp');

const pinForm = document.getElementById('pinForm');
const pinInput = document.getElementById('pinInput');
const pinError = document.getElementById('pinError');
const pinSubmitBtn = document.getElementById('pinSubmitBtn');

const otpForm = document.getElementById('otpForm');
const otpInput = document.getElementById('otpInput');
const otpError = document.getElementById('otpError');
const otpSubmitBtn = document.getElementById('otpSubmitBtn');
const maskedEmailDisplay = document.getElementById('maskedEmailDisplay');
const otpTimerDisplay = document.getElementById('otpTimerDisplay');
const btnResendOtp = document.getElementById('btnResendOtp');
const btnBackToPin = document.getElementById('btnBackToPin');

const btnLogout = document.getElementById('btnLogout');
const btnRefreshAll = document.getElementById('btnRefreshAll');

let currentOtpToken = null;
let otpTimerInterval = null;

function getAuthHeaders() {
  const token = localStorage.getItem('admin_token') || '';
  return {
    'x-admin-token': token,
    'Authorization': token ? `Bearer ${token}` : ''
  };
}

// Initialize
document.addEventListener('DOMContentLoaded', async () => {
  setupTabs();
  setupEventListeners();

  const savedToken = localStorage.getItem('admin_token');
  if (savedToken) {
    const valid = await checkSessionAndLoad();
    if (!valid) showLogin();
  } else {
    showLogin();
  }
});

function showLogin() {
  loginScreen.style.display = 'flex';
  adminApp.style.display = 'none';
  showStepPin();
  // Purge any residual data in DOM and state to prevent console memory inspection
  currentData = { stats: {}, pending: [], unlinked: [], verified: [], personal: [], system: {} };
  const pendingEl = document.getElementById('tbodyPending');
  const unlinkedEl = document.getElementById('tbodyUnlinked');
  const verifiedEl = document.getElementById('tbodyVerified');
  const personalEl = document.getElementById('tbodyPersonal');
  const logsEl = document.getElementById('logsDisplay');
  if (pendingEl) pendingEl.innerHTML = '';
  if (unlinkedEl) unlinkedEl.innerHTML = '';
  if (verifiedEl) verifiedEl.innerHTML = '';
  if (personalEl) personalEl.innerHTML = '';
  if (logsEl) logsEl.innerHTML = '';
  pinInput.value = '';
  if (otpInput) otpInput.value = '';
  stopOtpTimer();
}

function showStepPin() {
  if (stepPin) stepPin.style.display = 'block';
  if (stepOtp) stepOtp.style.display = 'none';
  if (pinError) pinError.style.display = 'none';
  if (pinInput) {
    pinInput.value = '';
    pinInput.focus();
  }
}

function showStepOtp(maskedEmail) {
  if (stepPin) stepPin.style.display = 'none';
  if (stepOtp) stepOtp.style.display = 'block';
  if (otpError) otpError.style.display = 'none';
  if (maskedEmailDisplay && maskedEmail) {
    maskedEmailDisplay.textContent = maskedEmail;
  }
  if (otpInput) {
    otpInput.value = '';
    otpInput.focus();
  }
  startOtpTimer(600); // 10 minutes
}

function startOtpTimer(durationSeconds) {
  stopOtpTimer();
  let remaining = durationSeconds;
  updateTimerDisplay(remaining);
  otpTimerInterval = setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      stopOtpTimer();
      if (otpTimerDisplay) otpTimerDisplay.textContent = '❌ Code Expired';
      if (otpError) {
        otpError.style.display = 'block';
        otpError.textContent = 'Verification code has expired. Please request a new code.';
      }
    } else {
      updateTimerDisplay(remaining);
    }
  }, 1000);
}

function stopOtpTimer() {
  if (otpTimerInterval) {
    clearInterval(otpTimerInterval);
    otpTimerInterval = null;
  }
}

function updateTimerDisplay(seconds) {
  if (!otpTimerDisplay) return;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  otpTimerDisplay.textContent = `⏱️ Expires in ${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function showApp() {
  const headers = getAuthHeaders();
  if (!headers['x-admin-token']) {
    showLogin();
    return;
  }
  loginScreen.style.display = 'none';
  adminApp.style.display = 'block';
}

async function checkSessionAndLoad() {
  try {
    const res = await fetch('/api/admin/overview', {
      headers: getAuthHeaders()
    });
    if (res.ok) {
      const json = await res.json();
      if (json.success) {
        if (json.honoreeName) {
          document.getElementById('honoreeNameDisplay').textContent = `Tribute & Donation Pathway for ${json.honoreeName}`;
        }
        showApp();
        updateDashboardView(json);
        return true;
      }
    } else if (res.status === 401 || res.status === 403) {
      localStorage.removeItem('admin_token');
      return false;
    }
  } catch (e) {
    console.warn('Network issue while checking session:', e.message);
    return false;
  }
  return false;
}

// Fetch Admin Overview
async function fetchAdminOverview() {
  const headers = getAuthHeaders();
  if (!headers['x-admin-token']) return showLogin();

  try {
    const res = await fetch('/api/admin/overview', {
      headers
    });

    if (res.status === 401) {
      localStorage.removeItem('admin_token');
      showLogin();
      pinError.style.display = 'block';
      const errJson = await res.json().catch(() => ({}));
      pinError.textContent = errJson.error || 'Session expired. Please authenticate again.';
      return;
    }

    if (res.status === 429) {
      const errJson = await res.json().catch(() => ({}));
      console.warn('Admin rate limited:', errJson.error);
      return;
    }

    const json = await res.json();
    if (!json.success) {
      alert(json.error || 'Failed to load admin data.');
      return;
    }

    currentData = json;
    renderAll();
  } catch (err) {
    console.error('Failed to load overview:', err);
  }
}

// Render All Views
function renderAll() {
  renderSystemPills();
  renderStats();
  renderPendingTable();
  renderUnlinkedTable();
  renderVerifiedTable();
  renderPersonalTable();
  if (activeTab === 'logsTab') {
    fetchLogs();
  }
}

// 1. System Health Pills
function renderSystemPills() {
  const sys = currentData.system || {};
  const wa = sys.whatsapp || {};
  const imap = sys.imap || {};

  // Database
  const pillDb = document.getElementById('pillDb');
  pillDb.className = 'pill pill-green';
  pillDb.textContent = `Database: ${sys.database || 'Neon PostgreSQL'} (Connected)`;

  // WhatsApp
  const pillWa = document.getElementById('pillWa');
  const isConnected = !!(wa.connected || wa.state === 'connected');
  const hasQr = !!(wa.qr || wa.state === 'qr_ready');
  const userNum = wa.userNumber || (wa.userJid ? `+${wa.userJid.split(':')[0].replace(/[^0-9]/g, '')}` : 'Online');

  if (isConnected) {
    pillWa.className = 'pill pill-green';
    pillWa.textContent = `WhatsApp: Connected (${userNum})`;
  } else if (hasQr) {
    pillWa.className = 'pill pill-amber';
    pillWa.textContent = `WhatsApp: Scan QR Needed`;
  } else if (wa.isConnecting || wa.state === 'connecting') {
    pillWa.className = 'pill pill-amber';
    pillWa.textContent = `WhatsApp: Connecting...`;
  } else {
    pillWa.className = 'pill pill-red';
    pillWa.textContent = `WhatsApp: Disconnected`;
  }

  // PalmPay IMAP
  const pillImap = document.getElementById('pillImap');
  if (imap.enabled) {
    pillImap.className = 'pill pill-green';
    pillImap.textContent = `PalmPay IMAP: Active (${imap.pollInterval}s)`;
  } else {
    pillImap.className = 'pill pill-amber';
    pillImap.textContent = `PalmPay IMAP: Inactive`;
  }

  // Grace Period
  const pillGrace = document.getElementById('pillGrace');
  pillGrace.textContent = `Unpaid Grace: ${sys.pledgeGracePeriodMinutes || 30} mins`;
}

// 2. Stats
function renderStats() {
  const stats = currentData.stats || {};
  const sym = currentData.currencySymbol || '₦';

  document.getElementById('statTotalAmount').textContent = `${sym}${formatNumber(stats.total_amount || 0)}`;
  document.getElementById('statVerifiedCount').textContent = stats.verified_count || 0;
  document.getElementById('statPendingCount').textContent = stats.pending_count || 0;
  document.getElementById('statUnlinkedCount').textContent = stats.unlinked_count || 0;

  const statPersonal = document.getElementById('statPersonalCount');
  const personalCount = stats.personal_count || (currentData.personal || []).length || 0;
  if (statPersonal) statPersonal.textContent = personalCount;

  // Badges in tabs
  const badgePending = document.getElementById('badgePending');
  badgePending.textContent = stats.pending_count || 0;
  if ((stats.pending_count || 0) > 0) badgePending.classList.add('alert');
  else badgePending.classList.remove('alert');

  const badgeUnlinked = document.getElementById('badgeUnlinked');
  badgeUnlinked.textContent = stats.unlinked_count || 0;
  if ((stats.unlinked_count || 0) > 0) badgeUnlinked.classList.add('alert');
  else badgeUnlinked.classList.remove('alert');

  document.getElementById('badgeVerified').textContent = stats.verified_count || 0;

  const badgePersonal = document.getElementById('badgePersonal');
  if (badgePersonal) badgePersonal.textContent = personalCount;
}

// 3. Tab 1: Pending Pledges
function renderPendingTable() {
  const tbody = document.getElementById('tbodyPending');
  const search = (document.getElementById('searchPending')?.value || '').toLowerCase();
  const pending = (currentData.pending || []).filter(item => {
    if (!search) return true;
    const combined = `${item.reference_code} ${item.sender_bank_name} ${item.whatsapp_number}`.toLowerCase();
    return combined.includes(search);
  });

  if (pending.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; padding: 32px; color: var(--text-secondary);">No pending pledges awaiting payment.</td></tr>`;
    return;
  }

  const now = new Date();
  tbody.innerHTML = pending.map(item => {
    const created = new Date(item.created_at);
    const elapsedMinutes = Math.floor((now - created) / (1000 * 60));
    const isOverGrace = elapsedMinutes >= (currentData.system?.pledgeGracePeriodMinutes || 30);

    const graceBadge = isOverGrace
      ? `<span class="pill pill-red" style="padding: 2px 8px; font-size: 11px;">Grace Expired (${elapsedMinutes}m ago)</span>`
      : `<span class="pill pill-blue" style="padding: 2px 8px; font-size: 11px;">Within Grace (${elapsedMinutes}m / 30m)</span>`;

    return `
      <tr>
        <td style="font-weight: 700; color: var(--primary);">${escapeHtml(item.reference_code)}</td>
        <td>
          <div style="font-weight: 600;">${escapeHtml(item.sender_bank_name || 'Anonymous')}</div>
          <div style="font-size: 11px; color: var(--text-secondary);">Preferred: ${escapeHtml(item.nickname || '')}</div>
        </td>
        <td>
          <a href="https://wa.me/${cleanPhoneForWa(item.whatsapp_number)}" target="_blank" style="text-decoration: none; color: var(--success); font-weight: 500;">
            ${escapeHtml(item.whatsapp_number || 'None')}
          </a>
        </td>
        <td style="font-size: 13px; color: var(--text-secondary);">${formatDate(item.created_at)}</td>
        <td>${graceBadge}</td>
        <td style="text-align: right;">
          <div class="action-group" style="justify-content: flex-end;">
            <button class="btn-xs btn-verify" onclick="openVerifyModal('${item.reference_code}', '${escapeHtml(item.sender_bank_name || '')}', ${item.amount || 0})">
              Force Verify
            </button>
            <button class="btn-xs btn-danger-xs" onclick="openDeleteModal('${item.reference_code}', '${escapeHtml(item.sender_bank_name || '')}', 0)">
              Cancel
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

// 4. Tab 2: Unlinked Direct Bank Transfers
function renderUnlinkedTable() {
  const tbody = document.getElementById('tbodyUnlinked');
  const unlinked = currentData.unlinked || [];
  const sym = currentData.currencySymbol || '₦';

  if (unlinked.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; padding: 32px; color: var(--text-secondary);">No unlinked transfers. All incoming payments have been reconciled.</td></tr>`;
    return;
  }

  tbody.innerHTML = unlinked.map(item => {
    return `
      <tr>
        <td style="font-weight: 700; color: var(--primary);">${escapeHtml(item.reference_code)}</td>
        <td>
          <div style="font-weight: 600;">${escapeHtml(item.sender_bank_name || 'Anonymous')}</div>
          <div style="font-size: 11px; color: var(--text-muted);">Direct Transfer</div>
        </td>
        <td style="font-weight: 700; color: var(--success);">${sym}${formatNumber(item.amount || 0)}</td>
        <td style="font-size: 12px; color: var(--text-secondary); max-width: 280px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
          ${escapeHtml(item.raw_bank_alert || item.remark || 'Direct Bank Alert')}
        </td>
        <td style="font-size: 13px; color: var(--text-secondary);">${formatDate(item.verified_at || item.created_at)}</td>
        <td style="text-align: right;">
          <div class="action-group" style="justify-content: flex-end;">
            <button class="btn-xs btn-link" onclick="openLinkModal('${item.reference_code}', '${escapeHtml(item.sender_bank_name || '')}', ${item.amount || 0})">
              Link to Donor
            </button>
            <button class="btn-xs btn-verify" onclick="openPhoneModal('${item.reference_code}', '${escapeHtml(item.sender_bank_name || '')}')">
              Add Phone
            </button>
            <button class="btn-xs btn-personal" onclick="openPersonalModal('${item.reference_code}', '${escapeHtml(item.sender_bank_name || '')}', ${item.amount || 0})">
              Personal Transfer
            </button>
            <button class="btn-xs btn-danger-xs" onclick="openDeleteModal('${item.reference_code}', '${escapeHtml(item.sender_bank_name || '')}', ${item.amount || 0})">
              Delete
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

// 5. Tab 3: Verified Donors
function renderVerifiedTable() {
  const tbody = document.getElementById('tbodyVerified');
  const search = (document.getElementById('searchVerified')?.value || '').toLowerCase();
  const sym = currentData.currencySymbol || '₦';

  const verified = (currentData.verified || []).filter(item => {
    if (!search) return true;
    const combined = `${item.reference_code} ${item.sender_bank_name} ${item.nickname} ${item.whatsapp_number} ${item.remark || ''}`.toLowerCase();
    return combined.includes(search);
  });

  if (verified.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; padding: 32px; color: var(--text-secondary);">No verified donors match your filter.</td></tr>`;
    return;
  }

  tbody.innerHTML = verified.map(item => {
    const hasTribute = !!(item.remark || item.final_words);
    const tributeBadge = hasTribute
      ? `<span style="font-size: 11px; color: var(--success); font-weight: 600;">Submitted</span>`
      : `<span style="font-size: 11px; color: var(--text-secondary);">Pending</span>`;

    const anonBadge = item.is_anonymous
      ? `<div style="font-size: 11px; color: #60a5fa; font-weight: 600; margin-top: 2px;">🔒 Anonymous (${escapeHtml(item.anonymous_code || 'JAF-XXX')})</div>`
      : '';

    return `
      <tr>
        <td style="font-weight: 700; color: var(--primary);">${escapeHtml(item.reference_code)}</td>
        <td>
          <div style="font-weight: 600;">${escapeHtml(item.sender_bank_name || 'Anonymous')}</div>
          ${anonBadge}
        </td>
        <td>${escapeHtml(item.nickname || item.first_name || '-')}</td>
        <td style="font-weight: 700; color: var(--success);">${sym}${formatNumber(item.amount || 0)}</td>
        <td style="font-size: 13px;">${escapeHtml(item.whatsapp_number || 'None')}</td>
        <td>${tributeBadge}</td>
        <td style="font-size: 13px; color: var(--text-secondary);">${formatDate(item.verified_at || item.created_at)}</td>
        <td style="text-align: right;">
          <div class="action-group" style="justify-content: flex-end;">
            ${item.whatsapp_number ? `
              <button class="btn-xs btn-link" onclick="resendWhatsApp('${item.reference_code}')">
                Resend Link
              </button>
            ` : ''}
            <button class="btn-xs" style="background: rgba(59, 130, 246, 0.15); color: #93c5fd; border: 1px solid rgba(59, 130, 246, 0.3);" onclick="toggleAnonymous('${item.reference_code}')" title="Toggle public anonymity">
              ${item.is_anonymous ? '👁️ Unmask' : '🔒 Make Anon'}
            </button>
            <a href="/tribute/${item.reference_code}" target="_blank" class="btn-xs btn-verify" style="text-decoration: none;">
              View Tribute
            </a>
            <button class="btn-xs btn-personal" onclick="openPersonalModal('${item.reference_code}', '${escapeHtml(item.sender_bank_name || '')}', ${item.amount || 0})">
              Exclude (Personal)
            </button>
            <button class="btn-xs btn-danger-xs" onclick="openDeleteModal('${item.reference_code}', '${escapeHtml(item.sender_bank_name || '')}', ${item.amount || 0})">
              Delete
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

// 6. Tab: Personal / Excluded Transfers
function renderPersonalTable() {
  const tbody = document.getElementById('tbodyPersonal');
  if (!tbody) return;
  const search = (document.getElementById('searchPersonal')?.value || '').toLowerCase();
  const sym = currentData.currencySymbol || '₦';

  const personal = (currentData.personal || []).filter(item => {
    if (!search) return true;
    const combined = `${item.reference_code || ''} ${item.sender_bank_name || ''} ${item.remark || ''} ${item.raw_bank_alert || ''}`.toLowerCase();
    return combined.includes(search);
  });

  if (personal.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; padding: 32px; color: var(--text-secondary);">No personal transfers recorded. Any bank transactions excluded from donations will appear here.</td></tr>`;
    return;
  }

  tbody.innerHTML = personal.map(item => {
    return `
      <tr>
        <td style="font-weight: 700; color: #fbbf24;">${escapeHtml(item.reference_code)}</td>
        <td>
          <div style="font-weight: 600;">${escapeHtml(item.sender_bank_name || 'Personal Transfer')}</div>
          <div style="font-size: 11px; color: var(--text-muted);">${escapeHtml(item.preferred_channel === 'direct' ? 'Direct Bank Alert' : 'Exclusion')}</div>
        </td>
        <td style="font-weight: 700; color: #fbbf24;">${sym}${formatNumber(item.amount || 0)}</td>
        <td style="font-size: 12px; color: var(--text-secondary); max-width: 280px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
          ${escapeHtml(item.remark || item.raw_bank_alert || 'Marked as personal')}
        </td>
        <td style="font-size: 13px; color: var(--text-secondary);">${formatDate(item.created_at || item.verified_at)}</td>
        <td style="text-align: right;">
          <div class="action-group" style="justify-content: flex-end;">
            <button class="btn-xs btn-restore" onclick="restorePersonalRecord('${item.reference_code}')">
              Restore as Donation
            </button>
            <button class="btn-xs btn-danger-xs" onclick="openDeleteModal('${item.reference_code}', '${escapeHtml(item.sender_bank_name || '')}', ${item.amount || 0})">
              Delete
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

// 6. Tab 4: Audit Logs
async function fetchLogs() {
  const logsDisplay = document.getElementById('logsDisplay');
  const service = document.getElementById('logServiceFilter').value;
  const search = document.getElementById('searchLogs').value;

  try {
    let url = `/api/system/logs?limit=200`;
    if (service) url += `&service=${encodeURIComponent(service)}`;
    if (search) url += `&search=${encodeURIComponent(search)}`;

    const res = await fetch(url, {
      headers: getAuthHeaders()
    });
    if (res.status === 401) {
      localStorage.removeItem('admin_token');
      showLogin();
      return;
    }
    const json = await res.json();

    if (!json.success || !json.logs || json.logs.length === 0) {
      logsDisplay.innerHTML = `<div style="color: #888; text-align: center; padding: 24px;">No logs found matching criteria.</div>`;
      return;
    }

    logsDisplay.innerHTML = json.logs.map(log => {
      const time = new Date(log.created_at).toLocaleTimeString();
      let badgeClass = 'badge-system';
      if (log.service === 'whatsapp') badgeClass = 'badge-wa';
      else if (log.service === 'email-listener') badgeClass = 'badge-imap';
      else if (log.service === 'admin') badgeClass = 'badge-admin';
      else if (log.service === 'matcher') badgeClass = 'badge-matcher';

      return `
        <div class="log-row">
          <span style="color: #858585; margin-right: 8px;">[${time}]</span>
          <span class="log-service-badge ${badgeClass}">${escapeHtml(log.service)}</span>
          <span style="color: ${log.level === 'warn' ? '#dcdcaa' : log.level === 'error' ? '#f48771' : '#d4d4d4'};">
            ${escapeHtml(log.message)}
          </span>
        </div>
      `;
    }).join('');
  } catch (err) {
    logsDisplay.innerHTML = `<div style="color: #f48771; padding: 16px;">Failed to load logs: ${err.message}</div>`;
  }
}

// Actions & Modal Handlers

// Force Verify Modal
function openVerifyModal(ref, name, currentAmount) {
  document.getElementById('verifyRef').value = ref;
  document.getElementById('verifyModalSubtitle').textContent = `Confirm transfer for ${name} (${ref}). This will automatically send them a tribute link via WhatsApp.`;
  document.getElementById('verifyAmount').value = currentAmount > 0 ? currentAmount : '';
  document.getElementById('verifyRemark').value = '';
  document.getElementById('verifyModal').style.display = 'flex';
  document.getElementById('verifyAmount').focus();
}

document.getElementById('verifyForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const ref = document.getElementById('verifyRef').value;
  const amount = document.getElementById('verifyAmount').value;
  const remark = document.getElementById('verifyRemark').value;
  const btn = document.getElementById('btnConfirmVerify');

  btn.disabled = true;
  btn.textContent = 'Verifying & Sending WhatsApp...';

  try {
    const res = await fetch(`/api/admin/verify/${ref}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders()
      },
      body: JSON.stringify({ amount, remark })
    });
    if (res.status === 401) {
      localStorage.removeItem('admin_token');
      showLogin();
      return;
    }
    const result = await res.json();

    if (result.success) {
      alert(result.message);
      closeModal('verifyModal');
      await fetchAdminOverview();
    } else {
      alert(`Error: ${result.error}`);
    }
  } catch (err) {
    alert(`Request failed: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Confirm & Send WhatsApp';
  }
});

// Link Direct Transfer Modal
function openLinkModal(directRef, senderName, amount) {
  document.getElementById('linkDirectRef').value = directRef;
  document.getElementById('linkModalSubtitle').textContent = `Link transfer from "${senderName}" (₦${formatNumber(amount)}) to an existing pending donor:`;

  const select = document.getElementById('linkTargetSelect');
  select.innerHTML = '<option value="">-- Choose a pending pledge --</option>';

  const pending = currentData.pending || [];
  if (pending.length === 0) {
    select.innerHTML = '<option value="">(No pending pledges available to link)</option>';
  } else {
    pending.forEach(p => {
      const opt = document.createElement('option');
      opt.value = p.reference_code;
      opt.textContent = `${p.reference_code} - ${p.sender_bank_name} (${p.whatsapp_number || 'No Phone'})`;
      select.appendChild(opt);
    });
  }

  document.getElementById('linkModal').style.display = 'flex';
}

document.getElementById('linkForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const directRef = document.getElementById('linkDirectRef').value;
  const targetRef = document.getElementById('linkTargetSelect').value;
  const btn = document.getElementById('btnConfirmLink');

  if (!targetRef) {
    alert('Please select a pending pledge to link to.');
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Linking & Sending WhatsApp...';

  try {
    const res = await fetch('/api/admin/reassign', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders()
      },
      body: JSON.stringify({ directRef, targetRef })
    });
    if (res.status === 401) {
      localStorage.removeItem('admin_token');
      showLogin();
      return;
    }
    const result = await res.json();

    if (result.success) {
      alert(result.message);
      closeModal('linkModal');
      await fetchAdminOverview();
    } else {
      alert(`Error: ${result.error}`);
    }
  } catch (err) {
    alert(`Request failed: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Link & Send WhatsApp';
  }
});

// Phone Modal
function openPhoneModal(ref, senderName) {
  document.getElementById('phoneRef').value = ref;
  document.getElementById('phoneModalSubtitle').textContent = `Set contact info for "${senderName}" (${ref}) to send their magic tribute link via WhatsApp.`;
  document.getElementById('inputPhone').value = '';
  document.getElementById('inputName').value = senderName || '';
  document.getElementById('phoneModal').style.display = 'flex';
  document.getElementById('inputPhone').focus();
}

document.getElementById('phoneForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const ref = document.getElementById('phoneRef').value;
  const phone = document.getElementById('inputPhone').value;
  const name = document.getElementById('inputName').value;
  const btn = document.getElementById('btnConfirmPhone');

  btn.disabled = true;
  btn.textContent = 'Saving & Sending WhatsApp...';

  try {
    const parts = name.trim().split(/\s+/);
    const firstName = parts[0] || '';
    const lastName = parts.slice(1).join(' ') || '';

    const res = await fetch(`/api/admin/assign-phone/${ref}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders()
      },
      body: JSON.stringify({ phone, firstName, lastName, sendWhatsApp: true })
    });
    if (res.status === 401) {
      localStorage.removeItem('admin_token');
      showLogin();
      return;
    }
    const result = await res.json();

    if (result.success) {
      alert(result.message);
      closeModal('phoneModal');
      await fetchAdminOverview();
    } else {
      alert(`Error: ${result.error}`);
    }
  } catch (err) {
    alert(`Request failed: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save & Send WhatsApp';
  }
});

// Personal Exclusion Modal & Handlers
function openPersonalModal(ref, name, currentAmount) {
  const sym = currentData.currencySymbol || '₦';
  document.getElementById('personalRef').value = ref;
  document.getElementById('personalTargetRef').textContent = ref;
  document.getElementById('personalTargetName').textContent = name || 'Anonymous Bank Sender';
  document.getElementById('personalTargetAmount').textContent = currentAmount ? `${sym}${formatNumber(currentAmount)}` : `${sym}0.00`;
  document.getElementById('personalReason').value = 'Personal non-donation transfer from account owner';
  document.getElementById('personalModal').style.display = 'flex';
  document.getElementById('personalReason').focus();
}

document.getElementById('personalForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const ref = document.getElementById('personalRef').value;
  const reason = document.getElementById('personalReason').value.trim();
  const btn = document.getElementById('btnConfirmPersonal');

  btn.disabled = true;
  btn.textContent = 'Excluding...';

  try {
    const res = await fetch(`/api/admin/exclude-personal/${ref}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders()
      },
      body: JSON.stringify({ reason })
    });
    if (res.status === 401) {
      localStorage.removeItem('admin_token');
      showLogin();
      return;
    }
    const result = await res.json();

    if (result.success) {
      alert(result.message);
      closeModal('personalModal');
      await fetchAdminOverview();
    } else {
      alert(`Error: ${result.error}`);
    }
  } catch (err) {
    alert(`Request failed: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Confirm & Exclude from Total';
  }
});

async function restorePersonalRecord(ref) {
  if (!confirm(`Restore transaction ${ref} back to verified donations? It will be added back to the total raised and live board.`)) return;

  try {
    const res = await fetch(`/api/admin/restore/${ref}`, {
      method: 'POST',
      headers: getAuthHeaders()
    });
    if (res.status === 401) {
      localStorage.removeItem('admin_token');
      showLogin();
      return;
    }
    const result = await res.json();

    if (result.success) {
      alert(result.message);
      await fetchAdminOverview();
    } else {
      alert(`Error: ${result.error}`);
    }
  } catch (err) {
    alert(`Request failed: ${err.message}`);
  }
}

// Resend WhatsApp link
async function resendWhatsApp(ref) {
  if (!confirm(`Resend WhatsApp tribute link for ${ref}?`)) return;

  try {
    const res = await fetch(`/api/admin/resend-whatsapp/${ref}`, {
      method: 'POST',
      headers: getAuthHeaders()
    });
    if (res.status === 401) {
      localStorage.removeItem('admin_token');
      showLogin();
      return;
    }
    const result = await res.json();

    if (result.success) {
      alert(result.message);
    } else {
      alert(`Error: ${result.error}`);
    }
  } catch (err) {
    alert(`Request failed: ${err.message}`);
  }
}

// Delete Record Confirmation Modal & Handlers
function openDeleteModal(ref, name, amount) {
  const sym = currentData.currencySymbol || '₦';
  document.getElementById('deleteRef').value = ref;
  document.getElementById('deleteTargetRef').textContent = ref;
  document.getElementById('deleteTargetName').textContent = name || 'Anonymous';
  document.getElementById('deleteTargetAmount').textContent = amount ? `${sym}${formatNumber(amount)}` : 'Pending (No amount yet)';
  document.getElementById('deleteModal').style.display = 'flex';
}

function deleteRecord(ref, name, amount) {
  openDeleteModal(ref, name, amount);
}

document.getElementById('deleteForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const ref = document.getElementById('deleteRef').value;
  const btn = document.getElementById('btnConfirmDelete');

  btn.disabled = true;
  btn.textContent = 'Deleting...';

  try {
    const res = await fetch(`/api/admin/donation/${ref}`, {
      method: 'DELETE',
      headers: getAuthHeaders()
    });
    if (res.status === 401) {
      localStorage.removeItem('admin_token');
      showLogin();
      return;
    }
    const result = await res.json();

    if (result.success) {
      closeModal('deleteModal');
      await fetchAdminOverview();
    } else {
      alert(`Error: ${result.error}`);
    }
  } catch (err) {
    alert(`Request failed: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Permanently Delete';
  }
});

// Export CSV of Verified Donors
function exportVerifiedCsv() {
  const verified = currentData.verified || [];
  if (verified.length === 0) {
    alert('No verified donors to export.');
    return;
  }

  const headers = ['Reference', 'Bank Sender Name', 'Nickname', 'Amount', 'WhatsApp Number', 'Remark', 'Final Words', 'Verified Date'];
  const rows = verified.map(d => [
    `"${d.reference_code || ''}"`,
    `"${(d.sender_bank_name || '').replace(/"/g, '""')}"`,
    `"${(d.nickname || '').replace(/"/g, '""')}"`,
    d.amount || 0,
    `"${d.whatsapp_number || ''}"`,
    `"${(d.remark || '').replace(/"/g, '""')}"`,
    `"${(d.final_words || '').replace(/"/g, '""')}"`,
    `"${d.verified_at || d.created_at || ''}"`
  ]);

  const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `verified_donors_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// Export Logs as .txt
async function exportLogsTxt() {
  const service = document.getElementById('logServiceFilter').value;
  let url = `/api/system/logs?limit=500`;
  if (service) url += `&service=${encodeURIComponent(service)}`;

  try {
    const res = await fetch(url, {
      headers: getAuthHeaders()
    });
    if (res.status === 401) {
      localStorage.removeItem('admin_token');
      showLogin();
      return;
    }
    const json = await res.json();
    if (!json.success || !json.logs) return alert('Failed to export logs');

    const lines = json.logs.map(l => `[${l.created_at}] [${l.service.toUpperCase()}] [${l.level.toUpperCase()}] ${l.message}`);
    const blob = new Blob([lines.join('\n')], { type: 'text/plain' });
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = `system_logs_${new Date().toISOString().slice(0, 10)}.txt`;
    a.click();
    URL.revokeObjectURL(blobUrl);
  } catch (err) {
    alert('Export error: ' + err.message);
  }
}

function closeModal(id) {
  document.getElementById(id).style.display = 'none';
}

// Setup Tabs & Events
function setupTabs() {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));

      btn.classList.add('active');
      activeTab = btn.getAttribute('data-tab');
      document.getElementById(activeTab).classList.add('active');

      if (activeTab === 'personalTab') {
        renderPersonalTable();
      } else if (activeTab === 'logsTab') {
        fetchLogs();
      }
    });
  });
}

function setupEventListeners() {
  // 1. Step 1: Submit PIN / Password -> Requests OTP
  pinForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pin = pinInput.value.trim();
    if (!pin) return;

    pinSubmitBtn.disabled = true;
    pinSubmitBtn.textContent = 'Verifying Password...';
    pinError.style.display = 'none';

    try {
      const res = await fetch('/api/admin/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin })
      });
      const data = await res.json();

      if (res.ok && data.success && data.requireOtp) {
        currentOtpToken = data.otpToken;
        showStepOtp(data.maskedEmail);
      } else {
        pinError.style.display = 'block';
        pinError.textContent = data.error || 'Incorrect Password / PIN';
      }
    } catch (err) {
      pinError.style.display = 'block';
      pinError.textContent = 'Network or connection error. Please try again.';
    } finally {
      pinSubmitBtn.disabled = false;
      pinSubmitBtn.textContent = 'Continue to 2FA Verification';
    }
  });

  // 2. Step 2: Submit 6-digit OTP -> Authenticates Session
  if (otpForm) {
    otpForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const otp = otpInput.value.trim();
      if (!otp || !currentOtpToken) return;

      otpSubmitBtn.disabled = true;
      otpSubmitBtn.textContent = 'Authorizing...';
      otpError.style.display = 'none';

      try {
        const res = await fetch('/api/admin/verify-otp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ otpToken: currentOtpToken, otp })
        });
        const data = await res.json();

        if (res.ok && data.success && data.token) {
          localStorage.setItem('admin_token', data.token);
          if (data.honoreeName) {
            document.getElementById('honoreeNameDisplay').textContent = `Tribute & Donation Pathway for ${data.honoreeName}`;
          }
          stopOtpTimer();
          showApp();
          await fetchAdminOverview();
        } else {
          otpError.style.display = 'block';
          otpError.textContent = data.error || 'Invalid or expired verification code.';
        }
      } catch (err) {
        otpError.style.display = 'block';
        otpError.textContent = 'Network error while verifying OTP.';
      } finally {
        otpSubmitBtn.disabled = false;
        otpSubmitBtn.textContent = 'Authorize & Unlock Control Center';
      }
    });
  }

  // 3. Resend OTP Button
  if (btnResendOtp) {
    btnResendOtp.addEventListener('click', async () => {
      if (!currentOtpToken) return;
      btnResendOtp.disabled = true;
      btnResendOtp.textContent = 'Sending...';
      try {
        const res = await fetch('/api/admin/resend-otp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ otpToken: currentOtpToken })
        });
        const data = await res.json();
        if (res.ok && data.success) {
          startOtpTimer(600);
          alert('A fresh verification code has been dispatched to your Admin Telegram.');
        } else {
          alert(data.error || 'Failed to resend code.');
        }
      } catch (e) {
        alert('Network error. Could not resend verification code.');
      } finally {
        btnResendOtp.disabled = false;
        btnResendOtp.textContent = 'Resend Code';
      }
    });
  }

  // 4. Back to Password
  if (btnBackToPin) {
    btnBackToPin.addEventListener('click', () => {
      stopOtpTimer();
      showStepPin();
    });
  }

  // 5. Logout
  btnLogout.addEventListener('click', async () => {
    try {
      await fetch('/api/admin/logout', {
        method: 'POST',
        headers: getAuthHeaders()
      });
    } catch (e) {}
    localStorage.removeItem('admin_token');
    showLogin();
  });

  btnRefreshAll.addEventListener('click', async () => {
    const icon = btnRefreshAll.querySelector('svg');
    const textEl = document.getElementById('btnRefreshAllText') || btnRefreshAll.querySelector('span');
    btnRefreshAll.disabled = true;
    btnRefreshAll.classList.add('btn-refreshing');
    if (icon) icon.classList.add('spin-icon');
    if (textEl) textEl.textContent = 'Refreshing...';

    try {
      await fetchAdminOverview();
      if (textEl) textEl.textContent = '✓ Updated';
      setTimeout(() => {
        if (textEl) textEl.textContent = 'Refresh';
      }, 900);
    } catch (e) {
      if (textEl) textEl.textContent = 'Refresh';
    } finally {
      btnRefreshAll.disabled = false;
      btnRefreshAll.classList.remove('btn-refreshing');
      if (icon) icon.classList.remove('spin-icon');
    }
  });

  document.getElementById('searchPending').addEventListener('input', renderPendingTable);
  document.getElementById('searchVerified').addEventListener('input', renderVerifiedTable);
  document.getElementById('searchPersonal')?.addEventListener('input', renderPersonalTable);
  document.getElementById('btnExportCsv').addEventListener('click', exportVerifiedCsv);

  document.getElementById('logServiceFilter').addEventListener('change', fetchLogs);
  document.getElementById('searchLogs').addEventListener('input', fetchLogs);

  const btnRefreshLogs = document.getElementById('btnRefreshLogs');
  if (btnRefreshLogs) {
    btnRefreshLogs.addEventListener('click', async () => {
      const icon = btnRefreshLogs.querySelector('svg');
      const textEl = document.getElementById('btnRefreshLogsText') || btnRefreshLogs.querySelector('span');
      btnRefreshLogs.disabled = true;
      btnRefreshLogs.classList.add('btn-refreshing');
      if (icon) icon.classList.add('spin-icon');
      if (textEl) textEl.textContent = 'Refreshing...';

      try {
        await fetchLogs();
        if (textEl) textEl.textContent = '✓ Updated';
        setTimeout(() => {
          if (textEl) textEl.textContent = 'Refresh';
        }, 900);
      } catch (e) {
        if (textEl) textEl.textContent = 'Refresh';
      } finally {
        btnRefreshLogs.disabled = false;
        btnRefreshLogs.classList.remove('btn-refreshing');
        if (icon) icon.classList.remove('spin-icon');
      }
    });
  }
  document.getElementById('btnExportLogs').addEventListener('click', exportLogsTxt);

  // Close modals on backdrop click
  document.querySelectorAll('.modal-overlay').forEach(overlay => {
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) {
        overlay.style.display = 'none';
      }
    });
  });

  // Auto-refresh every 30 seconds
  setInterval(() => {
    if (adminApp.style.display !== 'none') {
      fetchAdminOverview();
    }
  }, 30000);
}

// Utility Helpers
function formatNumber(num) {
  return parseFloat(num || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatDate(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function cleanPhoneForWa(phone) {
  if (!phone) return '';
  let clean = phone.replace(/[^0-9]/g, '');
  if (clean.startsWith('0') && clean.length === 11) {
    clean = '234' + clean.slice(1);
  }
  return clean;
}

function escapeHtml(str) {
  if (!str) return '';
  return str.toString()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

  async function toggleAnonymous(ref) {
    try {
      const res = await fetch(`/api/admin/toggle-anonymous/${encodeURIComponent(ref)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders()
        }
      });
      const result = await res.json();
      if (!res.ok) {
        alert(`Error: ${result.error || 'Failed to toggle anonymity'}`);
        return;
      }
      await loadOverview();
    } catch (err) {
      alert(`Failed to toggle anonymity: ${err.message}`);
    }
  }

  // Expose ONLY safe modal and action dispatchers to window for HTML onclick attributes
  window.openVerifyModal = openVerifyModal;
  window.openLinkModal = openLinkModal;
  window.openPhoneModal = openPhoneModal;
  window.openPersonalModal = openPersonalModal;
  window.openDeleteModal = openDeleteModal;
  window.restorePersonalRecord = restorePersonalRecord;
  window.resendWhatsApp = resendWhatsApp;
  window.toggleAnonymous = toggleAnonymous;
  window.deleteRecord = deleteRecord;
  window.closeModal = closeModal;
})();

