let allDonations = [];
let currentCurrency = '₦';
let currentHonoree = 'Our Honoree';
let lastFetchTime = new Date();

async function fetchDashboardData() {
  const refreshBtn = document.getElementById('refreshBtn');
  if (refreshBtn) refreshBtn.textContent = '⏳ Refreshing...';

  try {
    const res = await fetch('/api/donations/public');
    const data = await res.json();

    if (!data.success) {
      console.error('Error in API response:', data);
      return;
    }

    allDonations = data.donations || [];
    currentCurrency = data.currencySymbol || '₦';
    currentHonoree = data.honoreeName || 'Our Honoree';
    lastFetchTime = new Date();

    // Update Header & Memorial Column
    const honoreeEl = document.getElementById('honoreeTag');
    if (honoreeEl) honoreeEl.textContent = 'Forever in our hearts';

    document.getElementById('pageTitle').textContent = `Donation towards the burial of our friend and brother ${currentHonoree}`;
    document.getElementById('thFinalWords').innerHTML = `Personal Words to <strong>${currentHonoree}</strong>`;
    document.title = `Donation towards the burial of our friend and brother ${currentHonoree}`;

    // Update Stats
    const totalAmount = data.stats?.total_amount || 0;
    const verifiedCount = data.stats?.verified_count || 0;
    const pendingCount = data.stats?.pending_count || 0;

    document.getElementById('statTotalAmount').textContent = `${currentCurrency}${Number(totalAmount).toLocaleString()}`;
    document.getElementById('statTotalDonors').textContent = verifiedCount.toLocaleString();
    document.getElementById('statPendingCount').textContent = pendingCount.toLocaleString();

    // Render Table
    renderTable(allDonations);
    updateLastUpdatedText();

  } catch (err) {
    console.error('Error fetching dashboard data:', err);
    document.getElementById('tableBody').innerHTML = `
      <tr>
        <td colspan="6" style="text-align: center; color: #f87171; padding: 30px;">
          Failed to load live data. Please check your connection and refresh.
        </td>
      </tr>
    `;
  } finally {
    if (refreshBtn) refreshBtn.textContent = '🔄 Refresh';
  }
}

