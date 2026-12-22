'use strict';
// Shared test harness. Each test file starts its own HTTP server on a temporary database.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { before, after } = require('node:test');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-test-'));
process.env.DATA_DIR = tmp;

const { createServer } = require('../../server');
const { seedDemo, DEMO_PASSWORD } = require('../../server/seed');

const ctx = { base: '', db: null, srv: null };
const baseUrl = () => ctx.base;
const dbHandle = () => ctx.db;

function useServer() {
  before(async () => {
    ({ server: ctx.srv, db: ctx.db } = createServer());
    seedDemo(ctx.db);
    await new Promise((resolve) => ctx.srv.listen(0, '127.0.0.1', resolve));
    ctx.base = `http://127.0.0.1:${ctx.srv.address().port}`;
  });
  after(async () => {
    ctx.srv.closeAllConnections();
    await new Promise((resolve) => ctx.srv.close(resolve));
    fs.rmSync(tmp, { recursive: true, force: true });
  });
}

async function request(method, urlPath, { body, raw, session, headers = {}, csrf = true } = {}) {
  const h = { ...headers };
  if (session) h.cookie = session.cookie;
  if (session && method !== 'GET' && csrf) h['x-csrf-token'] = session.csrf;
  let payload;
  if (raw !== undefined) {
    payload = raw;
  } else if (body !== undefined) {
    h['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(ctx.base + urlPath, { method, headers: h, body: payload });
  const type = res.headers.get('content-type') || '';
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, body: type.includes('json') && text ? JSON.parse(text) : null };
}

async function login(username, password = DEMO_PASSWORD) {
  const res = await request('POST', '/api/auth/login', { body: { username, password } });
  if (res.status !== 200) return { status: res.status, body: res.body };
  const cookie = res.headers.get('set-cookie').split(';')[0];
  return { cookie, csrf: res.body.csrfToken, user: res.body.user, mustChangePassword: res.body.mustChangePassword };
}

async function as(username) {
  const s = await login(username);
  assert.equal(s.cookie ? 200 : 0, 200, `login failed for ${username}`);
  return s;
}

async function findIssue(session, titleFragment) {
  const res = await request('GET', `/api/issues?q=${encodeURIComponent(titleFragment)}&pageSize=100`, { session });
  const hit = res.body.items.find((i) => i.title.includes(titleFragment));
  assert.ok(hit, `issue containing "${titleFragment}" not found`);
  return hit;
}

// ---- authentication -----------------------------------------------------------

async function solvedTicket(admin, nb) {
  const { body } = await request('GET', `/api/issues?client=${nb}&pageSize=100`, { session: admin });
  return body.items.find((i) => ['Solution Provided', 'Resolved', 'Closed'].includes(i.status));
}

async function orgIdByName(admin, prefix) {
  const { body } = await request('GET', '/api/orgs', { session: admin });
  return body.items.find((o) => o.name.startsWith(prefix)).id;
}

async function userId(admin, username) {
  const { body } = await request('GET', '/api/users?all=1', { session: admin });
  return body.items.find((u) => u.username === username).id;
}

async function sessionFor(admin, id) {
  const { body } = await request('GET', '/api/users?all=1', { session: admin });
  return as(body.items.find((x) => x.id === id).username);
}

module.exports = { useServer, baseUrl, dbHandle, request, login, as, findIssue, solvedTicket, orgIdByName, userId, sessionFor, DEMO_PASSWORD };
