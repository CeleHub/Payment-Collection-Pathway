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

    // Update Header & Column
    document.getElementById('honoreeTag').textContent = `Tributes & Fund for ${currentHonoree}`;
    document.getElementById('pageTitle').textContent = `Memorial Fund & Tributes for ${currentHonoree}`;
    document.getElementById('thFinalWords').innerHTML = `Final Words to <strong>${currentHonoree}</strong>`;
    document.title = `Live Tributes for ${currentHonoree}`;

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
        <td colspan="7" style="text-align: center; color: #d83b01; padding: 30px;">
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
  if (!tbody) return;

  if (donations.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="7" style="text-align: center; padding: 48px; color: var(--text-secondary);">
          <div style="font-size: 32px; margin-bottom: 8px;">🕊️</div>
          <strong>No verified donations yet.</strong><br>
          Be the first to pledge a tribute!
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = donations.map((item, index) => {
    const formattedAmount = `${currentCurrency}${Number(item.amount).toLocaleString()}`;
    const dateFormatted = item.verified_at ? new Date(item.verified_at).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }) : 'Verified';

    const remarkText = item.remark ? escapeHtml(item.remark) : '<span style="color:#aaa;">—</span>';
    const finalWordsText = item.final_words 
      ? `<div class="tribute-quote">"${escapeHtml(item.final_words)}"</div>` 
      : '<span style="color:#aaa;">—</span>';

    return `
      <tr>
        <td style="color: var(--text-secondary); font-weight: 600;">${index + 1}</td>
        <td>
          <strong>${escapeHtml(item.sender_bank_name)}</strong>
        </td>
        <td>
          <span style="font-weight: 600; color: #004578;">${escapeHtml(item.nickname)}</span>
        </td>
        <td class="amount-cell">${formattedAmount}</td>
        <td>${remarkText}</td>
        <td>${finalWordsText}</td>
        <td>
          <span class="badge-status">✓ ${dateFormatted}</span>
        </td>
      </tr>
    `;
  }).join('');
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
      (item.remark && item.remark.toLowerCase().includes(query)) ||
      (item.final_words && item.final_words.toLowerCase().includes(query))
    );
  });

  renderTable(filtered);
});

// CSV Export
document.getElementById('exportBtn').addEventListener('click', () => {
  if (allDonations.length === 0) {
    alert('No records available to export.');
    return;
  }

  const headers = [
    '#',
    'Name of Sender (From Bank Transfer)',
    'Common Name / Nickname',
    'Amount',
    'Remark',
    `Final Words to ${currentHonoree}`,
    'Date Verified'
  ];

  const rows = allDonations.map((item, idx) => [
    idx + 1,
    `"${(item.sender_bank_name || '').replace(/"/g, '""')}"`,
    `"${(item.nickname || '').replace(/"/g, '""')}"`,
    item.amount,
    `"${(item.remark || '').replace(/"/g, '""')}"`,
    `"${(item.final_words || '').replace(/"/g, '""')}"`,
    `"${item.verified_at || ''}"`
  ]);

  const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map(e => e.join(','))].join('\n');
  const encodedUri = encodeURI(csvContent);
  const link = document.createElement('a');
  link.setAttribute('href', encodedUri);
  link.setAttribute('download', `tributes_${currentHonoree.replace(/\s+/g, '_')}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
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