function renderTable(donations) {
  const tbody = document.getElementById('tableBody');
  const mobileFeed = document.getElementById('mobileTributeFeed');

  if (donations.length === 0) {
    const emptyHtml = `
      <div style="text-align: center; padding: 48px 20px; color: var(--text-muted);">
        <div style="width: 48px; height: 48px; margin: 0 auto 12px; border-radius: var(--radius-sm); background: rgba(30, 41, 59, 0.6); display: flex; align-items: center; justify-content: center; border: 1px solid var(--border);">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="color: var(--text-muted);"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
        </div>
        <strong style="display: block; font-size: 15px; color: var(--text-main); margin-bottom: 4px;">No Verified Donations Recorded Yet</strong>
        <span style="font-size: 13px;">Be the first to make a donation transfer and dedicate your personal words.</span>
      </div>
    `;

    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="6">${emptyHtml}</td></tr>`;
    }
    if (mobileFeed) {
      mobileFeed.innerHTML = emptyHtml;
    }
    return;
  }

  // 1. Render Desktop Table (6 Columns: #, Donor, Preferred Name, Amount, Final Words, Date)
  if (tbody) {
    tbody.innerHTML = donations.map((item, index) => {
      const formattedAmount = `${currentCurrency}${Number(item.amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      const dateFormatted = item.verified_at ? new Date(item.verified_at).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      }) : 'Verified';

      const isAnon = Boolean(item.is_anonymous);
      const bankNameDisplay = isAnon
        ? `<div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
             <span style="font-weight: 700; color: #93c5fd; font-size: 13.5px;">${escapeHtml(item.sender_bank_name)}</span>
             <span class="pill" style="font-size: 10px; padding: 1px 6px; background: rgba(59, 130, 246, 0.2); border: 1px solid rgba(59, 130, 246, 0.4); color: #93c5fd;">🔒 Anonymous</span>
           </div>`
        : `<div style="font-weight: 700; color: var(--text-main); font-size: 13.5px;">${escapeHtml(item.sender_bank_name)}</div>`;

      const nicknameDisplay = item.nickname
        ? `<span style="font-weight: 600; color: #93c5fd; font-size: 13px; background: rgba(37, 99, 235, 0.15); padding: 2px 8px; border-radius: var(--radius-xs); border: 1px solid rgba(59, 130, 246, 0.3);">${escapeHtml(item.nickname)}</span>`
        : `<span style="color: var(--text-light); font-size: 13px;">—</span>`;

      const finalWordsText = item.final_words 
        ? `<div class="tribute-quote">"${escapeHtml(item.final_words)}"</div>` 
        : '<span style="color: var(--text-light);">—</span>';

      return `
        <tr>
          <td style="font-family: var(--font-mono); font-size: 12px; color: var(--text-light); font-weight: 600;">#${String(index + 1).padStart(2, '0')}</td>
          <td>${bankNameDisplay}</td>
          <td>${nicknameDisplay}</td>
          <td class="amount-cell">${formattedAmount}</td>
          <td>${finalWordsText}</td>
          <td>
            <span class="pill pill-green" style="padding: 2px 8px; font-size: 11px;">${dateFormatted}</span>
          </td>
        </tr>
      `;
    }).join('');
  }

  // 2. Render Mobile Tribute Feed Cards (< 768px)
  if (mobileFeed) {
    mobileFeed.innerHTML = donations.map((item) => {
      const formattedAmount = `${currentCurrency}${Number(item.amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      const dateFormatted = item.verified_at ? new Date(item.verified_at).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      }) : 'Verified';

      const isAnon = Boolean(item.is_anonymous);
      const initials = isAnon
        ? '🔒'
        : (item.nickname || item.sender_bank_name || 'D')
          .split(' ')
          .filter(Boolean)
          .map(n => n[0])
          .join('')
          .substring(0, 2)
          .toUpperCase();

      const bankNameMobile = isAnon
        ? `<div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
             <span class="donor-bank-name" style="color: #93c5fd;">${escapeHtml(item.sender_bank_name)}</span>
             <span class="pill" style="font-size: 9.5px; padding: 1px 5px; background: rgba(59, 130, 246, 0.2); border: 1px solid rgba(59, 130, 246, 0.4); color: #93c5fd;">🔒 Anonymous</span>
           </div>`
        : `<div class="donor-bank-name">${escapeHtml(item.sender_bank_name)}</div>`;

      return `
        <div class="mobile-tribute-card">
          <div class="mobile-card-top">
            <div class="donor-badge-group">
              <div class="donor-avatar" style="${isAnon ? 'background: rgba(30, 58, 138, 0.4); border-color: rgba(96, 165, 250, 0.4);' : ''}">${initials}</div>
              <div class="donor-names">
                ${bankNameMobile}
                ${item.nickname ? `<div class="donor-nickname-tag">${escapeHtml(item.nickname)}</div>` : ''}
              </div>
            </div>
            <div class="donor-amount-badge">${formattedAmount}</div>
          </div>
          ${item.final_words ? `
            <div class="mobile-card-quote">
              "${escapeHtml(item.final_words)}"
            </div>
          ` : ''}
          <div class="mobile-card-footer" style="justify-content: flex-end;">
            <span>${dateFormatted}</span>
          </div>
        </div>
      `;
    }).join('');
  }
}

function escapeHtml(text) {
  if (!text) return '';
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// Search Filter
document.getElementById('searchInput').addEventListener('input', (e) => {
  const query = e.target.value.toLowerCase().trim();
  if (!query) {
    renderTable(allDonations);
    return;
  }

  const filtered = allDonations.filter(item => {
    return (
      (item.sender_bank_name && item.sender_bank_name.toLowerCase().includes(query)) ||
      (item.nickname && item.nickname.toLowerCase().includes(query)) ||
      (item.final_words && item.final_words.toLowerCase().includes(query))
    );
  });

  renderTable(filtered);
});

// Manual Refresh
document.getElementById('refreshBtn').addEventListener('click', () => {
  fetchDashboardData();
});

function updateLastUpdatedText() {
  const el = document.getElementById('lastUpdatedText');
  if (!el) return;
  const now = new Date();
  const seconds = Math.floor((now - lastFetchTime) / 1000);
  if (seconds < 5) {
    el.textContent = 'Live: Updated just now';
  } else {
    el.textContent = `Live: Updated ${seconds}s ago`;
  }
}

// Auto update timer text every 5 seconds
setInterval(updateLastUpdatedText, 5000);

// Auto fetch new donations every 15 seconds
setInterval(fetchDashboardData, 15000);

// Initial Load
fetchDashboardData();
