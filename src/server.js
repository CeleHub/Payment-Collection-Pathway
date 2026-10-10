const express = require('express');
const cors = require('cors');
const path = require('path');
const config = require('./config');
const donationRoutes = require('./routes/donationRoutes');
const { initTelegramBot } = require('./services/telegramBot');

const app = express();

// Security Hardening
app.disable('x-powered-by');

// Security Headers & Path Sanitization
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self'; frame-ancestors 'none';"
  );

  // Defense-in-depth: Block any direct probe for hidden or dot files (.env, .git, etc.)
  if (req.path.includes('/.') || req.path.includes('..')) {
    return res.status(404).send('Not Found');
  }
  next();
});

// Middlewares
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve static assets from public directory
app.use(express.static(path.join(__dirname, '../public')));

// Mount API routes
app.use('/api', donationRoutes);

// Friendly URL aliases & Favicon
app.get('/favicon.ico', (req, res) => {
  res.type('image/svg+xml');
  res.sendFile(path.join(__dirname, '../public/favicon.svg'));
});

app.get('/dashboard', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/dashboard.html'));
});

app.get('/donate', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/index.html'));
});

app.get('/how-it-works', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/how-it-works.html'));
});

app.get('/tribute/:ref', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/tribute.html'));
});

app.get('/whatsapp', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/whatsapp.html'));
});

app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/admin.html'));
});

// Health check endpoint for UptimeRobot (prevents Render container sleep)
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    uptime: Math.floor(process.uptime()),
    timestamp: new Date().toISOString()
  });
});

// Start Telegram Bot
initTelegramBot();

// Start Automated PalmPay Email Listener (if IMAP_ENABLED=true)
const { startEmailListener } = require('./services/emailListener');
startEmailListener();

// Start WhatsApp QR Bridge (if WHATSAPP_PROVIDER=baileys)
const { initWhatsAppBridge } = require('./services/whatsappService');
initWhatsAppBridge();

// Start HTTP Server
const server = app.listen(config.port, () => {
  console.log(`\n======================================================`);
  console.log(`🚀 Payment Collection & Tribute Pathway is LIVE!`);
  console.log(`📡 URL: http://localhost:${config.port}`);
  console.log(`📝 Donor Form: http://localhost:${config.port}/donate`);
  console.log(`📊 Public Dashboard: http://localhost:${config.port}/dashboard`);
  console.log(`💙 Honoree: "${config.honoreeName}"`);
  console.log(`🏦 Receiving Bank: ${config.bank.name} (${config.bank.accountNumber})`);
  console.log(`======================================================\n`);
});

module.exports = { app, server };

