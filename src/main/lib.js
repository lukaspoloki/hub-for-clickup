// Pure helpers with no Electron dependency, so they can be unit-tested with node:test.
'use strict';

const path = require('path');

const CLICKUP_ORIGIN = 'https://app.clickup.com';

const PALETTE = ['#7B68EE', '#F2513A', '#1DB954', '#0AA5E3', '#F5A623', '#E040FB', '#00BFA5', '#8D6E63'];

// Hosts whose pages belong inside a workspace session (ClickUp itself and the
// identity providers it hands sign-in to). Anything else opens in the browser.
const IN_APP_HOSTS = [
  'clickup.com',
  'accounts.google.com', 'accounts.youtube.com',
  'login.microsoftonline.com', 'login.live.com', 'login.microsoft.com',
  'appleid.apple.com',
  'okta.com', 'oktapreview.com', 'okta-emea.com', 'auth0.com', 'onelogin.com',
  'jumpcloud.com', 'duosecurity.com', 'pingidentity.com',
];

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

function hostMatches(url, hosts) {
  const h = hostOf(url);
  if (!h) return false;
  return hosts.some((d) => h === d || h.endsWith('.' + d));
}

function isHttpUrl(url) {
  try { return ['http:', 'https:'].includes(new URL(url).protocol); } catch { return false; }
}

function isClickUpApp(url) {
  return hostMatches(url, ['app.clickup.com']) && url.startsWith('https://');
}

/** Unread count from a page title: "(3) Inbox" -> 3, "• Inbox" -> true, otherwise 0. */
function parseUnread(title) {
  const t = String(title || '').trim();
  const m = /^\((\d+)\+?\)/.exec(t);
  if (m) return Number(m[1]);
  if (/^[•●*]/.test(t)) return true;
  return 0;
}

function dockBadge(unreadValues) {
  let total = 0;
  let dot = false;
  for (const u of unreadValues) {
    if (u === true) dot = true;
    else if (Number.isFinite(u) && u > 0) total += u;
  }
  if (total) return total > 999 ? '999+' : String(total);
  return dot ? '•' : '';
}

function initialsFor(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  // Short all-caps names (BCC, HR, ACME) read best as-is.
  if (words.length === 1 && /^[A-Z0-9]{2,3}$/.test(words[0])) return words[0];
  if (words.length === 1) return words[0].slice(0, 1).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

function isHexColor(c) {
  return typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
}

function slugId(name, taken) {
  const base = String(name || 'workspace').toLowerCase().normalize('NFKD')
    .replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 32) || 'workspace';
  let id = base;
  let n = 2;
  while (taken.has(id)) id = `${base}-${n++}`;
  return id;
}

/**
 * Validates and normalises a workspace list coming from disk or from the settings window.
 * Existing ids are preserved (they key the login sessions); new entries get a fresh id.
 */
function sanitizeWorkspaces(input) {
  const list = Array.isArray(input) ? input : [];
  const taken = new Set();
  const out = [];
  for (const raw of list.slice(0, 20)) {
    if (!raw || typeof raw !== 'object') continue;
    const name = String(raw.name || '').trim().slice(0, 40) || `Workspace ${out.length + 1}`;
    let id = typeof raw.id === 'string' && /^[a-z0-9][a-z0-9-]{0,40}$/.test(raw.id) && !taken.has(raw.id)
      ? raw.id : slugId(name, taken);
    taken.add(id);
    const initials = String(raw.initials || '').trim().slice(0, 3) || initialsFor(name);
    const color = isHexColor(raw.color) ? raw.color : PALETTE[out.length % PALETTE.length];
    const url = isClickUpApp(raw.url) ? raw.url : CLICKUP_ORIGIN;
    out.push({ id, name, initials, color, url });
  }
  return out;
}

/** Picks a non-clashing file name in dir: "report.pdf" -> "report (1).pdf". */
function uniquePath(dir, filename, exists) {
  const safe = path.basename(String(filename || 'download')).replace(/[/\\:]/g, '_') || 'download';
  const ext = path.extname(safe);
  const stem = safe.slice(0, safe.length - ext.length);
  let candidate = path.join(dir, safe);
  for (let i = 1; exists(candidate) && i < 1000; i++) candidate = path.join(dir, `${stem} (${i})${ext}`);
  return candidate;
}

/** True if the rectangle is mostly visible on one of the displays' work areas. */
function boundsVisible(bounds, workAreas) {
  if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)) return false;
  return workAreas.some((a) => {
    const w = Math.min(bounds.x + bounds.width, a.x + a.width) - Math.max(bounds.x, a.x);
    const h = Math.min(bounds.y + bounds.height, a.y + a.height) - Math.max(bounds.y, a.y);
    return w >= 200 && h >= 100;
  });
}

function chromeUserAgent(chromeVersion, platform) {
  const major = String(chromeVersion).split('.')[0];
  const os = platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7'
    : platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : 'X11; Linux x86_64';
  // Reduced UA format, as Chrome itself sends it.
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

module.exports = {
  CLICKUP_ORIGIN, PALETTE, IN_APP_HOSTS,
  hostOf, hostMatches, isHttpUrl, isClickUpApp, parseUnread, dockBadge, initialsFor, isHexColor,
  slugId, sanitizeWorkspaces, uniquePath, boundsVisible, chromeUserAgent,
};
