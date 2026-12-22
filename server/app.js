'use strict';
// Request pipeline: session authentication, CSRF check, role checks, body parsing,
// API dispatch, file responses and static assets.
const fs = require('node:fs');
const path = require('node:path');
const { Router, HttpError, readBody, readJson, sendJson } = require('./lib/http');
const { parseCookies, FailureLimiter, SECURITY_HEADERS, sha256 } = require('./auth/security');
const D = require('./lib/domain');
const registerRoutes = require('./api');
const { tenantOf } = require('./auth/tenant');
const { featureOn } = require('./services/entitlements');
const { authenticatePlatform } = require('./auth/platform-session');
const { platformCan } = require('./auth/platform-permissions');

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const ACCESS = { staff: D.isStaff, admin: D.isAdmin, lead: D.canLead, client: (u) => u.role === 'client' };
// Plan features (entitlements, decision D3). A tenant whose subscription does not include a feature gets
// 403 on every route under its prefix. Checked on the server, never only in the interface.
const FEATURE_PREFIXES = [
  ['/api/milestones', 'feature.milestones'],
  ['/api/recognition', 'feature.recognition'],
  ['/api/reports/export', 'feature.reporting_export'],
];
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

// Resolves the signed-in user from the HttpOnly session cookie. Only the server's own
// session table can establish identity; nothing in the request body is trusted for it.
function authenticate(db, config, req) {
  const token = parseCookies(req.headers.cookie).sid;
  if (!token || token.length > 128) return null;
  const hash = sha256(token);
  // The session is valid only while the user is still a member of its tenant and the tenant is active.
  const row = db.prepare(
    `SELECT u.id, u.username, u.full_name, u.email, u.org_id, u.role, u.active, u.notify_prefs,
            u.must_change_password, u.created_at, u.updated_at, u.last_login_at,
            s.csrf_token, s.expires_at, s.tenant_id
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
        AND EXISTS (SELECT 1 FROM tenant_memberships m JOIN tenants t ON t.id = m.tenant_id
                     WHERE m.user_id = s.user_id AND m.tenant_id = s.tenant_id
                       AND m.status = 'active' AND t.status = 'active')`
  ).get(hash);
  if (!row) return null;
  const now = D.nowIso();
  if (row.expires_at < now || !row.active) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash);
    return null;
  }
  const expires = new Date(Date.now() + config.sessionHours * 3600000).toISOString();
  db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?').run(now, expires, hash);
  const { csrf_token, expires_at, tenant_id, ...user } = row;
  user.tenantId = tenant_id;
  return { user, session: { tokenHash: hash, csrfToken: csrf_token, tenantId: tenant_id } };
}

function sendFile(res, file) {
  if (file.pdf !== undefined) {
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Length': file.pdf.length,
      'Content-Disposition': `attachment; filename="${file.name}"`,
      'Cache-Control': 'no-store',
    });
    return res.end(file.pdf);
  }
  if (file.csv !== undefined) {
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${file.name}"`,
      'Cache-Control': 'no-store',
    });
    return res.end(file.csv);
  }
  if (file.bytes !== undefined) {
    res.writeHead(200, {
      'Content-Type': file.contentType,
      'Content-Length': file.bytes.length,
      'Content-Disposition': `attachment; filename="${file.name}"`,
      'Cache-Control': 'no-store',
    });
    return res.end(file.bytes);
  }
  const ascii = file.name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, "'");
  res.writeHead(200, {
    'Content-Type': file.contentType,
    'Content-Length': file.size,
    'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    'Cache-Control': 'private, no-store',
  });
  const stream = fs.createReadStream(file.path);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

