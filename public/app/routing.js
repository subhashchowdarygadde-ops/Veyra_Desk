import { refreshUnread, showLogin, stopTimers } from './shell.js';
import { $, h } from '../components/dom.js';
import { errorBox } from '../components/feedback.js';
import { viewAdmin, viewSettings } from '../pages/admin.js';
import { viewAddUser } from '../pages/add-user.js';
import { viewBulkImport } from '../pages/bulk-import.js';
import { viewConversations } from '../pages/conversations.js';
import { viewDashboard } from '../pages/dashboard.js';
import { viewIssue } from '../pages/issue-detail.js';
import { viewIssueList } from '../pages/issue-list.js';
import { viewMilestones } from '../pages/milestones.js';
import { viewNewIssue } from '../pages/new-issue.js';
import { viewOrgWorkspace, viewOrganisations } from '../pages/organisations.js';
import { viewOrgImport } from '../pages/org-import.js';
import { viewPending } from '../pages/pending.js';
import { viewRecognition } from '../pages/recognition.js';
import { viewReports } from '../pages/reports.js';
import { isAdmin, isLead, isStaff, pollState, state } from '../state/store.js';

// Hash router: maps a URL to the screen that renders it.

// ---------- routing ----------
export function route() {
  if (!state.me) return showLogin();
  const token = ++state.routeToken;
  stopTimers();
  clearInterval(pollState.timer);
  pollState.timer = null;
  state.timers.push(setInterval(refreshUnread, 30000));
  const raw = location.hash.replace(/^#/, '') || '/dashboard';
  const [pathPart, qs = ''] = raw.split('?');
  const params = new URLSearchParams(qs);
  const parts = pathPart.split('/').filter(Boolean);
  const main = $('#main');
  if (!main) return;
  main.replaceChildren(h('div', { class: 'loading', text: 'Loading…' }));
  for (const a of document.querySelectorAll('[data-nav]')) {
    const href = a.getAttribute('data-nav');
    const current = href === '#/' + (parts[0] || 'dashboard') || (parts[0] === 'my' && href === '#/my');
    if (current) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  const run = () => {
    switch (parts[0]) {
      case 'issues': return parts[1] ? viewIssue(main, token, parts[1]) : viewIssueList(main, token, params, false);
      case 'my': return viewIssueList(main, token, params, true);
      case 'conversations': return viewConversations(main, token);
      case 'new': return viewNewIssue(main, token, params);
      case 'pending': return isStaff() ? viewPending(main, token) : viewDashboard(main, token);
      case 'reports': return isStaff() ? viewReports(main, token) : viewDashboard(main, token);
      case 'orgs': return isStaff() ? (parts[1] ? viewOrgWorkspace(main, token, parts[1], parts[2]) : viewOrganisations(main, token)) : viewDashboard(main, token);
      case 'recognition': return isStaff() ? viewRecognition(main, token, params) : viewDashboard(main, token);
      case 'milestones': return isStaff() ? viewMilestones(main, token, params) : viewDashboard(main, token);
      case 'settings': return viewSettings(main, token, params);
      case 'admin':
        if (parts[1] === 'add-user') return isAdmin() ? viewAddUser(main, token) : viewDashboard(main, token);
        if (parts[1] === 'import-orgs') return isAdmin() ? viewOrgImport(main, token, parts[2]) : viewDashboard(main, token);
        return isLead() ? viewAdmin(main, token, parts[1] || 'users') : viewDashboard(main, token);
      case 'import': return isAdmin() ? viewBulkImport(main, token, parts[1]) : viewDashboard(main, token);
      default: return viewDashboard(main, token);
    }
  };
  Promise.resolve().then(run).catch((err) => {
    if (token === state.routeToken && err.status !== 401) main.replaceChildren(errorBox(err));
  });
}

export function setHash(path, params = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== '' && v !== null && v !== undefined) qs.set(k, v);
  const s = qs.toString();
  location.hash = '#' + path + (s ? '?' + s : '');
}
