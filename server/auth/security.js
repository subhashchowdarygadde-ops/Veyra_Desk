'use strict';
// Password hashing, session tokens, login throttling and HTTP security headers.
// Only Node built-ins are used.
const crypto = require('node:crypto');

const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(String(password), salt, 64, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$');
}

function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, 'base64');
  let actual;
  try {
    actual = crypto.scryptSync(String(password), Buffer.from(saltB64, 'base64'), expected.length, {
      N: Number(N), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem,
    });
  } catch {
    return false;
  }
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

// Used to spend the same CPU time when a username does not exist.
const DUMMY_HASH = hashPassword('timing-equaliser-not-a-real-password');

function passwordPolicyError(password, username = '') {
  if (typeof password !== 'string' || password.length < 12) return 'Password must be at least 12 characters.';
  if (password.length > 200) return 'Password is too long.';
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) return 'Password must contain at least one letter and one number.';
  if (username && password.toLowerCase().includes(String(username).toLowerCase())) return 'Password must not contain your username.';
  return null;
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

// Temporary passwords for admin-created accounts and resets (shown once to the admin).
function randomPassword() {
  const chars = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (;;) {
    let out = '';
    for (let i = 0; i < 16; i++) out += chars[crypto.randomInt(chars.length)];
    if (!passwordPolicyError(out)) return out;
  }
}

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

// Counts failures per key inside a sliding window. Blocks once `max` failures are reached.
class FailureLimiter {
  constructor(max, windowMs) {
    this.max = max;
    this.windowMs = windowMs;
    this.entries = new Map();
  }
  isBlocked(key) {
    const e = this.entries.get(key);
    if (!e) return false;
    if (e.resetAt <= Date.now()) { this.entries.delete(key); return false; }
    return e.count >= this.max;
  }
  fail(key) {
    const now = Date.now();
    let e = this.entries.get(key);
    if (!e || e.resetAt <= now) {
      e = { count: 0, resetAt: now + this.windowMs };
      this.entries.set(key, e);
    }
    e.count += 1;
  }
  reset(key) {
    this.entries.delete(key);
  }
}

function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function sessionCookie(token, { secure, maxAgeSeconds, name = 'sid' }) {
  return [name + '=' + token, 'HttpOnly', 'Path=/', 'SameSite=Strict', 'Max-Age=' + maxAgeSeconds, secure ? 'Secure' : null]
    .filter(Boolean).join('; ');
}

function clearSessionCookie({ secure, name = 'sid' }) {
  return sessionCookie('', { secure, maxAgeSeconds: 0, name });
}

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; " +
    "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

module.exports = {
  hashPassword, verifyPassword, DUMMY_HASH, passwordPolicyError,
  randomToken, randomPassword, sha256, FailureLimiter, parseCookies,
  sessionCookie, clearSessionCookie, SECURITY_HEADERS,
};
