import { route } from './app/routing.js';
import { applySavedTheme, boot, refreshUnread } from './app/shell.js';
import { state } from './state/store.js';
import { showInvitationAccept } from './pages/invitation-accept.js';

// Veyra - single-page front end entry point. Screens live in public/js/ (see docs/FEATURE_MAP.md).

// ---------- start ----------
applySavedTheme();
window.addEventListener('hashchange', () => {
  // A pasted invitation link opens its own page even inside a signed-in tab.
  if (location.hash.startsWith('#/invite/')) return showInvitationAccept(decodeURIComponent(location.hash.slice('#/invite/'.length)));
  if (state.me) route();
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshUnread(); });
boot();
