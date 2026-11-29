const { MailerSend, EmailParams, Sender, Recipient, Attachment } = require('mailersend');
const nodemailer = require('nodemailer');
const logger = require('./logger');
const { isPlaceholderEmail } = require('./customerEmail');

const FROM_EMAIL = process.env.EMAIL_FROM_ADDRESS || 'noreply@dandorsolar.site';
const FROM_NAME  = process.env.EMAIL_FROM_NAME    || 'Dan & Dor Solar Company Ltd.';

// Provider: MailerSend if its API key is set, otherwise SMTP (e.g. Gmail with an
// app password) if EMAIL_USER/EMAIL_PASS are set. With neither, emails are
// skipped with one warning instead of failing every send.
let _smtp;
const smtp = () => {
  if (!_smtp) {
    _smtp = nodemailer.createTransport({
      host: process.env.EMAIL_HOST || 'smtp.gmail.com',
      port: Number(process.env.EMAIL_PORT) || 587,
      secure: Number(process.env.EMAIL_PORT) === 465,
      auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
    });
  }
  return _smtp;
};

let _warnedNoProvider = false;

// MailerSend rejects with a plain response object, not an Error — turn it into
// a readable message so logs show the real reason.
const describeError = (err) => {
  if (err instanceof Error) return err;
  const status = err?.statusCode || err?.status;
  const msg = err?.body?.message || err?.message || JSON.stringify(err?.body || err);
  return new Error(`Email provider error${status ? ` ${status}` : ''}: ${msg}`);
};

// attachments: [{ filename, content: Buffer }]
const send = async ({ to, toName, subject, html, text, attachments = [] }) => {
  // Customers registered without an email have a stand-in address — skip.
  if (isPlaceholderEmail(to)) return;
  if (process.env.MAILERSEND_API_KEY) {
    const ms = new MailerSend({ apiKey: process.env.MAILERSEND_API_KEY });
    const params = new EmailParams()
      .setFrom(new Sender(FROM_EMAIL, FROM_NAME))
      .setTo([new Recipient(to, toName || to)])
      .setSubject(subject)
      .setHtml(html)
      .setText(text || '');
    if (attachments.length) {
      params.setAttachments(attachments.map(
        (a) => new Attachment(a.content.toString('base64'), a.filename, 'attachment')
      ));
    }
    try {
      await ms.email.send(params);
    } catch (err) {
      throw describeError(err);
    }
    return;
  }

  if (process.env.EMAIL_USER && process.env.EMAIL_PASS) {
    // Gmail only sends as the signed-in account, so default the From to it.
    const from = process.env.EMAIL_FROM || `"${FROM_NAME}" <${process.env.EMAIL_USER}>`;
    try {
      await smtp().sendMail({
        from, to: toName ? `"${toName}" <${to}>` : to, subject, html, text: text || '',
        attachments: attachments.map((a) => ({ filename: a.filename, content: a.content })),
      });
    } catch (err) {
      throw describeError(err);
    }
    return;
  }

  if (!_warnedNoProvider) {
    _warnedNoProvider = true;
    logger.warn('[email] Not configured (set MAILERSEND_API_KEY, or EMAIL_USER + EMAIL_PASS for Gmail) — emails are skipped.');
  }
};

