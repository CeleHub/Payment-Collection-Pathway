let currentConfig = null;
let verifiedBank = null;

// Anti-Tampering Shield Watchdog for Bank Remittance Details
function installAntiTamperingShield() {
  const accountNumEl = document.getElementById('modalAccountNum');
  const bankNameEl = document.getElementById('modalBankName');
  const accountNameEl = document.getElementById('modalAccountName');
  if (!accountNumEl || !window.MutationObserver) return;

  const observer = new MutationObserver(() => {
    if (!verifiedBank || !verifiedBank.accountNumber) return;

    let tampered = false;
    if (accountNumEl.textContent.trim() !== verifiedBank.accountNumber) {
      accountNumEl.textContent = verifiedBank.accountNumber;
      tampered = true;
    }
    if (bankNameEl && bankNameEl.textContent.trim() !== verifiedBank.name) {
      bankNameEl.textContent = verifiedBank.name;
      tampered = true;
    }
    if (accountNameEl && accountNameEl.textContent.trim() !== verifiedBank.accountName) {
      accountNameEl.textContent = verifiedBank.accountName;
      tampered = true;
    }

    if (tampered) {
      console.warn('🚨 [SECURITY SHIELD] Attempted alteration of destination bank details detected and blocked.');
      const alertBox = document.getElementById('tamperAlertBox');
      if (alertBox) {
        alertBox.style.display = 'block';
        setTimeout(() => { alertBox.style.display = 'none'; }, 6000);
      }
    }
  });

  observer.observe(accountNumEl, { childList: true, characterData: true, subtree: true });
  if (bankNameEl) observer.observe(bankNameEl, { childList: true, characterData: true, subtree: true });
  if (accountNameEl) observer.observe(accountNameEl, { childList: true, characterData: true, subtree: true });
}

// Load Config from Backend
async function loadConfig() {
  try {
    const res = await fetch('/api/config');
    const data = await res.json();
    currentConfig = data;

    const honoreeEl = document.getElementById('honoreeTag');
    if (honoreeEl) honoreeEl.textContent = 'Forever in our hearts';

    if (data.honoreeName) {
      const titleEl = document.getElementById('pageTitle');
      if (titleEl) titleEl.textContent = `Donation towards the burial of our friend and brother ${data.honoreeName}`;
      document.title = `Donation towards the burial of our friend and brother ${data.honoreeName}`;
    }

    if (data.bank) {
      verifiedBank = Object.freeze({ ...data.bank });

      const bankNameEl = document.getElementById('modalBankName');
      if (bankNameEl) bankNameEl.textContent = verifiedBank.name;

      const accountNumEl = document.getElementById('modalAccountNum');
      if (accountNumEl) accountNumEl.textContent = verifiedBank.accountNumber;

      const accountNameEl = document.getElementById('modalAccountName');
      if (accountNameEl) accountNameEl.textContent = verifiedBank.accountName;

      const noticeEl = document.getElementById('modalAccountNameNotice');
      if (noticeEl) noticeEl.textContent = `"${verifiedBank.accountName}"`;

      installAntiTamperingShield();
    }
  } catch (err) {
    console.error('Failed to load portal configuration:', err);
  }
}

