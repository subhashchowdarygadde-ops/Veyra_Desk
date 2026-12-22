// Routes: bulk organisation onboarding. Tenant administrators only. Every call is scoped to the caller's tenant
// through the service, which looks up each import with its tenant id.
const { tenantOf } = require('../auth/tenant');
const OI = require('../services/org-import');
const { str, toInt } = require('../lib/input');
const { HttpError } = require('../lib/http');

module.exports = function register(router, { db }) {
  const writeContext = (ctx) => ({ tenantId: tenantOf(db, ctx.user), actor: ctx.user, ip: ctx.ip, at: new Date().toISOString() });
  const idOf = (ctx) => toInt(ctx.params.id);
  const rowIdOf = (ctx) => toInt(ctx.params.rowId);

  router.get('/api/org-imports', (ctx) => ({ body: { items: OI.listJobs(db, tenantOf(db, ctx.user)) } }), { access: 'admin' });
  router.get('/api/org-imports/template/:kind', (ctx) => ({ file: OI.templateFile(db, tenantOf(db, ctx.user), ctx.params.kind) }), { access: 'admin' });
  // The columns of the import, and the stored details of one organisation under those columns.
  router.get('/api/org-import-columns', (ctx) => ({ body: OI.columnList(db, tenantOf(db, ctx.user)) }), { access: 'admin' });
  router.put('/api/org-import-columns', (ctx) => ({ body: OI.saveColumns(db, writeContext(ctx), (ctx.body || {}).columns) }), { access: 'admin' });
  router.get('/api/organisations/:id/details', (ctx) => {
    const details = OI.organisationDetails(db, tenantOf(db, ctx.user), idOf(ctx));
    if (!details) throw new HttpError(404, 'Organisation not found.');
    return { body: details };
  }, { access: 'admin' });
  router.post('/api/org-imports', (ctx) => {
    const filename = str(ctx.headers && ctx.headers['x-filename'], 'File name', 1, 200);
    const id = OI.createJob(db, writeContext(ctx), { filename, buffer: ctx.raw });
    return { status: 201, body: OI.jobView(db, tenantOf(db, ctx.user), id) };
  }, { access: 'admin', raw: true });
  router.get('/api/org-imports/:id', (ctx) => {
    const tenantId = tenantOf(db, ctx.user);
    const q = ctx.query;
    return { body: { ...OI.jobView(db, tenantId, idOf(ctx)), rows: OI.listRows(db, tenantId, idOf(ctx), {
      page: q.get('page'), pageSize: q.get('pageSize'), classification: q.get('classification') || '', q: q.get('q') || '',
    }) } };
  }, { access: 'admin' });
  router.post('/api/org-imports/:id/mapping', (ctx) => ({ body: OI.setMapping(db, writeContext(ctx), idOf(ctx), (ctx.body || {}).mapping || {}) }), { access: 'admin' });
  router.patch('/api/org-imports/:id/rows/:rowId', (ctx) => ({ body: OI.correctRow(db, writeContext(ctx), idOf(ctx), rowIdOf(ctx), ctx.body || {}) }), { access: 'admin' });
  router.post('/api/org-imports/:id/rows/:rowId/remove', (ctx) => ({ body: OI.setRowExcluded(db, writeContext(ctx), idOf(ctx), rowIdOf(ctx), true) }), { access: 'admin' });
  router.post('/api/org-imports/:id/rows/:rowId/restore', (ctx) => ({ body: OI.setRowExcluded(db, writeContext(ctx), idOf(ctx), rowIdOf(ctx), false) }), { access: 'admin' });
  router.post('/api/org-imports/:id/confirm', (ctx) => ({ body: OI.confirm(db, writeContext(ctx), idOf(ctx), ctx.body || {}) }), { access: 'admin' });
};