const sendPasswordResetEmail = async (email, name, resetUrl) => {
  await send({
    to: email,
    toName: name,
    subject: 'Your Dan & Dor Solar Company Ltd. password reset link',
    html: `
      <!DOCTYPE html><html><head>
      <meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">
      <title>Password Reset</title>
      <style>
        body{font-family:Arial,sans-serif;background:#f4f4f4;margin:0;padding:0}
        .container{max-width:600px;margin:40px auto;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 10px rgba(0,0,0,.1)}
        .header{background:#1a73e8;color:#fff;padding:30px;text-align:center}
        .header h1{margin:0;font-size:24px}
        .body{padding:30px;color:#333}
        .body p{line-height:1.6;margin-bottom:16px}
        .button{display:inline-block;background:#1a73e8;color:#fff;text-decoration:none;padding:14px 28px;border-radius:5px;font-weight:bold;font-size:16px;margin:20px 0}
        .footer{background:#f8f8f8;padding:20px 30px;text-align:center;font-size:12px;color:#888;border-top:1px solid #eee}
        .warning{background:#fff3cd;border:1px solid #ffc107;border-radius:4px;padding:12px;margin-top:20px;font-size:14px;color:#856404}
      </style>
      </head><body>
      <div class="container">
        <div class="header"><h1>Dan & Dor Solar Company Ltd.</h1></div>
        <div class="body">
          <h2>Hello, ${name}!</h2>
          <p>We received a request to reset the password for your account.</p>
          <p>Click the button below to reset your password. This link is valid for <strong>30 minutes</strong>.</p>
          <div style="text-align:center"><a href="${resetUrl}" class="button">Reset My Password</a></div>
          <p>If the button doesn't work, copy and paste this URL into your browser:</p>
          <p style="word-break:break-all;background:#f4f4f4;padding:10px;border-radius:4px;font-size:13px">${resetUrl}</p>
          <div class="warning"><strong>Security Notice:</strong> If you did not request a password reset, please ignore this email.</div>
        </div>
        <div class="footer"><p>&copy; ${new Date().getFullYear()} Dan & Dor Solar Company Ltd. All rights reserved.</p><p>Contact support if you need help.</p></div>
      </div>
      </body></html>`,
    text: `Hello, ${name}!\n\nReset your password (valid 30 minutes):\n${resetUrl}\n\nIf you did not request this, ignore this email.\n\n© ${new Date().getFullYear()} Dan & Dor Solar Company Ltd.`,
  });
};

const sendPaymentConfirmationEmail = async (email, name, amount, planDetails) => {
  const {
    deviceModel = 'iPhone',
    remainingBalance = 0,
    paymentsLeft = 0,
    nextDueDate = null,
    reference = 'N/A',
  } = planDetails || {};

  const fmt     = (n) => new Intl.NumberFormat('en-GH', { style: 'currency', currency: 'GHS' }).format(n);
  const fmtDate = (d) => d ? new Date(d).toLocaleDateString('en-GH', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }) : 'N/A';

  const fmtAmount   = fmt(amount);
  const fmtBalance  = fmt(remainingBalance);
  const fmtNextDue  = fmtDate(nextDueDate);
  const isPaidOff   = remainingBalance <= 0;

  await send({
    to: email,
    toName: name,
    subject: `Receipt: ${fmtAmount} received for your ${deviceModel}`,
    html: `
      <!DOCTYPE html><html><head>
      <meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">
      <style>
        body{font-family:Arial,sans-serif;background:#f4f4f4;margin:0;padding:0}
        .container{max-width:600px;margin:40px auto;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 10px rgba(0,0,0,.1)}
        .header{background:#28a745;color:#fff;padding:30px;text-align:center}
        .header h1{margin:0;font-size:24px}
        .header .amount{font-size:36px;font-weight:bold;margin:10px 0 0}
        .body{padding:30px;color:#333}
        .body p{line-height:1.6;margin-bottom:16px}
        .dt{width:100%;border-collapse:collapse;margin:20px 0}
        .dt td{padding:12px;border-bottom:1px solid #eee}
        .dt td:first-child{font-weight:bold;color:#555;width:40%}
        .badge{display:inline-block;background:#28a745;color:#fff;padding:4px 12px;border-radius:20px;font-size:13px;font-weight:bold}
        .footer{background:#f8f8f8;padding:20px 30px;text-align:center;font-size:12px;color:#888;border-top:1px solid #eee}
        .done{background:#d4edda;border:1px solid #c3e6cb;border-radius:4px;padding:16px;margin-top:20px;text-align:center;color:#155724;font-size:16px;font-weight:bold}
      </style>
      </head><body>
      <div class="container">
        <div class="header"><h1>Payment Confirmed</h1><div class="amount">${fmtAmount}</div></div>
        <div class="body">
          <h2>Hello, ${name}!</h2>
          <p>Your payment has been successfully received.</p>
          <table class="dt">
            <tr><td>Reference</td><td>${reference}</td></tr>
            <tr><td>Device</td><td>${deviceModel}</td></tr>
            <tr><td>Amount Paid</td><td>${fmtAmount}</td></tr>
            <tr><td>Remaining Balance</td><td>${fmtBalance}</td></tr>
            ${!isPaidOff ? `<tr><td>Payments Left</td><td>${paymentsLeft}</td></tr><tr><td>Next Due Date</td><td>${fmtNextDue}</td></tr>` : ''}
            <tr><td>Status</td><td><span class="badge">PAID</span></td></tr>
          </table>
          ${isPaidOff
            ? `<div class="done">Congratulations! You have fully paid for your ${deviceModel}. Your device is now fully unlocked!</div>`
            : `<p>Your next payment of <strong>${fmtAmount}</strong> is due on <strong>${fmtNextDue}</strong>.</p>`
          }
        </div>
        <div class="footer"><p>&copy; ${new Date().getFullYear()} Dan & Dor Solar Company Ltd. All rights reserved.</p><p>Keep this email as your payment receipt.</p></div>
      </div>
      </body></html>`,
    text: `Hello, ${name}!\n\nPayment of ${fmtAmount} received.\n\nReference: ${reference}\nDevice: ${deviceModel}\nAmount Paid: ${fmtAmount}\nRemaining Balance: ${fmtBalance}\n${!isPaidOff ? `Payments Left: ${paymentsLeft}\nNext Due: ${fmtNextDue}` : 'Your device is fully paid off!'}\n\n© ${new Date().getFullYear()} Dan & Dor Solar Company Ltd.`,
  });
};