// Form Submission for 3-field Minimal Pledge
const form = document.getElementById('pledgeForm');
if (form) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();

    const submitBtn = document.getElementById('submitBtn');
    const originalBtnText = submitBtn.innerHTML;
    submitBtn.disabled = true;
    submitBtn.innerHTML = `<span>Recording details...</span>`;

    const firstName = document.getElementById('first_name').value.trim();
    const lastName = document.getElementById('last_name').value.trim();
    const whatsappNumber = document.getElementById('whatsapp_number').value.trim();

    if (!firstName || !lastName || !whatsappNumber) {
      alert('Please fill out all fields.');
      submitBtn.disabled = false;
      submitBtn.innerHTML = originalBtnText;
      return;
    }

    const isAnonymousEl = document.getElementById('is_anonymous');
    const isAnonymous = isAnonymousEl ? isAnonymousEl.checked : false;

    const payload = {
      first_name: firstName,
      last_name: lastName,
      whatsapp_number: whatsappNumber,
      is_anonymous: isAnonymous
    };

    try {
      const response = await fetch('/api/donations/pledge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const result = await response.json();

      if (!response.ok) {
        alert(`Error: ${result.error || 'Failed to submit details.'}`);
        submitBtn.disabled = false;
        submitBtn.innerHTML = originalBtnText;
        return;
      }

      // Populate Modal with Transfer Instructions
      const refCode = result.data.reference_code;
      const refCodeEl = document.getElementById('modalRefCode');
      if (refCodeEl) refCodeEl.textContent = refCode;

      if (result.data.bank) {
        document.getElementById('modalBankName').textContent = result.data.bank.name;
        document.getElementById('modalAccountNum').textContent = result.data.bank.accountNumber;
        document.getElementById('modalAccountName').textContent = result.data.bank.accountName;
      }

      // Populate Anonymous Indicator
      const anonRow = document.getElementById('modalAnonStatusRow');
      const anonNameEl = document.getElementById('modalAnonName');
      if (result.data.is_anonymous) {
        if (anonRow) anonRow.style.display = 'flex';
        if (anonNameEl) {
          const code = result.data.anonymous_code || 'JAF-001';
          anonNameEl.textContent = `🔒 Anonymous User ${code}`;
        }
      } else {
        if (anonRow) anonRow.style.display = 'none';
      }

      // Open Modal
      document.getElementById('transferModal').classList.add('open');
      submitBtn.disabled = false;
      submitBtn.innerHTML = originalBtnText;

    } catch (err) {
      console.error('Submission error:', err);
      alert('An unexpected network error occurred while connecting to the server.');
      submitBtn.disabled = false;
      submitBtn.innerHTML = originalBtnText;
    }
  });
}

// Tactile Clipboard Helper with Anti-Diversion Protection
function copyToClipboard(elementId, btnElement) {
  const el = document.getElementById(elementId);
  if (!el) return;

  // Anti-Diversion Shield: Always copy from sealed bank object rather than potentially modified DOM
  let text = el.textContent.trim();
  if (elementId === 'modalAccountNum' && verifiedBank && verifiedBank.accountNumber) {
    text = verifiedBank.accountNumber;
  }

  const btn = btnElement || (window.event ? (window.event.currentTarget || window.event.target) : null);

  const applySuccessStyle = () => {
    if (btn) {
      const origHtml = btn.innerHTML;
      btn.innerHTML = '✓ Copied!';
      btn.style.background = '#10b981';
      btn.style.color = '#ffffff';
      btn.style.borderColor = '#10b981';
      btn.style.transform = 'scale(1.05)';

      setTimeout(() => {
        btn.innerHTML = origHtml;
        btn.style.background = '';
        btn.style.color = '';
        btn.style.borderColor = '';
        btn.style.transform = '';
      }, 2000);
    }
  };

  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(applySuccessStyle).catch(() => {
      fallbackCopyText(text, applySuccessStyle);
    });
  } else {
    fallbackCopyText(text, applySuccessStyle);
  }
}

function fallbackCopyText(text, callback) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  ta.style.top = '-9999px';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  try {
    document.execCommand('copy');
    if (callback) callback();
  } catch (err) {
    console.error('Fallback copy failed:', err);
  }
  document.body.removeChild(ta);
}

function closeModal() {
  document.getElementById('transferModal').classList.remove('open');
}

function closeModalAndRedirect() {
  closeModal();
  window.location.href = '/dashboard';
}

// Initialize and synchronize custom tactile checkbox UI
function initAnonymousCheckbox() {
  const anonInput = document.getElementById('is_anonymous');
  const anonContainer = document.getElementById('anonCheckboxContainer');
  if (!anonInput || !anonContainer) return;

  const updateState = () => {
    if (anonInput.checked) {
      anonContainer.classList.add('checked');
    } else {
      anonContainer.classList.remove('checked');
    }
  };

  anonInput.addEventListener('change', updateState);

  // If clicked directly on container padding outside label
  anonContainer.addEventListener('click', (e) => {
    if (e.target === anonContainer) {
      anonInput.checked = !anonInput.checked;
      updateState();
    }
  });

  updateState();
}

// Initialize on page load
loadConfig();
initAnonymousCheckbox();
