// Route registration. Each feature module in server/api/ adds its own routes; the order below
// is the order routes are matched in (more specific paths must come before parameterised ones).
const { ALLOWED_TYPES, str, attachmentFileName } = require('../lib/input');
const { validateIssueFields } = require('../services/issue-validation');
const { issueFilters } = require('../services/issue-queries');

const MODULES = [
  require('./auth'),
  require('./admin'),
  require('./user-directory'),
  require('./invitations'),
  require('./mail-webhook'),
  require('./guided-users'),
  require('./imports'),
  require('./org-imports'),
  require('./issues'),
  require('./workspaces'),
  require('./recognition'),
  require('./collaborators'),
  require('./client-home'),
  require('./milestones'),
  require('./issue-actions'),
  require('./comments'),
  require('./attachments'),
  require('./notifications'),
  require('./reports'),
  require('./platform'),
  require('./configuration'),
  require('./configuration-overrides'),
  require('./configuration-lists'),
];

module.exports = function registerRoutes(router, deps) {
  for (const register of MODULES) register(router, deps);
};

module.exports.utils = { str, validateIssueFields, issueFilters, attachmentFileName, ALLOWED_TYPES };
