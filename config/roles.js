// Starter role templates. These are editable templates, not permanent organisational definitions.
// Every permission key must exist in server/auth/permissions.js; the engine refuses to start otherwise.
// Changing a template here does not change existing roles in the database (see docs/RBAC_DESIGN.md §5).

// Decision A (RBAC step 3): every staff member keeps the ticket actions the routes allow today, so the
// support roles hold assign, reassign, priority, status, escalate, close, reopen and resolution review.
// Team view is not included here: ticket visibility is unchanged in this phase (see docs/RBAC_DESIGN.md §8).
const SUPPORT_ENGINEER = [
  'tickets.view.own', 'tickets.create', 'tickets.edit', 'tickets.note.internal', 'tickets.reply.client',
  'tickets.collaborators.manage', 'milestones.own',
  'tickets.assign', 'tickets.reassign', 'tickets.set_priority', 'tickets.set_status',
  'tickets.escalate', 'tickets.close', 'tickets.reopen', 'tickets.review_resolution',
];

const SENIOR_SUPPORT_ENGINEER = [
  ...SUPPORT_ENGINEER,
  'tickets.view.team',
];

const TEAM_LEADER = [
  ...SENIOR_SUPPORT_ENGINEER,
  'teams.view', 'milestones.review', 'reports.view.team', 'recognition.review',
  // Organisation-wide visibility within the organisations the person is explicitly granted (P3). Viewing does
  // not carry editing, classification, assignment, configuration, user management or export rights.
  'tickets.view.org', 'reports.view.org',
];

const TEAM_MANAGER = [
  ...TEAM_LEADER,
  'teams.manage_members', 'teams.manage_managers', 'reports.export',
];

// Administrators keep every ticket action they have today, and see every organisation's tickets
// (decision D1 revised: administrators can do everything on tickets).
const SYSTEM_ADMINISTRATOR = [
  'users.manage', 'roles.manage', 'teams.view', 'teams.manage_members', 'teams.manage_managers',
  'audit.view', 'system.config', 'org.settings', 'org.view',
  'tickets.view.org', 'tickets.create', 'tickets.edit', 'tickets.note.internal', 'tickets.reply.client',
  'tickets.collaborators.manage', 'tickets.assign', 'tickets.reassign', 'tickets.set_priority', 'tickets.set_status',
  'tickets.escalate', 'tickets.close', 'tickets.reopen', 'tickets.review_resolution',
  'milestones.own',
];

const CLIENT_USER = ['org.view', 'tickets.view.org', 'tickets.create', 'tickets.reply.client'];

const CLIENT_ADMINISTRATOR = [...CLIENT_USER, 'org.manage_users'];

const CLIENT_MANAGER = [...CLIENT_USER, 'reports.view.org', 'achievements.approve'];

module.exports = [
  { key: 'support_engineer', name: 'Support Engineer', description: 'Handles assigned and collaborating tickets.', permissions: SUPPORT_ENGINEER },
  { key: 'senior_support_engineer', name: 'Senior Support Engineer', description: 'Experienced engineer: team view, reassignment, escalation, closure.', permissions: SENIOR_SUPPORT_ENGINEER },
  { key: 'team_leader', name: 'Team Leader', description: 'Leads one or more teams.', permissions: TEAM_LEADER },
  { key: 'team_manager', name: 'Team Manager', description: 'Accountable for team outcomes and membership.', permissions: TEAM_MANAGER },
  { key: 'system_administrator', name: 'System Administrator', description: 'Users, roles, teams and configuration. No ticket content by default.', permissions: SYSTEM_ADMINISTRATOR },
  { key: 'client_user', name: 'Client User', description: 'Raises and follows their organisation\'s requests.', permissions: CLIENT_USER },
  { key: 'client_administrator', name: 'Client Administrator', description: 'Client User who also manages users in their own organisation.', permissions: CLIENT_ADMINISTRATOR },
  { key: 'client_manager', name: 'Client Manager', description: 'Oversees their organisation\'s service, reports and achievements.', permissions: CLIENT_MANAGER },
];
