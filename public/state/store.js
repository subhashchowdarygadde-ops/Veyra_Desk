export const state = {
  me: null,
  csrf: '',
  meta: null,
  staff: [],
  orgs: [],
  templates: [],
  unread: 0,
  routeToken: 0,
  timers: [],
  notifOpen: false,
};

export const pollState = { timer: null }; // refreshes the open issue; cleared on every route change

export const isStaff = () => !!state.me && state.me.role !== 'client';

export const isLead = () => !!state.me && (state.me.role === 'administrator' || state.me.role === 'team_lead');

export const isAdmin = () => !!state.me && state.me.role === 'administrator';
