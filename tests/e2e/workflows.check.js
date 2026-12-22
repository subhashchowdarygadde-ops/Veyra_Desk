'use strict';
// End-to-end check of the main workflows over HTTP, against a running server that uses a COPY of the database.
// It creates, edits and removes records, so never point it at the database you work in. See docs/TESTING_GUIDE.md.
//   E2E_DISPOSABLE=yes BASE_URL=http://127.0.0.1:3511 VEYRA_TEST_PASSWORD=... node tests/e2e/workflows.check.js
const { writeCsv } = require('../../server/services/spreadsheet');

const BASE = process.env.BASE_URL || '';
const PASSWORD = process.env.VEYRA_TEST_PASSWORD || '';
if (process.env.E2E_DISPOSABLE !== 'yes' || !BASE || !PASSWORD) {
  console.error('Set BASE_URL, VEYRA_TEST_PASSWORD and E2E_DISPOSABLE=yes. Use a server running on a copy of the database.');
  process.exit(2);
}
const run = Date.now().toString(36);
const results = [];
const check = (area, name, ok, detail = '', known = '') => results.push({ area, name, ok: !!ok, known: ok ? '' : known, detail: ok ? '' : String(detail).slice(0, 300) });

async function call(method, url, { s, body, raw, headers = {}, csrf = true } = {}) {
  const h = { ...headers };
  if (s) h.cookie = s.cookie;
  if (s && method !== 'GET' && csrf) h['x-csrf-token'] = s.csrf;
  let payload = raw;
  if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(BASE + url, { method, headers: h, body: payload });
  const buf = Buffer.from(await res.arrayBuffer());
  const json = (res.headers.get('content-type') || '').includes('json') && buf.length ? JSON.parse(buf.toString()) : null;
  return { status: res.status, body: json, buf, headers: res.headers };
}
async function login(username, password = PASSWORD) {
  const r = await call('POST', '/api/auth/login', { body: { username, password } });
  return { status: r.status, cookie: (r.headers.get('set-cookie') || '').split(';')[0], csrf: r.body && r.body.csrfToken, user: r.body && r.body.user, mustChange: r.body && r.body.mustChangePassword, setCookie: r.headers.get('set-cookie') || '' };
}
const is = (area, name, r, status) => check(area, name, r.status === status, `expected ${status}, got ${r.status} ${r.body ? JSON.stringify(r.body) : ''}`);