function serveStatic(config, req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Method not allowed.' });
  let rel;
  try {
    rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
  } catch {
    return sendJson(res, 400, { error: 'Malformed URL.' });
  }
  const file = path.normalize(path.join(config.publicDir, rel));
  if (!file.startsWith(config.publicDir + path.sep)) return sendJson(res, 404, { error: 'Not found.' });
  let target = file;
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) target = path.join(config.publicDir, 'index.html');
  if (!fs.existsSync(target)) return sendJson(res, 404, { error: 'Not found.' });
  const stream = fs.createReadStream(target);
  stream.once('open', () => {
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(target)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    stream.pipe(res);
  });
  stream.on('error', () => {
    if (!res.headersSent) sendJson(res, 500, { error: 'Could not read the file.' });
    else res.destroy();
  });
}

// Sign-in throttling: 5 failures per username and 50 per IP address in a 15-minute window.
// The per-IP limit is generous so that one wrong password cannot lock out a whole office.
function createApp({
  db, config,
  limiter = new FailureLimiter(5, 15 * 60 * 1000),
  ipLimiter = new FailureLimiter(50, 15 * 60 * 1000),
}) {
  const router = new Router();
  registerRoutes(router, { db, config, limiter, ipLimiter });

  return async function handle(req, res) {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      return sendJson(res, 400, { error: 'Bad request.' });
    }
    if (!url.pathname.startsWith('/api/')) return serveStatic(config, req, res, url.pathname);

    try {
      const { route, params, pathMatched } = router.match(req.method, url.pathname);
      if (!route) throw new HttpError(pathMatched ? 405 : 404, pathMatched ? 'Method not allowed.' : 'Not found.');
      const ctx = {
        db, config, params, query: url.searchParams, headers: req.headers, ip: req.socket.remoteAddress || '',
        user: null, session: null, body: {}, raw: null,
      };
      if (route.options.platform) {
        // Platform routes accept only a platform session (psid cookie). Tenant sessions are never accepted here.
        const auth = authenticatePlatform(db, config, req);
        if (!auth) throw new HttpError(401, 'Please sign in to continue.');
        ctx.platform = auth.account;
        ctx.platformSession = auth.session;
        if (MUTATING.has(req.method) && req.headers['x-csrf-token'] !== auth.session.csrfToken) {
          throw new HttpError(403, 'Your security token is missing or out of date. Refresh the page and try again.');
        }
        if (typeof route.options.platform === 'string' && !platformCan(auth.account, route.options.platform)) {
          throw new HttpError(403, 'You do not have permission to do that.');
        }
      } else if (!route.options.public) {
        const auth = authenticate(db, config, req);
        if (!auth) throw new HttpError(401, 'Please sign in to continue.');
        ctx.user = auth.user;
        ctx.session = auth.session;
        if (MUTATING.has(req.method) && req.headers['x-csrf-token'] !== ctx.session.csrfToken) {
          throw new HttpError(403, 'Your security token is missing or out of date. Refresh the page and try again.');
        }
        if (route.options.access && !ACCESS[route.options.access](ctx.user)) {
          throw new HttpError(403, 'You do not have permission to do that.');
        }
        const feature = FEATURE_PREFIXES.find(([prefix]) => url.pathname.startsWith(prefix));
        if (feature && !featureOn(db, tenantOf(db, ctx.user), feature[1])) {
          throw new HttpError(403, 'Your subscription does not include this feature.');
        }
      }
      if (route.options.raw) {
        ctx.raw = await readBody(req, config.maxUploadBytes);
      } else if (MUTATING.has(req.method) && (Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'])) {
        if (!String(req.headers['content-type'] || '').startsWith('application/json')) {
          throw new HttpError(415, 'Send the request as JSON.');
        }
        ctx.body = await readJson(req, config.maxJsonBytes);
      }

      const result = (await route.handler(ctx)) || {};
      if (result.file) return sendFile(res, result.file);
      if (result.body === undefined && !result.status) {
        res.writeHead(204, result.headers || {});
        return res.end();
      }
      return sendJson(res, result.status || 200, result.body, result.headers || {});
    } catch (err) {
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
      console.error(`[${D.nowIso()}] ${req.method} ${url.pathname}`, err);
      return sendJson(res, 500, { error: 'Something went wrong. The error has been logged.' });
    }
  };
}

module.exports = { createApp };