const sendLockNotificationEmail = async (email, name, deviceModel) => {
  await send({
    to: email,
    toName: name,
    subject: `Your ${deviceModel} has been locked — Dan & Dor Solar Company Ltd.`,
    html: `
      <!DOCTYPE html><html><head>
      <meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">
      <style>
        body{font-family:Arial,sans-serif;background:#f4f4f4;margin:0;padding:0}
        .container{max-width:600px;margin:40px auto;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 10px rgba(0,0,0,.1)}
        .header{background:#dc3545;color:#fff;padding:30px;text-align:center}
        .header h1{margin:0;font-size:24px}
        .body{padding:30px;color:#333}
        .body p{line-height:1.6;margin-bottom:16px}
        .action{background:#fff3cd;border:1px solid #ffc107;border-radius:4px;padding:16px;margin:20px 0}
        .contact{background:#e8f4f8;border:1px solid #bee5eb;border-radius:4px;padding:16px;margin:20px 0}
        .footer{background:#f8f8f8;padding:20px 30px;text-align:center;font-size:12px;color:#888;border-top:1px solid #eee}
      </style>
      </head><body>
      <div class="container">
        <div class="header"><div style="font-size:48px;margin-bottom:8px">🔒</div><h1>Device Locked</h1></div>
        <div class="body">
          <h2>Hello, ${name}!</h2>
          <p>Your <strong>${deviceModel}</strong> has been locked due to an overdue installment payment.</p>
          <p>Your installment was <strong>not paid by its due date</strong>. As per your installment agreement, we have remotely locked your device.</p>
          <div class="action">
            <strong>How to Unlock:</strong>
            <p style="margin:8px 0 0">Make your overdue installment payment through the Dan & Dor Solar Company Ltd. app. Once confirmed, your device will be unlocked within minutes.</p>
          </div>
          <div class="contact">
            <strong>Need Help?</strong>
            <p style="margin:8px 0 0">Contact our support team if you believe this is an error or need assistance.</p>
          </div>
        </div>
        <div class="footer"><p>&copy; ${new Date().getFullYear()} Dan & Dor Solar Company Ltd. All rights reserved.</p><p>Contact our support team if you need help.</p></div>
      </div>
      </body></html>`,
    text: `Hello, ${name}!\n\nYour ${deviceModel} has been locked due to an overdue installment payment.\n\nTo unlock, make your payment through the Dan & Dor Solar Company Ltd. app. Contact support if you need help.\n\n© ${new Date().getFullYear()} Dan & Dor Solar Company Ltd.`,
  });
};