async function main() {
  const names = ['admin', 'lead', 'support1', 'support2', 'product1', 'client.nb1', 'client.mp1'];
  const S = Object.fromEntries(await Promise.all(names.map(async (n) => [n, await login(n)])));
  for (const n of names) check('Sign-in', `${n} signs in`, S[n].status === 200, S[n].status);
  const { admin, lead, support1, support2 } = S;
  const nb = S['client.nb1'];
  const mp = S['client.mp1'];

  // ---- sign-in and session rules ----
  check('Sign-in', 'cookie is HttpOnly and SameSite=Strict', /HttpOnly/i.test(admin.setCookie) && /SameSite=Strict/i.test(admin.setCookie));
  is('Sign-in', 'wrong password refused', await call('POST', '/api/auth/login', { body: { username: 'admin', password: 'wrong-password-1' } }), 401);
  is('Sign-in', 'no session refused', await call('GET', '/api/issues'), 401);
  is('Sign-in', 'missing CSRF token refused', await call('PATCH', '/api/me', { s: support2, body: { fullName: 'X Y' }, csrf: false }), 403);
  const out = await login('support2');
  is('Sign-in', 'sign out works', await call('POST', '/api/auth/logout', { s: out }), 200);
  is('Sign-in', 'session unusable after sign out', await call('GET', '/api/auth/me', { s: out }), 401);

  // ---- organisations and existing data ----
  const orgs = (await call('GET', '/api/orgs', { s: admin })).body.items;
  const nbOrg = orgs.find((o) => o.name.startsWith('Northbridge')).id;
  const mpOrg = orgs.find((o) => o.name.startsWith('Meridian')).id;
  const issuesAll = await call('GET', '/api/issues?pageSize=100', { s: admin });
  check('Restored data', '18 or more restored tickets are listed', issuesAll.body.total >= 18, issuesAll.body.total);
  const orgList = await call('GET', '/api/organisations', { s: admin });
  check('Organisations', 'workspace list shows restored organisations', orgList.body.items.length >= 3);
  is('Organisations', 'workspace summary opens', await call('GET', `/api/organisations/${nbOrg}/summary`, { s: admin }), 200);
  is('Organisations', 'contacts open', await call('GET', `/api/organisations/${nbOrg}/contacts`, { s: admin }), 200);
  check('Organisations', 'picker search finds Meridian only', (await call('GET', '/api/organisations/picker?q=meridian', { s: admin })).body.items.length === 1);
  const newOrg = await call('POST', '/api/orgs', { s: admin, body: { name: `E2E Client ${run}` } });
  is('Organisations', 'create organisation', newOrg, 201);
  is('Organisations', 'duplicate organisation refused', await call('POST', '/api/orgs', { s: admin, body: { name: `E2E Client ${run}` } }), 409);
  is('Organisations', 'staff cannot create an organisation', await call('POST', '/api/orgs', { s: support1, body: { name: `Nope ${run}` } }), 403);
  is('Organisations', 'staff without a grant cannot open the new organisation', await call('GET', `/api/organisations/${newOrg.body.id}/summary`, { s: support1 }), 404);

  // ---- configuration ----
  const cfg = (kind, body) => call('POST', `/api/config/${kind}`, { s: admin, body });
  const team = await cfg('teams', { name: `E2E Team ${run}` }); is('Configuration', 'create team', team, 201);
  const prod = await cfg('products', { name: `E2E Product ${run}` }); is('Configuration', 'create product', prod, 201);
  const cat = await cfg('categories', { name: `E2E Category ${run}` }); is('Configuration', 'create category', cat, 201);
  const cat2 = await cfg('categories', { name: `E2E Category B ${run}` }); is('Configuration', 'create second category', cat2, 201);
  const sub = await cfg('subcategories', { categoryId: cat.body.id, name: `E2E Sub ${run}` }); is('Configuration', 'create subcategory', sub, 201);
  is('Configuration', 'offer category for product', await call('PUT', '/api/config/product-categories', { s: admin, body: { productId: prod.body.id, categoryId: cat.body.id, offered: true } }), 200);
  is('Configuration', 'duplicate product refused', await cfg('products', { name: `E2E Product ${run}` }), 409);
  is('Configuration', 'blank name refused', await cfg('products', { name: '' }), 400);
  is('Configuration', 'staff cannot change configuration', await call('POST', '/api/config/products', { s: support1, body: { name: 'Nope' } }), 403);
  is('Configuration', 'lead cannot change configuration', await call('POST', '/api/config/products', { s: lead, body: { name: 'Nope' } }), 403);
  is('Configuration', 'rename category', await call('PATCH', `/api/config/categories/${cat2.body.id}`, { s: admin, body: { name: `E2E Category C ${run}` } }), 200);
  is('Configuration', 'deactivate category', await call('PATCH', `/api/config/categories/${cat2.body.id}`, { s: admin, body: { active: false } }), 200);
  is('Configuration', 'reactivate category', await call('PATCH', `/api/config/categories/${cat2.body.id}`, { s: admin, body: { active: true } }), 200);
  is('Configuration', 'move subcategory', await call('POST', `/api/config/subcategories/${sub.body.id}/move`, { s: admin, body: { categoryId: cat2.body.id, confirm: true } }), 200);
  is('Configuration', 'move subcategory back', await call('POST', `/api/config/subcategories/${sub.body.id}/move`, { s: admin, body: { categoryId: cat.body.id, confirm: true } }), 200);
  const found = await call('GET', `/api/config/lists/products?q=${encodeURIComponent('E2E Product ' + run)}`, { s: admin });
  check('Configuration', 'search finds the new product', found.body && found.body.items.length === 1, JSON.stringify(found.body).slice(0, 200));
  is('Configuration', 'organisation override of a product name', await call('PUT', `/api/config/organisations/${mpOrg}/overrides/product/${prod.body.id}`, { s: admin, body: { name: `E2E Renamed ${run}` } }), 200);
  const mpMeta = (await call('GET', '/api/meta', { s: mp })).body;
  check('Configuration', 'client sees the override for their organisation', mpMeta.products.includes(`E2E Renamed ${run}`), mpMeta.products.join());
  const adminMpMeta = (await call('GET', `/api/meta?orgId=${mpOrg}`, { s: admin })).body;
  check('Configuration', 'staff reference data honours the chosen organisation', adminMpMeta.products.includes(`E2E Renamed ${run}`), adminMpMeta.products.join(), 'BUG-1');
  is('Configuration', 'restore tenant default', await call('POST', `/api/config/organisations/${mpOrg}/overrides/product/${prod.body.id}/restore`, { s: admin, body: { confirm: true } }), 200);
  is('Configuration', 'create assignment rule', await call('POST', '/api/config/assignment-rules', { s: admin, body: { productId: prod.body.id, categoryId: cat.body.id, teamId: (await call('GET', '/api/config/lists/teams?q=Support', { s: admin })).body.items[0].id } }), 201);
  is('Configuration', 'add team member', await call('POST', `/api/config/teams/${team.body.id}/members`, { s: admin, body: { userId: support2.user.id } }), 201);
  is('Configuration', 'remove team member', await call('DELETE', `/api/config/teams/${team.body.id}/members/${support2.user.id}`, { s: admin }), 200);

  // ---- tickets ----
  const base = { description: 'Created by the end-to-end check to prove the ticket workflow.', product: `E2E Product ${run}`, category: `E2E Category ${run}` };
  const t = await call('POST', '/api/issues', { s: support1, body: { ...base, title: `Zebra ledger mismatch ${run}`, orgId: nbOrg, priority: 'High', subcategory: `E2E Sub ${run}`, assigneeId: support1.user.id } });
  is('Tickets', 'staff create ticket', t, 201);
  const id = t.body.issue.id;
  check('Tickets', 'assignment rule set the team', t.body.issue.responsibleTeam === 'Support', t.body.issue.responsibleTeam);
  is('Tickets', 'missing title refused', await call('POST', '/api/issues', { s: support1, body: { ...base, title: '', orgId: nbOrg } }), 400);
  is('Tickets', 'unknown product refused', await call('POST', '/api/issues', { s: support1, body: { ...base, title: 'Unknown product', product: 'No such', orgId: nbOrg } }), 400);
  const ct = await call('POST', '/api/issues', { s: nb, body: { ...base, title: `Client raised ${run}` } });
  is('Tickets', 'client raises a ticket', ct, 201);
  is('Tickets', 'view ticket', await call('GET', `/api/issues/${id}`, { s: admin }), 200);
  is('Tickets', 'edit priority, target date and reference', await call('PATCH', `/api/issues/${id}`, { s: support1, body: { priority: 'Critical', targetDate: '2027-01-15', clientRef: 'REF-9' } }), 200);
  const again = (await call('GET', `/api/issues/${id}`, { s: admin })).body.issue;
  check('Tickets', 'edits persist', again.priority === 'Critical' && again.targetDate === '2027-01-15' && again.clientRef === 'REF-9', JSON.stringify(again).slice(0, 200));
  check('Tickets', 'search by title', (await call('GET', `/api/issues?q=${encodeURIComponent('Zebra ledger mismatch ' + run)}`, { s: admin })).body.total === 1);
  const crit = (await call('GET', '/api/issues?priority=Critical&pageSize=100', { s: admin })).body.items;
  check('Tickets', 'priority filter returns only Critical', crit.length > 0 && crit.every((i) => i.priority === 'Critical'));
  const byOrg = (await call('GET', `/api/issues?client=${mpOrg}&pageSize=100`, { s: admin })).body.items;
  check('Tickets', 'organisation filter returns only that organisation', byOrg.length > 0 && byOrg.every((i) => i.orgId === mpOrg));
  check('Tickets', 'duplicate suggestions', (await call('GET', `/api/issues/similar?title=${encodeURIComponent('Zebra ledger mismatch')}&orgId=${nbOrg}`, { s: support1 })).body.items.some((i) => i.id === id));
  is('Tickets', 'link related ticket', await call('POST', `/api/issues/${id}/links`, { s: support1, body: { target: ct.body.issue.key, type: 'related' } }), 201);
  check('Tickets', 'linked ticket shown on both sides', (await call('GET', `/api/issues/${ct.body.issue.id}`, { s: support1 })).body.links.some((l) => l.id === id));
  is('Tickets', 'unlink', await call('DELETE', `/api/issues/${id}/links/${ct.body.issue.id}`, { s: support1 }), 200);
  is('Tickets', 'add collaborator', await call('POST', `/api/issues/${id}/collaborators`, { s: support1, body: { userId: support2.user.id } }), 201);
  is('Tickets', 'remove collaborator', await call('DELETE', `/api/issues/${id}/collaborators/${support2.user.id}`, { s: support1 }), 200);
  const bulk = await call('POST', '/api/issues/bulk', { s: admin, body: { ids: [id, ct.body.issue.id], action: 'priority', value: 'Low' } });
  check('Tickets', 'bulk priority change', bulk.body && bulk.body.updated === 2, JSON.stringify(bulk.body));
  const pdf = await call('GET', `/api/issues/${id}/pdf`, { s: nb });
  check('Tickets', 'PDF downloads', pdf.status === 200 && pdf.buf.subarray(0, 5).toString() === '%PDF-');

  // ---- communication ----
  const note = await call('POST', `/api/issues/${id}/comments`, { s: support1, body: { body: 'Internal secret note @support2', visibility: 'internal', kind: 'finding' } });
  is('Communication', 'internal note', note, 201);
  is('Communication', 'client-visible reply', await call('POST', `/api/issues/${id}/comments`, { s: support1, body: { body: 'We are looking into it.', visibility: 'client' } }), 201);
  is('Communication', 'client reply', await call('POST', `/api/issues/${id}/comments`, { s: nb, body: { body: 'Thank you.' } }), 201);
  is('Communication', 'empty message refused', await call('POST', `/api/issues/${id}/comments`, { s: nb, body: { body: '' } }), 400);
  const act = await call('POST', `/api/issues/${id}/comments`, { s: support1, body: { body: 'Check the feed', visibility: 'internal', kind: 'action' } });
  is('Communication', 'complete an action item', await call('PATCH', `/api/comments/${act.body.comment.id}`, { s: support1, body: { done: true } }), 200);
  const clientView = JSON.stringify((await call('GET', `/api/issues/${id}`, { s: nb })).body);
  check('Communication', 'client never receives internal notes', !clientView.includes('Internal secret note') && !clientView.includes('Check the feed'));
  check('Communication', 'mention notifies the colleague', (await call('GET', '/api/notifications', { s: support2 })).body.items.some((n) => n.type === 'mention' && n.issueId === id));
  is('Communication', 'conversation list opens', await call('GET', '/api/conversations', { s: admin }), 200);

  // ---- attachments ----
  const file = Buffer.from('a,b\n1,2\n');
  const up = await call('POST', `/api/issues/${id}/attachments?name=data.csv&visibility=client`, { s: support1, raw: file });
  is('Attachments', 'upload', up, 201);
  const down = await call('GET', `/api/attachments/${up.body.attachment.id}`, { s: nb });
  check('Attachments', 'download is byte-identical', down.status === 200 && down.buf.equals(file));
  const intFile = await call('POST', `/api/issues/${id}/attachments?name=internal.txt&visibility=internal`, { s: support1, raw: Buffer.from('x') });
  is('Attachments', 'client cannot download an internal file', await call('GET', `/api/attachments/${intFile.body.attachment.id}`, { s: nb }), 404);
  is('Attachments', 'other client cannot download', await call('GET', `/api/attachments/${up.body.attachment.id}`, { s: mp }), 404);
  is('Attachments', 'disallowed type refused', await call('POST', `/api/issues/${id}/attachments?name=run.exe`, { s: support1, raw: Buffer.from('x') }), 400);

  // ---- status workflow ----
  is('Workflow', 'resolve without a summary refused', await call('POST', `/api/issues/${id}/status`, { s: support1, body: { status: 'Resolved' } }), 400);
  is('Workflow', 'client cannot change status', await call('POST', `/api/issues/${id}/status`, { s: nb, body: { status: 'Closed' } }), 403);
  is('Workflow', 'await client', await call('POST', `/api/issues/${id}/status`, { s: support1, body: { status: 'Awaiting Client' } }), 200);
  await call('POST', `/api/issues/${id}/comments`, { s: nb, body: { body: 'Here is the detail.' } });
  check('Workflow', 'client reply returns it to Under Investigation', (await call('GET', `/api/issues/${id}`, { s: nb })).body.issue.status === 'Under Investigation');
  is('Workflow', 'resolve with a summary', await call('POST', `/api/issues/${id}/status`, { s: support1, body: { status: 'Resolved', resolutionSummary: 'Mapping corrected.' } }), 200);
  is('Workflow', 'client confirms the resolution', await call('POST', `/api/issues/${id}/confirm`, { s: nb }), 200);

  // ---- recognition ----
  const opts = (await call('GET', `/api/issues/${id}/recognition`, { s: nb })).body;
  const emp = (opts.employees || opts.eligible || opts.eligibleEmployees || [])[0];
  const category = (opts.categories || [])[0];
  check('Recognition', 'client sees eligible people and categories', emp && category, JSON.stringify(opts).slice(0, 300));
  if (emp && category) {
    const ap = await call('POST', `/api/issues/${id}/appreciations`, { s: nb, body: { employeeId: emp.id, categoryId: category.id, message: 'Great help' } });
    is('Recognition', 'client sends appreciation', ap, 201);
    const twice = await call('POST', `/api/issues/${id}/appreciations`, { s: nb, body: { employeeId: emp.id, categoryId: category.id } });
    check('Recognition', 'second appreciation for the same person refused', twice.status >= 400 && twice.status < 500, twice.status);
    is('Recognition', 'staff cannot appreciate', await call('POST', `/api/issues/${id}/appreciations`, { s: support1, body: { employeeId: emp.id, categoryId: category.id } }), 403);
    if (ap.body && ap.body.appreciation) is('Recognition', 'administrator withdraws it', await call('POST', `/api/appreciations/${ap.body.appreciation.id}/reverse`, { s: admin, body: { reason: 'End-to-end check' } }), 200);
  }
  is('Recognition', 'own profile opens', await call('GET', '/api/recognition/me', { s: support1 }), 200);
  is('Recognition', 'manager dashboard opens', await call('GET', '/api/recognition/dashboard', { s: lead }), 200);
  const rc = await call('POST', '/api/recognition/categories', { s: admin, body: { name: `E2E ${run}`, description: '', points: 5 } });
  is('Recognition', 'create category', rc, 201);
  is('Recognition', 'edit category', await call('PATCH', `/api/recognition/categories/${rc.body.id}`, { s: admin, body: { points: 7, active: false } }), 200);
  is('Workflow', 'client reopens', await call('POST', `/api/issues/${id}/reopen`, { s: nb, body: { reason: 'Still wrong' } }), 200);

  // ---- milestones ----
  const ms = await call('POST', `/api/issues/${id}/milestone`, { s: support1, body: { category: 'client_resolution', title: 'Ledger fix' } });
  is('Milestones', 'create', ms, 201);
  const mid = ms.body.milestone && ms.body.milestone.id;
  is('Milestones', 'edit', await call('PATCH', `/api/milestones/${mid}`, { s: support1, body: { contribution: 'Traced it.', actions: 'Fixed the mapping.', impact: 'Reports correct.' } }), 200);
  is('Milestones', 'submit for review', await call('POST', `/api/milestones/${mid}/submit`, { s: support1 }), 200);
  check('Milestones', 'lead sees the submitted milestone', (await call('GET', '/api/milestones/shared', { s: lead })).body.items.some((m) => m.id === mid));
  is('Milestones', 'colleague cannot delete it', await call('DELETE', `/api/milestones/${mid}`, { s: support2 }), 404);
  is('Milestones', 'return to draft', await call('POST', `/api/milestones/${mid}/unsubmit`, { s: support1 }), 200);
  is('Milestones', 'delete', await call('DELETE', `/api/milestones/${mid}`, { s: support1 }), 200);
  const rep = await call('GET', '/api/milestones/report.pdf?year=2026', { s: support1 });
  check('Milestones', 'performance PDF', rep.status === 200 && rep.buf.subarray(0, 5).toString() === '%PDF-');

  // ---- users and invitations ----
  const uname = `e2e.${run}`;
  const nu = await call('POST', '/api/users', { s: admin, body: { username: uname, fullName: 'E2E Person', email: `${uname}@example.com`, role: 'staff', permissionTemplate: 'support_engineer' } });
  is('Users', 'create with a temporary password', nu, 201);
  const first = await login(uname, nu.body.temporaryPassword);
  check('Users', 'must change the temporary password', first.status === 200 && first.mustChange === true);
  is('Users', 'weak new password refused', await call('POST', '/api/me/password', { s: first, body: { currentPassword: nu.body.temporaryPassword, newPassword: 'short' } }), 400);
  check('Users', 'new staff see no tickets until granted an organisation', (await call('GET', '/api/issues', { s: first })).body.total === 0);
  const uid = nu.body.user.id;
  is('Users', 'edit name and grant one organisation', await call('PATCH', `/api/users/${uid}`, { s: admin, body: { fullName: 'E2E Renamed', orgIds: [mpOrg] } }), 200);
  const seen = (await call('GET', '/api/issues?pageSize=100', { s: first })).body.items;
  check('Users', 'grant shows only that organisation', seen.length > 0 && seen.every((i) => i.orgId === mpOrg), seen.length);
  check('Users', 'directory search', (await call('GET', `/api/admin/users?q=${uname}`, { s: admin })).body.items.length === 1);
  // An action item in an organisation this person has no access to.
  const foreign = await call('PATCH', `/api/comments/${act.body.comment.id}`, { s: first, body: { done: false } });
  check('Role-based access', 'action item in a hidden organisation cannot be changed', foreign.status === 404, `got ${foreign.status}`, 'BUG-2');
  is('Users', 'deactivate', await call('PATCH', `/api/users/${uid}`, { s: admin, body: { active: false } }), 200);
  is('Users', 'deactivation ends the session', await call('GET', '/api/auth/me', { s: first }), 401);
  is('Users', 'duplicate username refused', await call('POST', '/api/users', { s: admin, body: { username: 'admin', fullName: 'Dup', email: 'dup@example.com', role: 'administrator' } }), 409);
  is('Users', 'cannot deactivate yourself', await call('PATCH', `/api/users/${admin.user.id}`, { s: admin, body: { active: false } }), 400);
  const inv = await call('POST', '/api/invitations', { s: admin, body: { username: `inv.${run}`, fullName: 'Invited Person', email: `inv.${run}@example.com`, role: 'client', orgId: mpOrg } });
  is('Invitations', 'create', inv, 201);
  const tokenOf = (r) => decodeURIComponent(String(r.body.inviteUrl || '').split('/invite/')[1] || '');
  is('Invitations', 'link preview', await call('POST', '/api/invitations/preview', { body: { token: tokenOf(inv) } }), 200);
  const newPw = `Fresh-${run}-pass-77`;
  is('Invitations', 'accept and set a password', await call('POST', '/api/invitations/accept', { body: { token: tokenOf(inv), password: newPw } }), 200);
  check('Invitations', 'invited client signs in', (await login(`inv.${run}`, newPw)).status === 200);
  const reuse = await call('POST', '/api/invitations/accept', { body: { token: tokenOf(inv), password: newPw } });
  check('Invitations', 'link works once', reuse.status >= 400 && reuse.status < 500, reuse.status);
  const guided = { username: `gd.${run}`, fullName: 'Guided Person', email: `gd.${run}@example.com`, role: 'staff', permissionTemplate: 'support_engineer', orgIds: [nbOrg], teamIds: [team.body.id] };
  is('Users', 'guided review', await call('POST', '/api/users/guided/review', { s: admin, body: guided }), 200);
  is('Users', 'guided create', await call('POST', '/api/users/guided', { s: admin, body: guided }), 201);

  // ---- employee and organisation imports ----
  const people = Buffer.from(writeCsv([['Employee Name', 'Email Address', 'Team'], [`Import ${run}`, `imp.${run}@example.com`, 'Support']]), 'utf8');
  const imp = await call('POST', '/api/imports', { s: admin, raw: people, headers: { 'x-filename': 'people.csv', 'x-organisation-id': String(nbOrg), 'content-type': 'text/csv' } });
  is('Employee import', 'upload and preview', imp, 201);
  if (imp.status === 201) {
    // The file has no template column, so the administrator picks the default template, as on the screen.
    is('Employee import', 'choose the default template', await call('PATCH', `/api/imports/${imp.body.id}/options`, { s: admin, body: { defaultTemplate: 'support_engineer' } }), 200);
    let v = (await call('GET', `/api/imports/${imp.body.id}`, { s: admin })).body;
    const conf = await call('POST', `/api/imports/${v.id}/confirm`, { s: admin, body: { expected: { ...v.counts, teamCreate: v.teamCounts.create, teamGrant: v.teamCounts.grant } } });
    is('Employee import', 'confirm', conf, 200);
    for (let i = 0; i < 100; i += 1) { v = (await call('GET', `/api/imports/${v.id}`, { s: admin })).body; if (v.status !== 'processing') break; await new Promise((r) => setTimeout(r, 50)); }
    check('Employee import', 'employee was created', (await call('GET', `/api/admin/users?q=imp.${run}`, { s: admin })).body.items.length === 1, v.status);
  }
  const oi = await call('POST', '/api/org-imports', { s: admin, raw: Buffer.from(`Organisation Name,Organisation Code\nImported Org ${run},IO${run}\n`), headers: { 'x-filename': 'orgs.csv', 'content-type': 'text/csv' } });
  is('Organisation import (API only)', 'upload and preview', oi, 201);

  // ---- dashboards, reports, templates, audit ----
  for (const [name, s] of [['admin', admin], ['support1', support1], ['client.nb1', nb]]) is('Dashboard and reports', `summary for ${name}`, await call('GET', '/api/reports/summary', { s }), 200);
  is('Dashboard and reports', 'pending actions', await call('GET', '/api/pending', { s: support1 }), 200);
  for (const type of ['issues', 'workload', 'clients', 'sla']) {
    const r = await call('GET', `/api/reports/export?type=${type}`, { s: admin });
    check('Dashboard and reports', `${type} CSV`, r.status === 200 && r.buf.length > 20, r.status);
  }
  const tpl = (await call('GET', '/api/templates', { s: lead })).body.items[0];
  is('Templates', 'edit', await call('PUT', `/api/templates/${tpl.id}`, { s: lead, body: { name: tpl.name, subject: tpl.subject, body: `${tpl.body}\nE2E` } }), 200);
  is('Templates', 'staff cannot edit', await call('PUT', `/api/templates/${tpl.id}`, { s: support1, body: tpl }), 403);
  check('Audit', 'changes are recorded', (await call('GET', '/api/audit?limit=300', { s: admin })).body.items.some((a) => a.action === 'template.update'));
  is('Audit', 'staff cannot read it', await call('GET', '/api/audit', { s: support1 }), 403);
  is('Notifications', 'mark all read', await call('POST', '/api/notifications/read', { s: support1, body: { all: true } }), 200);
  check('Notifications', 'unread count is zero afterwards', (await call('GET', '/api/auth/me', { s: support1 })).body.unreadCount === 0);

  // ---- access between organisations ----
  is('Role-based access', 'client cannot open another organisation\'s ticket', await call('GET', `/api/issues/${id}`, { s: mp }), 404);
  is('Role-based access', 'client cannot open its PDF', await call('GET', `/api/issues/${id}/pdf`, { s: mp }), 404);
  is('Role-based access', 'client cannot list users', await call('GET', '/api/users', { s: nb }), 403);
  is('Role-based access', 'staff cannot manage users', await call('GET', '/api/admin/users', { s: support1 }), 403);
  is('Role-based access', 'client home for clients', await call('GET', '/api/client/home', { s: nb }), 200);
  is('Static files', 'page loads', await call('GET', '/'), 200);
  const css = await call('GET', '/styles/components.css');
  check('Static files', 'stylesheet loads', css.status === 200 && /text\/css/.test(css.headers.get('content-type')));

  const failed = results.filter((r) => !r.ok);
  const areas = [...new Set(results.map((r) => r.area))];
  for (const a of areas) { const rows = results.filter((r) => r.area === a); console.log(`${rows.every((r) => r.ok) ? 'PASS' : 'FAIL'}  ${a}: ${rows.filter((r) => r.ok).length}/${rows.length}`); }
  for (const f of failed) console.log(`  ${f.known ? `known bug ${f.known} (docs/DEVELOPMENT_PROGRESS.md)` : 'FAILED'}: ${f.area} / ${f.name}: ${f.detail}`);
  console.log(`${results.length - failed.length} of ${results.length} checks passed.`);
  process.exitCode = failed.some((f) => !f.known) ? 1 : 0;
}
main().catch((err) => { console.error('STOPPED:', err.stack); for (const f of results.filter((r) => !r.ok)) console.log(`  failed: ${f.area} / ${f.name}: ${f.detail}`); console.log(`${results.length} checks ran before it stopped.`); process.exit(1); });
