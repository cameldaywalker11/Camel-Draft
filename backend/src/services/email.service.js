/*
 * email.service.js
 * Sends emails. Right now it sends one kind: the 6-digit sign-up code.
 *
 * Two ways to send, the first one found is used:
 *   1. Brevo web service (BREVO_API_KEY + EMAIL_FROM). Works on Render's free plan, which blocks Gmail's mail ports.
 *   2. SMTP (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS + EMAIL_FROM), for example Gmail on your own computer.
 * While you are developing and have not set SMTP up, the email is printed in
 * the terminal instead of being sent (this only works when NODE_ENV is not
 * "production").
 */
const nodemailer = require('nodemailer');
const AppError = require('../utils/appError');

let transporter; // created the first time it is needed
function getTransporter() {
  if (transporter !== undefined) return transporter;
  const port = Number(process.env.SMTP_PORT) || 587;
  transporter = process.env.SMTP_HOST
    ? nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port,
        secure: port === 465,
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
      })
    : null;
  return transporter;
}

/** "Camel Draft <me@gmail.com>" or "me@gmail.com" -> { name, email } */
function parseFrom(from) {
  const m = /^\s*(?:"?([^"<]*?)"?\s*)?<([^>]+)>\s*$/.exec(from || '');
  return m ? { name: (m[1] || 'Camel Draft').trim() || 'Camel Draft', email: m[2].trim() } : { name: 'Camel Draft', email: String(from || '').trim() };
}

async function sendWithBrevo(to, subject, text) {
  const sender = parseFrom(process.env.EMAIL_FROM || process.env.SMTP_USER);
  const res = await fetch(process.env.BREVO_API_URL || 'https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': process.env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender, to: [{ email: to }], subject, textContent: text }),
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) throw new Error(`Brevo answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

async function sendEmail(to, subject, text) {
  if (process.env.BREVO_API_KEY) {
    try { await sendWithBrevo(to, subject, text); return; }
    catch (err) {
      console.error('Email error:', err.message);
      throw new AppError('We could not send the email. Check the address and try again.', 502);
    }
  }
  const t = getTransporter();
  if (!t) {
    if (process.env.NODE_ENV === 'production') throw new AppError('Email is not set up. Please try again later.', 500);
    console.log(`[DEV EMAIL] to ${to}\n${subject}\n${text}\n`);
    return;
  }
  try {
    await t.sendMail({ from: process.env.EMAIL_FROM || process.env.SMTP_USER, to, subject, text });
  } catch (err) {
    console.error('Email error:', err.message);
    throw new AppError('We could not send the email. Check the address and try again.', 502);
  }
}

/** Emails the sign-up verification code. */
async function sendCodeEmail(to, code, minutes) {
  await sendEmail(
    to,
    'Your Camel Draft verification code',
    `Your Camel Draft verification code is ${code}.\nIt expires in ${minutes} minutes.\nIf you did not try to sign up, ignore this email.`
  );
}

module.exports = { sendEmail, sendCodeEmail, parseFrom };
