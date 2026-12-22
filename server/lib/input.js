'use strict';
const path = require('node:path');
const { HttpError } = require('../lib/http');

const bad = (message) => new HttpError(400, message);

function str(value, field, min = 0, max = 1000) {
  if (value == null || value === '') {
    if (min > 0) throw bad(`${field} is required.`);
    return '';
  }
  if (typeof value !== 'string') throw bad(`${field} must be text.`);
  const t = value.trim();
  if (t.length < min) throw bad(t ? `${field} must be at least ${min} characters.` : `${field} is required.`);
  if (t.length > max) throw bad(`${field} must be at most ${max} characters.`);
  return t;
}

function oneOf(value, list, field) {
  if (!list.includes(value)) throw bad(`${field} is not a valid option.`);
  return value;
}

function toInt(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function dateStr(value, field) {
  const s = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s + 'T00:00:00Z')) || new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) !== s) {
    throw bad(`${field} must be a valid date (YYYY-MM-DD).`);
  }
  return s;
}

// Narrative fields: the ticket summary and the resolution record.

function attachmentFileName(raw) {
  const base = path.basename(String(raw || '')).replace(/[\u0000-\u001f\\/:*?"<>|]/g, '').trim();
  return base.slice(0, 200);
}

// ---- routes -------------------------------------------------------------------

const ALLOWED_TYPES = {
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.txt': 'text/plain', '.log': 'text/plain', '.csv': 'text/csv',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.zip': 'application/zip',
};

module.exports = { bad, str, oneOf, toInt, dateStr, attachmentFileName, ALLOWED_TYPES };