const sendPaymentReminderEmail = async (email, name, details) => {
  const {
    deviceModel = 'iPhone',
    installmentAmount = 0,
    remainingBalance = 0,
    nextDueDate = null,
    isOverdue = false,
  } = details || {};

  const fmt     = (n) => new Intl.NumberFormat('en-GH', { style: 'currency', currency: 'GHS' }).format(n);
  const fmtDate = (d) => d ? new Date(d).toLocaleDateString('en-GH', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }) : 'N/A';

  const fmtAmount  = fmt(installmentAmount);
  const fmtBalance = fmt(remainingBalance);
  const fmtDue     = fmtDate(nextDueDate);
  const headerColor = isOverdue ? '#dc2626' : '#166534';

  await send({
    to: email,
    toName: name,
    subject: isOverdue
      ? `Action Needed: Your ${deviceModel} installment is past due`
      : `Your ${deviceModel} installment payment is coming up`,
    html: `
      <!DOCTYPE html><html><head>
      <meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">
      </head><body style="font-family:Arial,sans-serif;background:#f4f4f4;margin:0;padding:0">
        <div style="max-width:580px;margin:40px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 2px 10px rgba(0,0,0,.1)">
          <div style="background:${headerColor};padding:28px 30px;text-align:center">
            <h1 style="color:#fff;margin:0;font-size:22px">Dan & Dor Solar Company Ltd.</h1>
            <p style="color:#fff;opacity:.85;margin:6px 0 0;font-size:15px">
              ${isOverdue ? 'Overdue Payment Reminder' : 'Payment Reminder'}
            </p>
          </div>
          <div style="padding:28px 30px">
            <h2 style="margin:0 0 12px;color:#111">Hello, ${name}!</h2>
            <p style="color:#374151;line-height:1.6;margin:0 0 20px">
              ${isOverdue
                ? `Your installment payment for your <strong>${deviceModel}</strong> is <strong>overdue</strong>. Please make your payment as soon as possible to avoid your device being locked.`
                : `This is a friendly reminder that your next installment payment for your <strong>${deviceModel}</strong> is due soon.`
              }
            </p>
            <table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:20px">
              <tr style="background:#fff7ed">
                <td style="padding:10px 14px;color:#166534;font-weight:700;border-bottom:1px solid #ffedd5;width:45%">Device</td>
                <td style="padding:10px 14px;border-bottom:1px solid #ffedd5;font-weight:600">${deviceModel}</td>
              </tr>
              <tr>
                <td style="padding:10px 14px;color:#166534;font-weight:700;border-bottom:1px solid #f3f4f6">Amount Due</td>
                <td style="padding:10px 14px;border-bottom:1px solid #f3f4f6;font-weight:700;color:${headerColor}">${fmtAmount}</td>
              </tr>
              <tr style="background:#f9fafb">
                <td style="padding:10px 14px;color:#166534;font-weight:700;border-bottom:1px solid #f3f4f6">Due Date</td>
                <td style="padding:10px 14px;border-bottom:1px solid #f3f4f6;color:${isOverdue ? '#dc2626' : '#374151'};font-weight:600">${fmtDue}</td>
              </tr>
              <tr>
                <td style="padding:10px 14px;color:#166534;font-weight:700">Remaining Balance</td>
                <td style="padding:10px 14px;font-weight:600">${fmtBalance}</td>
              </tr>
            </table>
            <div style="background:${isOverdue ? '#fef2f2' : '#fff7ed'};border:1px solid ${isOverdue ? '#fecaca' : '#fed7aa'};border-radius:8px;padding:14px;font-size:14px;color:${isOverdue ? '#991b1b' : '#166534'}">
              <strong>${isOverdue ? 'Action Required:' : 'How to Pay:'}</strong>
              ${isOverdue
                ? ' Log in to the Dan & Dor Solar Company Ltd. app and make your payment immediately to prevent your device from being locked.'
                : ' Log in to the Dan & Dor Solar Company Ltd. app and tap "Make Payment" to complete your installment.'
              }
            </div>
          </div>
          <div style="background:#f9fafb;padding:14px 30px;text-align:center;font-size:12px;color:#9ca3af;border-top:1px solid #eee">
            &copy; ${new Date().getFullYear()} Dan & Dor Solar Company Ltd. · Powered by Ittek Solutions
          </div>
        </div>
      </body></html>`,
    text: `Hello, ${name}!\n\nPayment reminder for your ${deviceModel}.\n\nAmount Due: ${fmtAmount}\nDue Date: ${fmtDue}\nRemaining Balance: ${fmtBalance}\n\nLog in to the app to make your payment.\n\n© ${new Date().getFullYear()} Dan & Dor Solar Company Ltd.`,
  });
};

