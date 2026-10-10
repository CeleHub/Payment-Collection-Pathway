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

## ☁️ 100% Free Production Deployment (Render + Neon DB + UptimeRobot)

This architecture runs completely **$0/month free** with zero data loss and persistent WhatsApp credentials:

```
┌────────────────────────────────┐       ┌────────────────────────────────┐
│   Render Free Web Service      │ ───▶  │      Neon PostgreSQL (Free)     │
│  • Express API & Public Portal │       │  • Donations & Verified Data   │
│  • IMAP PalmPay Email Listener │       │  • Baileys WhatsApp Session    │
│  • Baileys WhatsApp QR Bridge  │       └────────────────────────────────┘
└────────────────────────────────┘
                 ▲
                 │ (pings /health every 5 mins)
┌────────────────────────────────┐
│     UptimeRobot (Free)         │
│  • Prevents container sleep    │
└────────────────────────────────┘
```

### Step 1: Create a Free Neon PostgreSQL Database (60 Seconds)
1. Go to **[neon.tech](https://neon.tech)** and sign up for free (no credit card required).
2. Click **Create Project** (Name: `payment-pathway`).
3. Under **Connection Details**, copy your connection string:
   ```
   postgresql://[user]:[password]@[endpoint].neon.tech/neondb?sslmode=require
   ```

### Step 2: Deploy Web Service on Render
1. Push this repository to your GitHub account.
2. Go to **[dashboard.render.com](https://dashboard.render.com)** and click **New + ➔ Web Service**.
3. Connect your GitHub repository.
4. Settings:
   - **Name:** `payment-pathway`
   - **Environment:** `Node`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** `Free`
5. In **Environment Variables**, add:
   - `DATABASE_URL`: *(Your Neon PostgreSQL connection string from Step 1)*
   - `HONOREE_NAME`: `Our Dear Friend`
   - `BANK_NAME`: `PalmPay`
   - `ACCOUNT_NUMBER`: `9122651327`
   - `ACCOUNT_NAME`: `Celestine Tribute Fund`
   - `TELEGRAM_BOT_TOKEN`: `your_bot_token`
   - `TELEGRAM_ADMIN_CHAT_ID`: `your_telegram_id`
   - `IMAP_ENABLED`: `true`
   - `IMAP_USER`: `your_email@gmail.com`
   - `IMAP_PASS`: `your_16_character_app_password`
   *(Note: `BASE_URL` is detected automatically by Render, so you don't need to add it!)*
6. Click **Deploy Web Service**!

### Step 3: Connect WhatsApp (Scan Once)
1. In Render, open the **Logs** tab.
2. When the QR code renders, scan it using WhatsApp on your phone (**Linked Devices ➔ Link a Device**).
3. **Session is now saved in Neon DB!** Even when you push new code to GitHub or Render restarts, WhatsApp will reconnect automatically without requiring a re-scan.

### Step 4: Prevent Render Sleep with UptimeRobot (100% Free)
1. Go to **[uptimerobot.com](https://uptimerobot.com)** and create a free account.
2. Click **Add New Monitor**:
   - **Monitor Type:** `HTTP(s)`
   - **Friendly Name:** `Payment Portal Ping`
   - **URL:** `https://[your-app-name].onrender.com/health`
   - **Monitoring Interval:** `5 minutes`
3. Click **Create Monitor**. Your Render web service will now stay awake 24/7 listening for PalmPay email alerts and processing transfers without ever going to sleep!

---

## 🌐 Public URLs
- **Donor Form:** `http://localhost:5050/donate`
- **Tribute Magic Link:** `http://localhost:5050/tribute/:ref`
- **Live Public Dashboard:** `http://localhost:5050/dashboard`
