let currentConfig = null;

// Load Config from Backend
async function loadConfig() {
  try {
    const res = await fetch('/api/config');
    const data = await res.json();
    currentConfig = data;

    if (data.honoreeName) {
      document.getElementById('honoreeTag').textContent = `Tribute for ${data.honoreeName}`;
      document.getElementById('finalWordsLabel').innerHTML = `
        Final Words to ${data.honoreeName}
        <span class="label-desc">(A personal message or tribute)</span>
      `;
      document.title = `Tribute & Donation for ${data.honoreeName}`;
    }

    if (data.bank) {
      document.getElementById('currencySymbol').textContent = data.bank.currencySymbol || '₦';
      document.getElementById('modalBankName').textContent = data.bank.name;
      document.getElementById('modalAccountNum').textContent = data.bank.accountNumber;
      document.getElementById('modalAccountName').textContent = data.bank.accountName;
    }
  } catch (err) {
    console.error('Failed to load config:', err);
  }
}

// Quick amount chips
document.querySelectorAll('.amount-chip').forEach(chip => {
  chip.addEventListener('click', () => {
    document.querySelectorAll('.amount-chip').forEach(c => c.classList.remove('active'));
    chip.classList.add('active');
    const amount = chip.getAttribute('data-amount');
    document.getElementById('amount').value = amount;
  });
});

document.getElementById('amount').addEventListener('input', () => {
  document.querySelectorAll('.amount-chip').forEach(c => c.classList.remove('active'));
});

// Channel switcher logic
const channelRadios = document.querySelectorAll('input[name="preferred_channel"]');
const contactLabel = document.getElementById('contactLabel');
const contactDesc = document.getElementById('contactDesc');
const contactInput = document.getElementById('contact_value');

function updateContactField(selectedChannel) {
  document.querySelectorAll('.channel-option').forEach(opt => opt.classList.remove('active'));
  const activeLabel = document.querySelector(`input[name="preferred_channel"][value="${selectedChannel}"]`)?.closest('.channel-option');
  if (activeLabel) activeLabel.classList.add('active');

  if (selectedChannel === 'whatsapp') {
    contactLabel.innerHTML = `WhatsApp Phone Number <span style="color:#d83b01;">*</span>`;
    contactDesc.textContent = `(We will send your payment receipt via WhatsApp)`;
    contactInput.type = 'tel';
    contactInput.placeholder = 'e.g., 08012345678';
  } else if (selectedChannel === 'telegram') {
    contactLabel.innerHTML = `Telegram Username or Chat ID <span style="color:#d83b01;">*</span>`;
    contactDesc.textContent = `(We will message your Telegram account upon verification)`;
    contactInput.type = 'text';
    contactInput.placeholder = 'e.g., @your_username or chat ID';
  } else if (selectedChannel === 'email') {
    contactLabel.innerHTML = `Email Address <span style="color:#d83b01;">*</span>`;
    contactDesc.textContent = `(We will email your official confirmation receipt)`;
    contactInput.type = 'email';
    contactInput.placeholder = 'you@example.com';
  }
}

channelRadios.forEach(radio => {
  radio.addEventListener('change', (e) => {
    updateContactField(e.target.value);
  });
});

// Form Submission
document.getElementById('donationForm').addEventListener('submit', async (e) => {
  e.preventDefault();

  const submitBtn = document.getElementById('submitBtn');
  const originalBtnText = submitBtn.innerHTML;
  submitBtn.disabled = true;
  submitBtn.innerHTML = `<span>Recording details...</span>`;

  const selectedChannel = document.querySelector('input[name="preferred_channel"]:checked')?.value || 'whatsapp';
  const contactVal = contactInput.value.trim();

  const payload = {
    sender_bank_name: document.getElementById('sender_bank_name').value.trim(),
    nickname: document.getElementById('nickname').value.trim(),
    amount: document.getElementById('amount').value,
    remark: document.getElementById('remark').value.trim(),
    final_words: document.getElementById('final_words').value.trim(),
    preferred_channel: selectedChannel,
    email: selectedChannel === 'email' ? contactVal : '',
    whatsapp_number: selectedChannel === 'whatsapp' ? contactVal : '',
    telegram_id: selectedChannel === 'telegram' ? contactVal : ''
  };

  try {
    const response = await fetch('/api/donations/pledge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    const result = await response.json();

    if (!response.ok) {
      alert(`Error: ${result.error || 'Failed to submit pledge.'}`);
      submitBtn.disabled = false;
      submitBtn.innerHTML = originalBtnText;
      return;
    }

    // Populate Modal with Transfer Instructions
    const currency = result.data.currency_symbol || '₦';
    document.getElementById('modalAmount').textContent = `${currency}${Number(result.data.amount).toLocaleString()}`;
    document.getElementById('modalRefCode').textContent = result.data.reference_code;
    document.getElementById('modalRefCodeCallout').textContent = result.data.reference_code;

    if (result.data.bank) {
      document.getElementById('modalBankName').textContent = result.data.bank.name;
      document.getElementById('modalAccountNum').textContent = result.data.bank.accountNumber;
      document.getElementById('modalAccountName').textContent = result.data.bank.accountName;
    }

    // Open Modal
    document.getElementById('transferModal').classList.add('open');
    submitBtn.disabled = false;
    submitBtn.innerHTML = originalBtnText;

  } catch (err) {
    console.error('Submission error:', err);
    alert('An unexpected error occurred while communicating with the server.');
    submitBtn.disabled = false;
    submitBtn.innerHTML = originalBtnText;
  }
});

// Clipboard Helper
function copyToClipboard(elementId) {
  const el = document.getElementById(elementId);
  if (!el) return;
  const text = el.textContent.trim();
  navigator.clipboard.writeText(text).then(() => {
    const btn = event.target;
    const oldText = btn.textContent;
    btn.textContent = 'Copied!';
    setTimeout(() => {
      btn.textContent = oldText;
    }, 1500);
  });
}

function closeModal() {
  document.getElementById('transferModal').classList.remove('open');
}

function closeModalAndRedirect() {
  closeModal();
  window.location.href = '/dashboard';
}

// Initialize on page load
loadConfig();

