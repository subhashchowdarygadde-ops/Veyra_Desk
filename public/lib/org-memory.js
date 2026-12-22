// Per-viewer organisation memory: recently opened, pinned and last opened organisation ids.
// This is a convenience only, kept in this browser. It holds ids, never data, and the server
// re-checks every id against the viewer's access before anything is shown.

const KEYS = { recent: 'veyra.orgs.recent', pinned: 'veyra.orgs.pinned', last: 'veyra.orgs.last' };
const RECENT_MAX = 6;
const PINNED_MAX = 20;

function read(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    return Array.isArray(fallback) ? (Array.isArray(value) ? value.filter(Number.isInteger) : fallback) : (Number.isInteger(value) ? value : fallback);
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode: memory is optional */ }
}

export const getRecent = () => read(KEYS.recent, []).slice(0, RECENT_MAX);
export const getPinned = () => read(KEYS.pinned, []).slice(0, PINNED_MAX);
export const getLastOrg = () => read(KEYS.last, null);

export function rememberOrg(id) {
  write(KEYS.recent, [id, ...getRecent().filter((x) => x !== id)].slice(0, RECENT_MAX));
  write(KEYS.last, id);
}

// Returns true when the organisation is now pinned.
export function togglePinned(id) {
  const pinned = getPinned();
  const next = pinned.includes(id) ? pinned.filter((x) => x !== id) : [...pinned, id].slice(0, PINNED_MAX);
  write(KEYS.pinned, next);
  return next.includes(id);
}
