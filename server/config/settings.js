'use strict';
// Runtime configuration. Everything can be overridden with environment variables,
// so the same code runs on a laptop, an internal Windows server or a Linux VM.
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const dataDir = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));

module.exports = Object.freeze({
  root: ROOT,
  publicDir: path.join(ROOT, 'public'),
  port: Number(process.env.PORT) || 3000,
  host: process.env.HOST || '127.0.0.1',
  dataDir,
  dbFile: path.join(dataDir, 'tracker.db'),
  uploadDir: path.join(dataDir, 'uploads'),
  // Set SECURE_COOKIES=1 when served over HTTPS (recommended for any shared deployment).
  secureCookies: process.env.SECURE_COOKIES === '1',
  sessionHours: Number(process.env.SESSION_HOURS) || 8,
  maxUploadBytes: 10 * 1024 * 1024,
  maxJsonBytes: 1024 * 1024,
  // Invitation email. MAIL_PROVIDER=none (the default) sends nothing and shows links to administrators instead.
  // The secrets below are read from the environment only. They are never logged, stored or sent to a browser.
  mailProvider: process.env.MAIL_PROVIDER || 'none',
  mailFrom: process.env.MAIL_FROM || '',
  publicUrl: process.env.PUBLIC_URL || 'http://127.0.0.1:3000',
  resendApiKey: process.env.RESEND_API_KEY || '',
  resendWebhookSecret: process.env.RESEND_WEBHOOK_SECRET || '',
});
