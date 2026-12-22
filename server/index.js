'use strict';
// Entry point: `npm start` runs the server. createServer() is also used by the tests.
const http = require('node:http');
const baseConfig = require('./config/settings');
const { openDatabase } = require('./db/database');
const { createApp } = require('./app');
const S = require('./services/actions');
const { startRetentionSchedule } = require('./services/retention');

function createServer(overrides = {}) {
  const config = { ...baseConfig, ...overrides };
  const db = openDatabase(config.dbFile);
  const app = createApp({ db, config });
  const server = http.createServer((req, res) => {
    app(req, res).catch((err) => {
      console.error('Unhandled request error', err);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end('{"error":"Something went wrong."}');
    });
  });
  const sweep = setInterval(() => {
    try {
      S.sweepAlerts(db);
    } catch (err) {
      console.error('Alert sweep failed', err);
    }
  }, 10 * 60 * 1000);
  sweep.unref();
  // Retention (approved policy): runs at start-up and hourly. See server/services/retention.js.
  const stopRetention = startRetentionSchedule(db, { log: (line) => console.log(line) });
  server.on('close', () => {
    clearInterval(sweep);
    stopRetention();
    db.close();
  });
  return { server, db, config };
}

module.exports = { createServer };

if (require.main === module) {
  const { server, db, config } = createServer();
  const users = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  server.listen(config.port, config.host, () => {
    console.log(`Veyra running at http://${config.host}:${config.port}`);
    console.log(`Database: ${config.dbFile}`);
    if (!users) console.log('No user accounts yet. Run "npm run seed" for demo data, or "npm run create-admin".');
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
