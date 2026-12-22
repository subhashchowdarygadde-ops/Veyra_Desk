// Routes: attachments. Registered in server/api.js.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const D = require('../lib/domain');
const { canSeeOrg } = require('../auth/access');
const S = require('../services/actions');
const SEC = require('../auth/security');
const { HttpError } = require('../lib/http');
const { ALLOWED_TYPES, bad, toInt, attachmentFileName } = require('../lib/input');
const { requireVisibleIssue } = require('../services/issue-queries');

module.exports = function register(router, { db, config, limiter, ipLimiter }) {
  const audit = (ctx, action, entity, entityId, issueId, detail) =>
    S.audit(db, { actor: ctx.user, action, entity, entityId, issueId, detail, ip: ctx.ip });

  // -- attachments --
  router.post('/api/issues/:id/attachments', (ctx) => {
    const u = ctx.user;
    const row = requireVisibleIssue(db, u, toInt(ctx.params.id));
    const name = attachmentFileName(ctx.query.get('name'));
    if (!name) throw bad('A file name is required.');
    const ext = path.extname(name).toLowerCase();
    const mime = ALLOWED_TYPES[ext];
    if (!mime) throw bad(`Files of type "${ext || 'unknown'}" are not allowed.`);
    if (!ctx.raw || !ctx.raw.length) throw bad('The file is empty.');
    const visibility = D.isStaff(u) ? (ctx.query.get('visibility') === 'client' ? 'client' : 'internal') : 'client';
    const stored = SEC.randomToken(24);
    const sha = crypto.createHash('sha256').update(ctx.raw).digest('hex');
    fs.mkdirSync(config.uploadDir, { recursive: true });
    fs.writeFileSync(path.join(config.uploadDir, stored), ctx.raw, { flag: 'wx' });
    const info = db.prepare(
      `INSERT INTO attachments (issue_id, visibility, original_name, stored_name, mime_type, size_bytes, sha256,
         uploaded_by, uploaded_by_name, created_at, tenant_id) VALUES (?,?,?,?,?,?,?,?,?,?,(SELECT tenant_id FROM issues WHERE id = ?))`
    ).run(row.id, visibility, name, stored, mime, ctx.raw.length, sha, u.id, u.full_name, D.nowIso(), row.id);
    audit(ctx, 'attachment.upload', 'attachment', info.lastInsertRowid, row.id, { name, size: ctx.raw.length, visibility });
    const att = db.prepare('SELECT * FROM attachments WHERE id = ?').get(info.lastInsertRowid);
    return { status: 201, body: { attachment: D.attachmentView(att) } };
  }, { raw: true });

  router.get('/api/attachments/:id', (ctx) => {
    const id = toInt(ctx.params.id);
    const a = id && db.prepare(
      'SELECT a.*, i.org_id FROM attachments a JOIN issues i ON i.id = a.issue_id WHERE a.id = ?'
    ).get(id);
    const staff = D.isStaff(ctx.user);
    if (!a || (!canSeeOrg(db, ctx.user, a.org_id) || (!staff && a.visibility !== 'client'))) throw new HttpError(404, 'File not found.');
    const filePath = path.join(config.uploadDir, path.basename(a.stored_name));
    if (!fs.existsSync(filePath)) throw new HttpError(404, 'File not found on the server.');
    audit(ctx, 'attachment.download', 'attachment', id, a.issue_id, { name: a.original_name });
    return {
      file: {
        path: filePath,
        name: a.original_name,
        size: a.size_bytes,
        contentType: 'application/octet-stream',
      },
    };
  });

};