async function sendAdminSaleNotificationEmail(adminEmail, sale) {
  const businessName = process.env.BUSINESS_NAME || 'Dan & Dor Solar Company Ltd.';
  const freqLabel    = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' }[sale.frequency] || sale.frequency;
  const now = new Date().toLocaleString('en-GH', {
    weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });

  await send({
    to: adminEmail,
    toName: businessName,
    subject: `New sale — ${sale.deviceModel} sold by ${sale.staffName}${sale.branch ? ' @ ' + sale.branch : ''}`,
    html: `
      <!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
      <body style="font-family:Arial,sans-serif;background:#f4f4f4;margin:0;padding:0">
        <div style="max-width:580px;margin:40px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 2px 10px rgba(0,0,0,.1)">
          <div style="background:linear-gradient(135deg,#166534,#C2410C);padding:28px 30px">
            <h1 style="color:#fff;margin:0;font-size:20px">${businessName}</h1>
            <p style="color:#fed7aa;margin:6px 0 0;font-size:15px">New iPhone Sale Recorded</p>
          </div>
          <div style="padding:28px 30px">
            <p style="color:#374151;font-size:15px;margin:0 0 20px">A new sale was registered on <strong>${now}</strong>.</p>
            <table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:20px">
              <tr style="background:#fff7ed"><td style="padding:10px 14px;color:#166534;font-weight:700;border-bottom:1px solid #ffedd5;width:40%">Staff</td><td style="padding:10px 14px;border-bottom:1px solid #ffedd5;font-weight:600">${sale.staffName}</td></tr>
              ${sale.branch ? `<tr><td style="padding:10px 14px;color:#166534;font-weight:700;border-bottom:1px solid #ffedd5">Branch</td><td style="padding:10px 14px;border-bottom:1px solid #ffedd5">${sale.branch}</td></tr>` : ''}
              <tr><td style="padding:10px 14px;color:#166534;font-weight:700;border-bottom:1px solid #ffedd5">Customer</td><td style="padding:10px 14px;border-bottom:1px solid #ffedd5">${sale.customerName}</td></tr>
              <tr style="background:#fff7ed"><td style="padding:10px 14px;color:#166534;font-weight:700;border-bottom:1px solid #ffedd5">Phone</td><td style="padding:10px 14px;border-bottom:1px solid #ffedd5">${sale.customerPhone || '—'}</td></tr>
              <tr><td style="padding:10px 14px;color:#166534;font-weight:700;border-bottom:1px solid #ffedd5">Device</td><td style="padding:10px 14px;border-bottom:1px solid #ffedd5;font-weight:700">${sale.deviceModel}</td></tr>
              <tr style="background:#fff7ed"><td style="padding:10px 14px;color:#166534;font-weight:700;border-bottom:1px solid #ffedd5">Device Price</td><td style="padding:10px 14px;border-bottom:1px solid #ffedd5">GHS ${Number(sale.totalPrice).toLocaleString()}</td></tr>
              <tr><td style="padding:10px 14px;color:#166534;font-weight:700;border-bottom:1px solid #ffedd5">Down Payment</td><td style="padding:10px 14px;border-bottom:1px solid #ffedd5;font-weight:700;color:#166534">GHS ${Number(sale.downPayment).toLocaleString()}</td></tr>
              <tr style="background:#fff7ed"><td style="padding:10px 14px;color:#166534;font-weight:700">Installment Plan</td><td style="padding:10px 14px">GHS ${Number(sale.installmentAmount).toLocaleString()} × ${sale.totalPayments} payments (${freqLabel})</td></tr>
            </table>
            <div style="background:#fff7ed;border:1px solid #fed7aa;border-radius:8px;padding:14px 16px;font-size:13px;color:#166534">
              Log in to <strong>${businessName}</strong> to view the full customer record.
            </div>
          </div>
          <div style="background:#f9fafb;padding:14px 30px;text-align:center;font-size:12px;color:#9ca3af;border-top:1px solid #eee">
            &copy; ${new Date().getFullYear()} ${businessName} · Sale alert
          </div>
        </div>
      </body></html>`,
  });
}

