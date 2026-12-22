// Routes: bulk employee onboarding. Administrators only. The file arrives as the raw request body (never as a
// multipart form) and is parsed on the server; nothing in it is trusted or executed.
const { tenantOf } = require('../auth/tenant');
const B = require('../services/bulk-import');
const { mailerFromConfig } = require('../services/mail');
const RUN = require('../services/bulk-import-run');
const VIEW = require('../services/bulk-import-view');
const FILES = require('../services/bulk-import-files');
const { str, toInt, bad } = require('../lib/input');

module.exports = function register(router, { db, config }) {
  const mailer = mailerFromConfig(config);
  // The import runner sends each new employee's invitation link through the configured mailer.
  const runContext = (ctx) => ({ ...writeContext(ctx), mailer, publicUrl: config.publicUrl });
  const writeContext = (ctx) => ({ tenantId: tenantOf(db, ctx.user), actor: ctx.user, ip: ctx.ip, at: new Date().toISOString() });
  const idOf = (ctx) => toInt(ctx.params.id);
  const body = (ctx) => ctx.body || {};
  // Browsers send header values as ASCII, so the client encodes the file name and it is decoded here.
  const headerText = (value) => { try { return decodeURIComponent(String(value || '')); } catch { return String(value || ''); } };

  router.get('/api/imports', (ctx) => ({ body: { items: VIEW.listJobs(db, tenantOf(db, ctx.user)) } }), { access: 'admin' });
  router.get('/api/imports/template/:kind', (ctx) => ({ file: FILES.templateFile(ctx.params.kind) }), { access: 'admin' });

  router.post('/api/imports', (ctx) => {
    const filename = str(headerText(ctx.headers && ctx.headers['x-filename']), 'File name', 1, 200);
    const orgId = toInt(headerText(ctx.headers && ctx.headers['x-organisation-id']));
    const id = B.createImport(db, writeContext(ctx), { orgId, filename, buffer: ctx.raw });
    return { status: 201, body: VIEW.jobView(db, tenantOf(db, ctx.user), id) };
  }, { access: 'admin', raw: true });

  router.get('/api/imports/:id', (ctx) => ({
    body: VIEW.jobView(db, tenantOf(db, ctx.user), idOf(ctx), { filter: ctx.query.get('filter'), q: ctx.query.get('q'), page: ctx.query.get('page') }),
  }), { access: 'admin' });

  router.get('/api/imports/:id/report', (ctx) => ({ file: FILES.reportFile(db, tenantOf(db, ctx.user), idOf(ctx), ctx.query.get('kind') || 'problems') }), { access: 'admin' });

  router.post('/api/imports/:id/mapping', (ctx) => {
    B.setMapping(db, writeContext(ctx), idOf(ctx), body(ctx).fields);
    return { body: VIEW.jobView(db, tenantOf(db, ctx.user), idOf(ctx)) };
  }, { access: 'admin' });

  router.patch('/api/imports/:id/options', (ctx) => {
    B.setOptions(db, writeContext(ctx), idOf(ctx), body(ctx));
    return { body: VIEW.jobView(db, tenantOf(db, ctx.user), idOf(ctx)) };
  }, { access: 'admin' });

  router.patch('/api/imports/:id/teams/:key', (ctx) => {
    const approved = body(ctx).approved;
    if (typeof approved !== 'boolean') throw bad('Choose approve or decline.');
    B.setTeamApproval(db, writeContext(ctx), idOf(ctx), ctx.params.key, approved);
    return { body: VIEW.jobView(db, tenantOf(db, ctx.user), idOf(ctx)) };
  }, { access: 'admin' });

  router.patch('/api/imports/:id/rows/:rowId', (ctx) => {
    B.editRow(db, writeContext(ctx), idOf(ctx), toInt(ctx.params.rowId), body(ctx));
    return { body: VIEW.jobView(db, tenantOf(db, ctx.user), idOf(ctx)) };
  }, { access: 'admin' });

  router.post('/api/imports/:id/confirm', (ctx) => {
    RUN.confirm(db, runContext(ctx), idOf(ctx), body(ctx).expected);
    return { body: VIEW.jobView(db, tenantOf(db, ctx.user), idOf(ctx)) };
  }, { access: 'admin' });

  router.post('/api/imports/:id/resume', (ctx) => {
    RUN.resume(db, runContext(ctx), idOf(ctx));
    return { body: VIEW.jobView(db, tenantOf(db, ctx.user), idOf(ctx)) };
  }, { access: 'admin' });

  router.post('/api/imports/:id/cancel', (ctx) => {
    RUN.cancel(db, writeContext(ctx), idOf(ctx));
    return { body: VIEW.jobView(db, tenantOf(db, ctx.user), idOf(ctx)) };
  }, { access: 'admin' });
};
