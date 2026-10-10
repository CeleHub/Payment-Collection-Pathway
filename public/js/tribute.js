let currentRef = null;
let currentCurrency = '₦';
let currentHonoree = 'Our Honoree';
let currentDonation = null;

// Extract Reference Code from URL Path or Query String
function getReferenceFromUrl() {
  const params = new URLSearchParams(window.location.search);
  if (params.get('ref')) return params.get('ref').toUpperCase();

  const parts = window.location.pathname.split('/').filter(Boolean);
  const last = parts[parts.length - 1];
  if (last && last.toUpperCase().startsWith('DON-')) {
    return last.toUpperCase();
  }
  return last || null;
}

// Load Tribute Details from Backend
async function loadTributeDetails() {
  currentRef = getReferenceFromUrl();

  if (!currentRef) {
    showError();
    return;
  }

  try {
    const res = await fetch(`/api/donations/tribute/${currentRef}`);
    const data = await res.json();

    if (!res.ok || !data.success || !data.donation) {
      showError();
      return;
    }

    const donation = data.donation;
    currentDonation = donation;
    currentCurrency = data.currencySymbol || '₦';
    currentHonoree = data.honoreeName || 'Our Honoree';

    // Update Header
    const honoreeTagEl = document.getElementById('honoreeTag');
    if (honoreeTagEl) honoreeTagEl.textContent = 'Forever in our hearts';

    const pageTitleEl = document.getElementById('pageTitle');
    if (pageTitleEl) pageTitleEl.textContent = `Donation towards the burial of our friend and brother ${currentHonoree}`;

    const finalWordsLabel = document.getElementById('finalWordsLabel');
    if (finalWordsLabel) {
      finalWordsLabel.innerHTML = `
        Heartfelt Words to ${currentHonoree}
        <span class="label-desc">(Your personal condolence, heartfelt memories, or message)</span>
      `;
    }
    document.title = `Donation - ${currentHonoree} (${donation.reference_code})`;

    // Populate Locked Immutable Bank Records
    document.getElementById('dispSenderName').textContent = donation.sender_bank_name || 'Bank Donor';
    document.getElementById('dispAmount').textContent = `${currentCurrency}${Number(donation.amount || 0).toLocaleString()}`;
    document.getElementById('dispRef').textContent = donation.reference_code;

    if (donation.verified_at) {
      const dateObj = new Date(donation.verified_at);
      document.getElementById('dispDate').textContent = dateObj.toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    } else {
      document.getElementById('dispDate').innerHTML = `<span style="color: #797673;">Pending Transfer</span>`;
    }

    // Nickname Handling: Hide completely for anonymous donors to prevent identity leaks
    const nicknameGroup = document.getElementById('nicknameGroup');
    const nicknameEl = document.getElementById('nickname');
    if (donation.is_anonymous) {
      if (nicknameGroup) nicknameGroup.style.display = 'none';
      if (nicknameEl) nicknameEl.value = '';
    } else {
      if (nicknameGroup) nicknameGroup.style.display = 'block';
      if (nicknameEl) {
        const isCustomNickname = donation.nickname && donation.nickname !== donation.first_name && donation.nickname !== donation.sender_bank_name;
        nicknameEl.value = isCustomNickname ? donation.nickname : '';
      }
    }

    // Read-Only Anonymity Status Badge
    const anonBadge = document.getElementById('anonBadgeContainer');
    const anonTagPreview = document.getElementById('anonTagPreview');
    if (anonBadge) {
      if (donation.is_anonymous) {
        anonBadge.style.display = 'block';
        if (anonTagPreview && donation.anonymous_code) {
          anonTagPreview.textContent = `Anonymous User ${donation.anonymous_code}`;
        }
      } else {
        anonBadge.style.display = 'none';
      }
    }

    // Populate Final Words
    const finalWordsEl = document.getElementById('final_words');
    if (finalWordsEl) {
      finalWordsEl.value = donation.final_words || '';
    }

  } catch (err) {
    console.error('Error fetching donation data:', err);
    showError();
  }
}

function showError() {
  document.getElementById('mainCard').style.display = 'none';
  document.getElementById('errorCard').style.display = 'block';
}

// Handle Form Update (PUT)
const form = document.getElementById('tributeForm');
if (form) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();

    const saveBtn = document.getElementById('saveBtn');
    const originalText = saveBtn.innerHTML;
    saveBtn.disabled = true;
    saveBtn.innerHTML = `<span>Saving changes...</span>`;

    const isAnon = Boolean(currentDonation && currentDonation.is_anonymous);
    const nicknameVal = isAnon ? '' : (document.getElementById('nickname')?.value.trim() || '');
    const finalWordsVal = document.getElementById('final_words')?.value.trim() || '';

    // Anonymity is locked once created - only nickname (for non-anonymous) and personal words are updated
    const payload = {
      nickname: nicknameVal,
      final_words: finalWordsVal
    };

    try {
      const response = await fetch(`/api/donations/tribute/${currentRef}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const result = await response.json();

      if (!response.ok) {
        alert(`Error: ${result.error || 'Failed to update donation details.'}`);
        saveBtn.disabled = false;
        saveBtn.innerHTML = originalText;
        return;
      }

      // Display Success Banner
      const successNotice = document.getElementById('successNotice');
      if (successNotice) {
        successNotice.style.display = 'flex';
        successNotice.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }

      saveBtn.disabled = false;
      saveBtn.innerHTML = `<span>Changes Saved</span>`;
      setTimeout(() => {
        saveBtn.innerHTML = originalText;
      }, 3000);

    } catch (err) {
      console.error('Save error:', err);
      alert('An error occurred while saving your details.');
      saveBtn.disabled = false;
      saveBtn.innerHTML = originalText;
    }
  });
}

// Initial Load
loadTributeDetails();
