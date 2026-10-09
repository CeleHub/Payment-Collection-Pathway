# 🕊️ Donation & Tribute Payment Collection Pathway

An enterprise-grade, **zero-fee** payment collection, auto-verification, and tribute management pathway built specifically for Nigerian Bank Transfers (PalmPay / NIBSS), automated WhatsApp messaging, and a live public dashboard.

---

## 🌟 The Complete Donor Journey

```
┌───────────────────────────────────────┐
│ 1. Minimal Pre-Transfer Form          │
│    • First Name & Last Name (as bank) │
│    • Functional WhatsApp Number       │
│    ⚠️ Prominent Warning Banner        │
└──────────────────┬────────────────────┘
                   │
                   ▼
┌───────────────────────────────────────┐
│ 2. Bank Transfer                      │
│    • Donor sends funds to PalmPay     │
│    • PalmPay sends Credit Alert Email │
└──────────────────┬────────────────────┘
                   │
                   ▼
┌───────────────────────────────────────┐
│ 3. Automated Alert Ingestion          │
│    • IMAP Listener reads email        │
│    • Extracts Amount & Bank Name      │
│    • Matches & auto-verifies donation │
└──────────────────┬────────────────────┘
                   │
                   ▼
┌───────────────────────────────────────┐
│ 4. WhatsApp Magic Link Delivered      │
│    • System sends WhatsApp receipt    │
│    • Contains link: /tribute/:ref     │
└──────────────────┬────────────────────┘
                   │
                   ▼
┌───────────────────────────────────────┐
│ 5. Personalize Tribute Page           │
│    • 🔒 Bank Name & Amount IMMUTABLE  │
│    • ✍️ Edit Nickname, Remark, Words  │
└──────────────────┬────────────────────┘
                   │
                   ▼
┌───────────────────────────────────────┐
│ 6. Live Public Dashboard (/dashboard) │
│    • Real-time public tribute board   │
│    • Search, Stats & CSV Export       │
└───────────────────────────────────────┘
```

---

## 🔒 Immutability & Data Integrity

To guarantee absolute transparency and prevent tampering:
- **🔒 Strictly Immutable (Extracted directly from PalmPay Credit Alert):**
  - **Legal Sender Name** (from bank alert)
  - **Amount** (verified amount in ₦)
  - **Verification Date & Time**
- **✍️ Editable by Donor via Magic Link (`/tribute/:ref`):**
  - **Common Name / Nickname** (how they wish to appear on the board)
  - **Transfer Remark / Note** (e.g., class set, family group)
  - **Final Words to [HONOREE_NAME]** (personal condolence message)

---

## 📂 Project Architecture

```
Payment-Collection-Pathway/
├── .env                  # Configuration (Bank details, Honoree, IMAP, Tokens)
├── .env.example          # Template configuration
├── package.json          # Dependencies & scripts
├── database.sqlite       # Persistent SQLite database (auto-generated)
├── src/
│   ├── config.js         # Centralized configuration loader
│   ├── db.js             # SQLite schema, queries & immutability guards
│   ├── server.js         # Express server & static asset routes
│   ├── routes/
│   │   └── donationRoutes.js # REST endpoints (pledge, tribute, public, webhook)
│   └── services/
│       ├── notifier.js     # Single-channel confirmation dispatcher (WhatsApp)
│       ├── whatsappService.js # Baileys WhatsApp QR bridge (zero fees)
│       ├── emailListener.js# Automated PalmPay credit alert IMAP listener
│       ├── telegramBot.js  # Admin bot listener with 1-click fallback buttons
│       └── alertMatcher.js # Bank credit alert parser & regex matching engine
├── public/
│   ├── index.html        # Minimal 3-field donor form with warning notice
│   ├── tribute.html      # Dedicated tribute page (locked bank data + editable fields)
│   ├── dashboard.html    # Live public dashboard (tribute wall & database table)
│   ├── css/
│   │   └── style.css     # Fluent/modern responsive design system
│   └── js/
│       ├── donate.js     # 3-field form submission & transfer modal
│       ├── tribute.js    # Tribute personalization & immutability handler
│       └── dashboard.js  # Live refresh, search filter & CSV export
└── test/
    └── test-flow.js      # End-to-end integration test suite
```

---

## 🚀 How to Run the System

### 1. Configure `.env`
Edit the `.env` file in the project root:

```env
PORT=5050
NODE_ENV=development
BASE_URL=http://localhost:5050

# 1. Honoree Tribute Name (Change this anytime!)
HONOREE_NAME="Our Dear Friend"

# 2. Receiving PalmPay Account Details
BANK_NAME="PalmPay"
ACCOUNT_NUMBER="9122651327"
ACCOUNT_NAME="Celestine Tribute Fund"
CURRENCY_CODE="NGN"
CURRENCY_SYMBOL="₦"

# 3. WhatsApp Integration (Method 2: Baileys Zero-Fee QR Bridge)
WHATSAPP_PROVIDER="baileys"

# 4. Automated PalmPay Email Listener (Option A)
IMAP_ENABLED="false"     # Set to true to activate live Gmail IMAP listening
IMAP_USER="your_email@gmail.com"
IMAP_PASS="your_16_char_google_app_password"
```

### 2. Start the Server
```bash
npm start
```

### 3. Connect WhatsApp (Method 2: Baileys QR Code)
When you start the server, open WhatsApp on your phone:
1. Tap **Settings** (or the 3 dots) ➔ **Linked Devices** ➔ **Link a Device**.
2. Scan the QR code that appears in your terminal.
3. You are now connected! WhatsApp confirmations will be sent automatically with 0 API costs.

### 4. Run the Integration Test Suite
```bash
npm test
```
The test suite validates:
- The 3-field form submission.
- Automated PalmPay alert ingestion & name-matching.
- Generation of the WhatsApp magic link.
- Strict immutability of Bank Name, Amount, and Date.
- Personalization of Nickname, Remark, and Final Words.
- Immediate publishing on the live public dashboard.
- Automatic capture of direct transfers without forms.
- Automatic merging of repeat/duplicate transfers into a single dashboard row.

---

## ☁️ Deploying to Render.com (Recommended & Free)

Render runs a persistent Node.js web service that keeps your SQLite database, WhatsApp QR bridge, and PalmPay email listener running 24/7.

1. **Push your code to GitHub** (private or public repository).
2. Go to **[dashboard.render.com](https://dashboard.render.com)** and click **New + ➔ Web Service**.
3. Select your repository.
4. Configure settings:
   - **Name:** `tribute-collection` (or your preferred name)
   - **Environment:** `Node`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Plan:** Free
5. In **Environment Variables**, add the keys from your `.env`:
   - `HONOREE_NAME`
   - `BANK_NAME`, `ACCOUNT_NUMBER`, `ACCOUNT_NAME`
   - `WHATSAPP_PROVIDER=baileys`
   - `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ADMIN_CHAT_ID`
   - `IMAP_ENABLED`, `IMAP_USER`, `IMAP_PASS`
   - `BASE_URL`: Set to your live Render URL (e.g. `https://tribute-collection.onrender.com`)
6. Click **Deploy Web Service**!
7. When deployed, view your **Render Logs** to scan your WhatsApp QR code once, and your automated system is live worldwide.

---

## 🌐 Public URLs
- **Donor Form:** `http://localhost:5050/donate`
- **Tribute Magic Link:** `http://localhost:5050/tribute/:ref`
- **Live Public Dashboard:** `http://localhost:5050/dashboard`
