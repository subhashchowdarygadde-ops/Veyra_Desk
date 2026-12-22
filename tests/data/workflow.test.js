'use strict';
// Configurable workflow and terminology per tenant (decision D5 and D4). No HTTP server.
//   node --test tests/data/workflow.test.js
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-'));
process.env.DATA_DIR = tmp;

const { openDatabase } = require('../../server/db/database');
const { seedDemo } = require('../../server/seed');
const { defaultTenantId, newTenantId } = require('../../server/db/tenancy');
const { DEFAULT_WORKFLOW, workflowProblem } = require('../../server/config/workflow');
const C = require('../../server/services/tenant-config');

const db = openDatabase(path.join(tmp, 'tracker.db'));
after(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
seedDemo(db);

const t1 = defaultTenantId(db);
const t2 = newTenantId();
db.prepare("INSERT INTO tenants (id, slug, name, status, created_at) VALUES (?,?,?,?,?)").run(t2, 'workflow-test', 'Workflow Test', 'active', new Date().toISOString());

const full = (over) => ({ ...DEFAULT_WORKFLOW, ...over });

test('a tenant with no override uses the default workflow', () => {
  const wf = C.workflowFor(db, t2);
  assert.equal(wf.source, 'default');
  assert.deepEqual([...wf.statuses], [...DEFAULT_WORKFLOW.statuses]);
  assert.deepEqual([...wf.priorities], [...DEFAULT_WORKFLOW.priorities]);
});

test('the default workflow is frozen and passes its own checks', () => {
  assert.ok(Object.isFrozen(DEFAULT_WORKFLOW));
  assert.equal(workflowProblem(DEFAULT_WORKFLOW), null);
});

test('a tenant can add a status and it applies only to that tenant', () => {
  const next = C.setWorkflow(db, t2, full({ statuses: [...DEFAULT_WORKFLOW.statuses, 'Escalated to Vendor'] }));
  assert.equal(next.source, 'tenant');
  assert.ok(next.statuses.includes('Escalated to Vendor'));
  assert.equal(C.workflowFor(db, t1).statuses.includes('Escalated to Vendor'), false, 'the other tenant is unchanged');
});

test('a status or priority still used by tickets cannot be removed (409)', () => {
  const used = db.prepare('SELECT status FROM issues WHERE tenant_id = ? LIMIT 1').get(t1).status;
  assert.throws(
    () => C.setWorkflow(db, t1, full({ statuses: DEFAULT_WORKFLOW.statuses.filter((s) => s !== used), closedStatuses: DEFAULT_WORKFLOW.closedStatuses.filter((s) => s !== used), clientReopenable: DEFAULT_WORKFLOW.clientReopenable.filter((s) => s !== used) })),
    (err) => err.status === 409 && err.message.includes(used)
  );
  const usedPriority = db.prepare('SELECT priority FROM issues WHERE tenant_id = ? LIMIT 1').get(t1).priority;
  assert.throws(
    () => C.setWorkflow(db, t1, full({ priorities: DEFAULT_WORKFLOW.priorities.filter((p) => p !== usedPriority) })),
    (err) => err.status === 409 && err.message.includes(usedPriority)
  );
});

test('an unused status can be removed', () => {
  const unused = 'Escalated to Vendor';
  db.prepare("INSERT INTO tenant_workflows (tenant_id, definition, updated_at) VALUES (?,?,?) ON CONFLICT(tenant_id) DO NOTHING").run(t2, '{}', 'x');
  const next = C.setWorkflow(db, t2, full({ statuses: DEFAULT_WORKFLOW.statuses }));
  assert.equal(next.statuses.includes(unused), false);
});

test('malformed workflows are refused with 400', () => {
  const bad = [
    full({ statuses: [] }),
    full({ statuses: ['New', 'New'] }),
    full({ closedStatuses: ['Not a status'] }),
    full({ clientReopenable: ['Not a status'] }),
    full({ priorities: [] }),
    full({ priorities: ['High', 'High'] }),
  ];
  for (const def of bad) {
    assert.throws(() => C.setWorkflow(db, t2, def), (err) => err.status === 400);
  }
});

test('the workflow problem check gives a message for each kind of fault', () => {
  assert.equal(typeof workflowProblem(null), 'string');
  assert.equal(typeof workflowProblem(full({ statuses: ['', 'x'] })), 'string');
});

test('terminology defaults to Product, and a tenant can rename it', () => {
  assert.equal(C.terminologyFor(db, t1).product, 'Product');
  C.setTerminology(db, t2, 'product', 'Service');
  assert.equal(C.terminologyFor(db, t2).product, 'Service');
  assert.equal(C.terminologyFor(db, t1).product, 'Product');
});

test('terminology refuses unknown keys and labels that are too short or too long', () => {
  assert.throws(() => C.setTerminology(db, t2, 'nonsense', 'Thing'), (err) => err.status === 400);
  assert.throws(() => C.setTerminology(db, t2, 'product', 'X'), (err) => err.status === 400);
  assert.throws(() => C.setTerminology(db, t2, 'product', 'x'.repeat(41)), (err) => err.status === 400);
});
