'use strict';
// Writes platform-level administrative events to platform_audit (never to the tenant audit_log).
const D = require('../lib/domain');

function recordPlatformEvent(db, { actorId = null, action, entity, entityId = null, detail = {}, ip = null }) {
  db.prepare('INSERT INTO platform_audit (actor_id, action, entity, entity_id, detail, ip, at) VALUES (?,?,?,?,?,?,?)')
    .run(actorId, action, entity, entityId == null ? null : String(entityId), JSON.stringify(detail), ip, D.nowIso());
}

module.exports = { recordPlatformEvent };
