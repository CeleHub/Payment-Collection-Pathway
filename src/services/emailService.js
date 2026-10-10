const nodemailer = require('nodemailer');
const config = require('../config');

let transporter = null;

/**
 * Returns or initializes the nodemailer transport using configured credentials.
 */
function getTransporter() {
  if (!transporter) {
    const user = config.email?.user;
    const pass = config.email?.pass;

    if (!user || !pass) {
      console.warn('⚠️ [EmailService] SMTP credentials not fully configured (user or pass missing).');
      return null;
    }

    transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user,
        pass
      },
      pool: true,
      maxConnections: 3,
      maxMessages: Infinity
    });
  }
  return transporter;
}

/**
 * Sends a 6-digit Admin Login OTP to the designated admin email.
 *
 * @param {Object} options
 * @param {string} options.toEmail
 * @param {string} options.otpCode
 * @param {string} options.ip
 * @param {string} options.userAgent
 * @returns {Promise<{success: boolean, messageId?: string, error?: string}>}
 */
async function sendAdminLoginOtp({ toEmail, otpCode, ip, userAgent }) {
  const mailer = getTransporter();
  const recipient = toEmail || config.email?.adminEmail || 'okonzcelestine1@gmail.com';
  const sender = config.email?.user || 'celestine4321@gmail.com';

  const timeString = new Date().toLocaleString('en-US', {
    timeZone: 'Africa/Lagos',
    dateStyle: 'medium',
    timeStyle: 'medium'
  });

  const subject = `🔐 [Security Alert] Admin Verification Code: ${otpCode}`;

  const htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Admin Verification Code</title>
</head>
<body style="margin: 0; padding: 0; background-color: #0b1120; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #f8fafc;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #0b1120; padding: 40px 15px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" style="max-width: 520px; background-color: #111c38; border: 1px solid #1e293b; border-radius: 12px; overflow: hidden; box-shadow: 0 20px 40px rgba(0,0,0,0.6);" cellspacing="0" cellpadding="0" border="0">
          <!-- Header -->
          <tr>
            <td style="background: linear-gradient(135deg, #1e3a8a 0%, #2563eb 100%); padding: 26px 32px; text-align: center;">
              <h1 style="margin: 0; font-size: 20px; font-weight: 800; color: #ffffff; letter-spacing: -0.02em;">
                🛡️ Control Center Security
              </h1>
              <p style="margin: 6px 0 0; font-size: 13px; color: #bfdbfe;">
                ${config.honoreeName} Memorial Platform
              </p>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding: 32px 30px;">
              <h2 style="margin: 0 0 12px; font-size: 17px; font-weight: 700; color: #f1f5f9;">
                Two-Factor Admin Authentication
              </h2>
              <p style="margin: 0 0 24px; font-size: 14px; line-height: 1.6; color: #94a3b8;">
                An administrator login was attempted for your control center. Use the one-time verification code below to authorize this session:
              </p>

              <!-- OTP Code Display -->
              <div style="background-color: #070d19; border: 1px solid #2563eb; border-radius: 10px; padding: 20px; text-align: center; margin: 0 0 24px;">
                <span style="font-family: 'SF Mono', Monaco, Consolas, monospace; font-size: 34px; font-weight: 800; letter-spacing: 10px; color: #60a5fa; display: inline-block;">
                  ${otpCode}
                </span>
                <p style="margin: 8px 0 0; font-size: 12px; color: #64748b; font-weight: 500;">
                  ⏱️ Expires in 10 minutes (single-use only)
                </p>
              </div>

              <!-- Login Metadata -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="8" border="0" style="background-color: #0b1329; border-radius: 8px; border: 1px solid #1e293b; margin: 0 0 24px; font-size: 12.5px; color: #94a3b8;">
                <tr>
                  <td width="35%" style="color: #64748b; font-weight: 600;">Request Time:</td>
                  <td style="color: #e2e8f0;">${timeString} WAT</td>
                </tr>
                <tr>
                  <td style="color: #64748b; font-weight: 600;">Requesting IP:</td>
                  <td style="color: #e2e8f0; font-family: monospace;">${ip || 'Unknown'}</td>
                </tr>
                <tr>
                  <td style="color: #64748b; font-weight: 600;">Destination:</td>
                  <td style="color: #e2e8f0;">${recipient}</td>
                </tr>
              </table>

              <!-- Warning Box -->
              <div style="background-color: rgba(239, 68, 68, 0.1); border-left: 4px solid #ef4444; border-radius: 4px; padding: 12px 14px; margin: 0;">
                <p style="margin: 0; font-size: 12px; line-height: 1.5; color: #fca5a5;">
                  <strong>⚠️ Critical Security Notice:</strong> If you did NOT attempt to log in to the admin portal, someone may have compromised your Admin Password. Please change your password immediately.
                </p>
              </div>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #070d19; padding: 18px 30px; text-align: center; border-top: 1px solid #1e293b;">
              <p style="margin: 0; font-size: 11.5px; color: #475569;">
                Automated Security Notification • Payment Collection & Tribute Pathway
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `;

  const textContent = 
`[CONTROL CENTER SECURITY - 2FA VERIFICATION CODE]

Your 6-digit Admin Login OTP is: ${otpCode}

Time: ${timeString} WAT
IP: ${ip}
Recipient: ${recipient}
Expiry: 10 minutes

⚠️ SECURITY WARNING:
If you did not attempt this login, your Admin Password may be compromised.
`;

  if (!mailer) {
    console.warn(`⚠️ [EmailService] Mailer offline. OTP for ${recipient} is: [${otpCode}]`);
    return { success: false, reason: 'SMTP not configured', otpCode };
  }

  try {
    const info = await mailer.sendMail({
      from: `"Control Center Security" <${sender}>`,
      to: recipient,
      subject,
      priority: 'high',
      headers: {
        'X-Priority': '1 (Highest)',
        'X-MSMail-Priority': 'High',
        'Importance': 'High'
      },
      text: textContent,
      html: htmlContent
    });
    console.log(`✉️ [EmailService] 2FA OTP delivered to ${recipient} (Message ID: ${info.messageId})`);
    return { success: true, messageId: info.messageId };
  } catch (err) {
    console.error(`❌ [EmailService] Failed to send OTP email to ${recipient}:`, err.message);
    return { success: false, error: err.message, otpCode };
  }
}

module.exports = {
  sendAdminLoginOtp,
  getTransporter
};