async function sendAdminPaymentReminderEmail(adminEmail, customers) {
  const businessName = process.env.BUSINESS_NAME || 'Dan & Dor Solar Company Ltd.';

  const rows = customers.map(c => `
    <tr>
      <td style="padding:10px 12px;border-bottom:1px solid #eee;font-weight:600">${c.customerName}</td>
      <td style="padding:10px 12px;border-bottom:1px solid #eee">${c.phone || '—'}</td>
      <td style="padding:10px 12px;border-bottom:1px solid #eee">${c.deviceModel}</td>
      <td style="padding:10px 12px;border-bottom:1px solid #eee;font-weight:700;color:#166534">GHS ${Number(c.amount).toLocaleString()}</td>
      <td style="padding:10px 12px;border-bottom:1px solid #eee;color:#d97706;font-weight:600">${c.dueDate}</td>
    </tr>
  `).join('');

  await send({
    to: adminEmail,
    toName: businessName,
    subject: `${customers.length} customer payment(s) due in 2 days — ${businessName}`,
    html: `
      <!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
      <body style="font-family:Arial,sans-serif;background:#f4f4f4;margin:0;padding:0">
        <div style="max-width:620px;margin:40px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 2px 10px rgba(0,0,0,.1)">
          <div style="background:#166534;padding:28px 30px;text-align:center">
            <h1 style="color:#fff;margin:0;font-size:22px">${businessName}</h1>
            <p style="color:#fed7aa;margin:6px 0 0;font-size:15px">Payment Due Reminder</p>
          </div>
          <div style="padding:28px 30px">
            <p style="color:#374151;font-size:15px;margin:0 0 16px">The following customer(s) have a payment due in <strong>2 days</strong>.</p>
            <table style="width:100%;border-collapse:collapse;font-size:14px">
              <thead>
                <tr style="background:#fff7ed">
                  <th style="padding:10px 12px;text-align:left;color:#166534;border-bottom:2px solid #ffedd5">Customer</th>
                  <th style="padding:10px 12px;text-align:left;color:#166534;border-bottom:2px solid #ffedd5">Phone</th>
                  <th style="padding:10px 12px;text-align:left;color:#166534;border-bottom:2px solid #ffedd5">Device</th>
                  <th style="padding:10px 12px;text-align:left;color:#166534;border-bottom:2px solid #ffedd5">Amount</th>
                  <th style="padding:10px 12px;text-align:left;color:#166534;border-bottom:2px solid #ffedd5">Due Date</th>
                </tr>
              </thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
          <div style="background:#f9fafb;padding:16px 30px;text-align:center;font-size:12px;color:#9ca3af;border-top:1px solid #eee">
            &copy; ${new Date().getFullYear()} ${businessName}
          </div>
        </div>
      </body></html>`,
  });
}

async function sendAdminOverdueAlertEmail(adminEmail, customers) {
  const businessName = process.env.BUSINESS_NAME || 'Dan & Dor Solar Company Ltd.';

  const rows = customers.map(c => `
    <tr>
      <td style="padding:10px 12px;border-bottom:1px solid #eee;font-weight:600">${c.customerName}</td>
      <td style="padding:10px 12px;border-bottom:1px solid #eee">${c.phone || '—'}</td>
      <td style="padding:10px 12px;border-bottom:1px solid #eee">${c.deviceModel}</td>
      <td style="padding:10px 12px;border-bottom:1px solid #eee;font-weight:700;color:#991b1b">GHS ${Number(c.amount).toLocaleString()}</td>
      <td style="padding:10px 12px;border-bottom:1px solid #eee;color:#dc2626;font-weight:600">${c.hoursOverdue}h overdue</td>
    </tr>
  `).join('');

  await send({
    to: adminEmail,
    toName: businessName,
    subject: `${customers.length} overdue payment(s) need attention — ${businessName}`,
    html: `
      <!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
      <body style="font-family:Arial,sans-serif;background:#f4f4f4;margin:0;padding:0">
        <div style="max-width:620px;margin:40px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 2px 10px rgba(0,0,0,.1)">
          <div style="background:#dc2626;padding:28px 30px;text-align:center">
            <h1 style="color:#fff;margin:0;font-size:22px">${businessName}</h1>
            <p style="color:#fecaca;margin:6px 0 0;font-size:15px">Overdue Payment Alert</p>
          </div>
          <div style="padding:28px 30px">
            <p style="color:#374151;font-size:15px;margin:0 0 8px">The following customer(s) have <strong>not paid</strong> by their due date and have been locked.</p>
            <p style="color:#374151;font-size:15px;margin:0 0 20px">Please lock their iPhone on iCloud now — go to <a href="https://icloud.com/find" style="color:#dc2626">icloud.com/find</a>, find the device and enable Lost Mode.</p>
            <table style="width:100%;border-collapse:collapse;font-size:14px">
              <thead>
                <tr style="background:#fef2f2">
                  <th style="padding:10px 12px;text-align:left;color:#991b1b;border-bottom:2px solid #fecaca">Customer</th>
                  <th style="padding:10px 12px;text-align:left;color:#991b1b;border-bottom:2px solid #fecaca">Phone</th>
                  <th style="padding:10px 12px;text-align:left;color:#991b1b;border-bottom:2px solid #fecaca">Device</th>
                  <th style="padding:10px 12px;text-align:left;color:#991b1b;border-bottom:2px solid #fecaca">Amount</th>
                  <th style="padding:10px 12px;text-align:left;color:#991b1b;border-bottom:2px solid #fecaca">Status</th>
                </tr>
              </thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
          <div style="background:#f9fafb;padding:16px 30px;text-align:center;font-size:12px;color:#9ca3af;border-top:1px solid #eee">
            &copy; ${new Date().getFullYear()} ${businessName}
          </div>
        </div>
      </body></html>`,
  });
}

