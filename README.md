# 🕊️ Donation & Tribute Payment Collection Pathway

A full-stack, enterprise-grade, **zero-processing-fee** payment collection and tribute verification system built for Nigerian Bank Transfers (PalmPay / NIBSS) and multi-channel donor confirmations.

---

## 🌟 Key Capabilities

1. **0% Processing Fees (PalmPay Bank Transfer)**:
   - Donors fill out their tribute details before transferring.
   - The system generates a unique Reference Code (e.g., `DON-4921`) and presents PalmPay account transfer instructions.
2. **Anti-Overload Single-Channel Confirmation**:
   - Donors select their **single preferred confirmation method**: **WhatsApp**, **Telegram**, or **Email**.
   - Confirmation is delivered exclusively to their chosen channel, preventing spam, server overload, and excess API usage.
3. **Automated PalmPay Email Ingestion (100% Automated Option A via IMAP)**:
   - Since PalmPay sends credit alert emails upon receiving money, the built-in IMAP listener (`emailListener.js`) connects to your inbox, parses new PalmPay alert emails (handles plain text & HTML), reconciles the reference code, and fires the confirmation pipeline with zero human intervention!
4. **Database & Live Public Dashboard Accessible via Link**:
   - Stores all required columns in an embedded SQLite database (`database.sqlite`):
     - **Name of the sender** (from bank transfer)
     - **Common name / nickname**
     - **Amount** (₦)
     - **Remark** (transfer narration)
     - **Final words to [HONOREE_NAME]** (dynamic column title)
     - **Verification timestamp & Status**
   - Public view (`/dashboard`) accessible to anyone via link with live refresh, search, stats counter, and CSV export.
5. **Dual Verification Support**:
   - **Option A (Automated PalmPay Email Listener)**: Watches your inbox for PalmPay credit alerts and auto-approves.
   - **Option B (1-Click Telegram Admin Bot)**: Admin receives an alert on Telegram with `[✅ Approve & Dispatch All Alerts]` and `[❌ Reject]` buttons as an instant fallback.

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
│   ├── db.js             # SQLite schema, queries & helper services
│   ├── server.js         # Express server & static asset serving
│   ├── routes/
│   │   └── donationRoutes.js # REST endpoints (pledge, public feed, verify, webhook)
│   └── services/
│       ├── notifier.js     # Single-channel confirmation dispatcher (WhatsApp/Telegram/Email)
│       ├── emailListener.js# Automated PalmPay credit alert IMAP email listener
│       ├── telegramBot.js  # Admin bot listener with 1-click inline buttons
│       └── alertMatcher.js # Bank credit alert parser & regex matching engine
├── public/
│   ├── index.html        # Donor pledge & tribute form with single-channel selector
│   ├── dashboard.html    # Live public dashboard (tribute wall & database table)
│   ├── css/
│   │   └── style.css     # Clean Fluent/modern design system
│   └── js/
│       ├── donate.js     # Client form handler & transfer instructions modal
│       └── dashboard.js  # Live refresh, search filter & CSV export
└── test/
    └── test-flow.js      # End-to-end integration test suite
```

---

## 🚀 Quick Start Guide

### 1. Configure `.env`
Edit the `.env` file in the project root:

```env
PORT=5050
NODE_ENV=development
BASE_URL=http://localhost:5050

# 1. Honoree Tribute Name (Change this anytime!)
HONOREE_NAME="Engr. Babatunde Johnson"

# 2. Your Receiving Bank Account (PalmPay)
BANK_NAME="PalmPay"
ACCOUNT_NUMBER="8012345678"
ACCOUNT_NAME="Celestine Tribute Fund"
CURRENCY_CODE="NGN"
CURRENCY_SYMBOL="₦"

# 3. Telegram Admin Bot (1-Click Approvals)
TELEGRAM_BOT_TOKEN="your_telegram_bot_token"      # From @BotFather
TELEGRAM_ADMIN_CHAT_ID="your_telegram_chat_id"    # From @userinfobot

# 4. Email (Gmail App Password / SMTP)
SMTP_HOST="smtp.gmail.com"
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER="your_email@gmail.com"
SMTP_PASS="your_16_char_google_app_password"
EMAIL_FROM="Tribute Committee <your_email@gmail.com>"

# 5. WhatsApp (Meta WhatsApp Cloud API - 1,000 free conversations/month)
WHATSAPP_TOKEN="your_meta_cloud_api_token"
WHATSAPP_PHONE_NUMBER_ID="your_meta_phone_number_id"

# 6. Webhook Secret for automated alerts
WEBHOOK_SECRET="palmpay-webhook-secret-key"
```

> **Note on Initial Setup:** If you don't enter tokens right away, the app runs in **Simulation Mode**, logging the simulated Email, Telegram, and WhatsApp messages to the console with direct clickable links so you can test immediately without credentials.

### 2. Start the Server
```bash
npm start
```
Or for auto-reload during development:
```bash
npm run dev
```

### 3. Open in Browser
* **Donor Form:** [http://localhost:5050/donate](http://localhost:5050/donate) (or `http://localhost:5050/`)
* **Public Live Dashboard:** [http://localhost:5050/dashboard](http://localhost:5050/dashboard)

---

## 📱 How Each Notification Channel Works

### 1. Telegram
* **For Admin:** Whenever a donor submits the form, your Telegram Bot sends you a private card with:
  ```
  🔔 NEW DONATION PLEDGE SUBMITTED
  • Ref Code: DON-A948
  • Bank Sender Name: Tunde Adeleke
  • Nickname: "Tee Boy"
  • Amount: ₦25,000
  • Final words to [Honoree]: "Rest well, boss!"
  [ ✅ Verify & Dispatch All Alerts ]   [ ❌ Reject ]
  ```
  Clicking **Verify** instantly fires the Email, Telegram, and WhatsApp messages and updates the public dashboard.
* **For Donors:** If the donor provides their Telegram Chat ID or starts the bot (`/start ref_DON-A948`), the bot sends their official confirmation receipt directly to their Telegram.

### 2. Email Confirmation
* Formats a clean HTML receipt detailing:
  * Verified Badge
  * Reference Code
  * Bank Sender Name
  * Amount (₦)
  * Their heartfelt tribute quote to the Honoree
  * Direct link to the public dashboard

### 3. WhatsApp Confirmation
* If Meta Cloud API credentials are provided in `.env`, the system posts to Meta's Graph API. Meta gives **1,000 free service conversations every month**.
* If running without Meta API, it generates direct `https://wa.me/<phone>?text=...` links that can be clicked to send with a single tap.

---

## 🤖 Option A: Automated Bank Alert Ingestion

If you want **zero human clicks**, you can forward your PalmPay SMS or push alerts directly to your server:
* **Endpoint:** `POST /api/webhook/bank-alert`
* **Headers:** `x-webhook-secret: palmpay-webhook-secret-key`
* **Body:**
  ```json
  {
    "message": "PalmPay Alert: Credit of NGN 25,000.00 from TUNDE ADELEKE. Narration: DON-A948. 09-Oct-2026."
  }
  ```
* The regex engine automatically extracts `DON-A948`, marks the database record as verified, and immediately fires all 3 confirmation messages!

---

## 🧪 Testing the Integration
Run the automated end-to-end integration test:
```bash
npm test
```
This test automatically:
1. Verifies configuration endpoints.
2. Creates a donor pledge.
3. Tests isolation in the database.
4. Executes admin verification and checks multi-channel dispatch.
5. Verifies that the public dashboard displays the verified donation with all required columns.
6. Tests the automated PalmPay SMS/alert regex parser.