const sendCustomerWelcomeEmail = async (email, name, accountNumber) => {
  await send({
    to: email,
    toName: name,
    subject: `Welcome to Dan & Dor Solar Company Ltd. — Your account is ready`,
    html: `
      <!DOCTYPE html><html><head>
      <meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">
      <style>
        body{font-family:Arial,sans-serif;background:#f4f4f4;margin:0;padding:0}
        .container{max-width:600px;margin:40px auto;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 10px rgba(0,0,0,.1)}
        .header{background:#166534;color:#fff;padding:30px;text-align:center}
        .header h1{margin:0;font-size:24px}
        .body{padding:30px;color:#333}
        .body p{line-height:1.6;margin-bottom:16px}
        .info-box{background:#fff7ed;border:1px solid #fed7aa;border-radius:6px;padding:16px;margin:20px 0}
        .footer{background:#f8f8f8;padding:20px 30px;text-align:center;font-size:12px;color:#888;border-top:1px solid #eee}
      </style>
      </head><body>
      <div class="container">
        <div class="header"><h1>Welcome to Dan & Dor Solar Company Ltd.</h1></div>
        <div class="body">
          <h2>Hello, ${name}!</h2>
          <p>Your installment account has been created. Here are your account details:</p>
          <div class="info-box">
            <strong>Account Number:</strong> ${accountNumber}<br/>
            <strong>Portal:</strong> <a href="https://dandorsolar.site">dandorsolar.site</a><br/>
            <strong>Login:</strong> Use your email address and the password provided by our staff.
          </div>
          <p>You can log in to track your installment balance, make payments, and view your payment history.</p>
          <p>If you have any questions, contact our support team.</p>
        </div>
        <div class="footer"><p>&copy; ${new Date().getFullYear()} Dan & Dor Solar Company Ltd. All rights reserved.</p></div>
      </div>
      </body></html>`,
    text: `Welcome to Dan & Dor Solar Company Ltd.!\n\nHello, ${name}!\n\nYour account has been created.\nAccount Number: ${accountNumber}\nLogin at: dandorsolar.site\n\nUse your email and password provided by our staff to log in.\n\n© ${new Date().getFullYear()} Dan & Dor Solar Company Ltd.`,
  });
};

const sendDeviceUnlockedEmail = async (email, name, deviceModel) => {
  await send({
    to: email,
    toName: name,
    subject: `Your ${deviceModel} has been unlocked — Dan & Dor Solar Company Ltd.`,
    html: `
      <!DOCTYPE html><html><head>
      <meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">
      <style>
        body{font-family:Arial,sans-serif;background:#f4f4f4;margin:0;padding:0}
        .container{max-width:600px;margin:40px auto;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 10px rgba(0,0,0,.1)}
        .header{background:#166534;color:#fff;padding:30px;text-align:center}
        .header h1{margin:0;font-size:24px}
        .body{padding:30px;color:#333}
        .body p{line-height:1.6;margin-bottom:16px}
        .footer{background:#f8f8f8;padding:20px 30px;text-align:center;font-size:12px;color:#888;border-top:1px solid #eee}
      </style>
      </head><body>
      <div class="container">
        <div class="header"><h1>Device Unlocked</h1></div>
        <div class="body">
          <h2>Hello, ${name}!</h2>
          <p>Your <strong>${deviceModel}</strong> has been unlocked. Thank you for making your payment!</p>
          <p>Your device is now fully functional. Keep up with your installment schedule to avoid future interruptions.</p>
          <p>Log in at <a href="https://dandorsolar.site">dandorsolar.site</a> to view your remaining balance and payment history.</p>
        </div>
        <div class="footer"><p>&copy; ${new Date().getFullYear()} Dan & Dor Solar Company Ltd. All rights reserved.</p></div>
      </div>
      </body></html>`,
    text: `Hello, ${name}!\n\nYour ${deviceModel} has been unlocked. Thank you for your payment!\n\nLog in at dandorsolar.site to track your remaining balance.\n\n© ${new Date().getFullYear()} Dan & Dor Solar Company Ltd.`,
  });
};

const sendAdminLoginOTPEmail = async (email, name, otp) => {
  return send({
    to: email,
    toName: name || 'Admin',
    subject: 'Your Dan & Dor Solar Login Code',
    html: `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>
      body{margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f9fafb}
      .wrap{max-width:480px;margin:40px auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.08)}
      .header{background:linear-gradient(135deg,#C2410C,#EA580C);padding:32px 24px;text-align:center}
      .header h1{color:#fff;margin:0;font-size:22px;font-weight:900}
      .body{padding:32px 24px}
      .otp-box{background:#fff7ed;border:2px solid #F97316;border-radius:12px;padding:24px;text-align:center;margin:24px 0}
      .otp-code{font-size:40px;font-weight:900;letter-spacing:10px;color:#C2410C;font-family:monospace}
      .footer{background:#f3f4f6;padding:16px 24px;text-align:center;color:#9ca3af;font-size:12px}
    </style></head><body>
    <div class="wrap">
      <div class="header"><h1>Dan & Dor Solar Company Ltd.</h1></div>
      <div class="body">
        <p style="color:#374151">Hello <strong>${name || 'Admin'}</strong>,</p>
        <p style="color:#6b7280">Your login verification code is:</p>
        <div class="otp-box"><div class="otp-code">${otp}</div></div>
        <p style="color:#6b7280;font-size:14px">This code expires in <strong>10 minutes</strong>. Never share it with anyone.</p>
        <p style="color:#6b7280;font-size:14px">If you did not attempt to log in, please change your password immediately.</p>
      </div>
      <div class="footer"><p>&copy; ${new Date().getFullYear()} Dan & Dor Solar Company Ltd. All rights reserved.</p></div>
    </div>
    </body></html>`,
    text: `Hello ${name || 'Admin'},\n\nYour Dan & Dor Solar login code is: ${otp}\n\nThis code expires in 10 minutes. Do not share it.\n\n© ${new Date().getFullYear()} Dan & Dor Solar Company Ltd.`,
  });
};

const sendBackupEmail = async (email, backupJson, filename) => {
  await send({
    to: email,
    toName: 'Admin',
    subject: `Dan & Dor Solar Company Ltd. Daily Backup — ${filename}`,
    attachments: [{ filename, content: Buffer.from(backupJson) }],
    html: `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>
      body{margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f9fafb}
      .wrap{max-width:480px;margin:40px auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.08)}
      .header{background:linear-gradient(135deg,#C2410C,#EA580C);padding:32px 24px;text-align:center}
      .header h1{color:#fff;margin:0;font-size:22px;font-weight:900}
      .body{padding:32px 24px;color:#374151}
      .stat{background:#f3f4f6;border-left:4px solid #F97316;padding:12px 16px;margin:12px 0}
      .footer{background:#f3f4f6;padding:16px 24px;text-align:center;color:#9ca3af;font-size:12px}
    </style></head><body>
    <div class="wrap">
      <div class="header"><h1>Daily Backup</h1></div>
      <div class="body">
        <p>Your daily system backup is attached. This backup was generated at ${new Date().toLocaleString('en-GH')}.</p>
        <p><strong>Backup Contents:</strong></p>
        <div class="stat">Customers, Devices, Installment Plans, Payments, Audit Logs, and Staff Users</div>
        <p style="font-size:12px;color:#6b7280">Store this backup securely. It contains all system data and should be treated as sensitive.</p>
      </div>
      <div class="footer"><p>&copy; ${new Date().getFullYear()} Dan & Dor Solar Company Ltd. All rights reserved.</p></div>
    </div>
    </body></html>`,
  });
};

/** True when an email provider is configured. */
const emailConfigured = () =>
  !!(process.env.MAILERSEND_API_KEY || (process.env.EMAIL_USER && process.env.EMAIL_PASS));

module.exports = {
  send,
  emailConfigured,
  sendPasswordResetEmail,
  sendPaymentConfirmationEmail,
  sendLockNotificationEmail,
  sendPaymentReminderEmail,
  sendAdminPaymentReminderEmail,
  sendAdminOverdueAlertEmail,
  sendAdminSaleNotificationEmail,
  sendCustomerWelcomeEmail,
  sendDeviceUnlockedEmail,
  sendAdminLoginOTPEmail,
  sendBackupEmail,
};
