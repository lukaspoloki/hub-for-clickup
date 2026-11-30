'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const lib = require('../src/main/lib');
const { Store } = require('../src/main/store');

test('hostMatches matches hosts and subdomains only', () => {
  assert.equal(lib.hostMatches('https://app.clickup.com/123', ['clickup.com']), true);
  assert.equal(lib.hostMatches('https://clickup.com', ['clickup.com']), true);
  assert.equal(lib.hostMatches('https://evilclickup.com', ['clickup.com']), false);
  assert.equal(lib.hostMatches('https://clickup.com.evil.io', ['clickup.com']), false);
  assert.equal(lib.hostMatches('not a url', ['clickup.com']), false);
});

test('isClickUpApp requires https app.clickup.com', () => {
  assert.equal(lib.isClickUpApp('https://app.clickup.com/t/abc'), true);
  assert.equal(lib.isClickUpApp('http://app.clickup.com/t/abc'), false);
  assert.equal(lib.isClickUpApp('https://doc.clickup.com/x'), false);
});

test('parseUnread reads counts and dots from titles', () => {
  assert.equal(lib.parseUnread('(3) Inbox | ClickUp'), 3);
  assert.equal(lib.parseUnread('(99+) Inbox'), 99);
  assert.equal(lib.parseUnread('• Inbox'), true);
  assert.equal(lib.parseUnread('Inbox | ClickUp'), 0);
  assert.equal(lib.parseUnread(undefined), 0);
});

test('dockBadge sums counts and falls back to a dot', () => {
  assert.equal(lib.dockBadge([3, 0, 4]), '7');
  assert.equal(lib.dockBadge([0, true]), '•');
  assert.equal(lib.dockBadge([2, true]), '2');
  assert.equal(lib.dockBadge([0, 0]), '');
  assert.equal(lib.dockBadge([1200]), '999+');
});

test('initialsFor', () => {
  assert.equal(lib.initialsFor('Rocksoft'), 'R');
  assert.equal(lib.initialsFor('BCC'), 'BCC');
  assert.equal(lib.initialsFor('Acme Corp'), 'AC');
  assert.equal(lib.initialsFor('  '), '?');
});

test('sanitizeWorkspaces keeps ids, fixes bad fields, dedupes', () => {
  const out = lib.sanitizeWorkspaces([
    { id: 'rocksoft', name: 'Rocksoft', color: '#7B68EE' },
    { id: 'rocksoft', name: 'Dup' },
    { name: 'Client Two', color: 'red', url: 'https://evil.example' },
    null,
    { id: '../../etc', name: '' },
  ]);
  assert.deepEqual(out.map((w) => w.id), ['rocksoft', 'dup', 'client-two', 'workspace-4']);
  assert.equal(out[0].initials, 'R');
  assert.match(out[2].color, /^#[0-9a-f]{6}$/i);
  assert.equal(out[2].url, lib.CLICKUP_ORIGIN);
  assert.equal(out[3].name, 'Workspace 4');
});

test('uniquePath avoids collisions and strips directories', () => {
  const taken = new Set(['/d/a.pdf', '/d/a (1).pdf']);
  assert.equal(lib.uniquePath('/d', 'a.pdf', (p) => taken.has(p)), '/d/a (2).pdf');
  assert.equal(lib.uniquePath('/d', '../../etc/passwd', () => false), '/d/passwd');
  assert.equal(lib.uniquePath('/d', '', () => false), '/d/download');
});

test('boundsVisible rejects off-screen windows', () => {
  const areas = [{ x: 0, y: 0, width: 1440, height: 900 }];
  assert.equal(lib.boundsVisible({ x: 100, y: 100, width: 800, height: 600 }, areas), true);
  assert.equal(lib.boundsVisible({ x: 3000, y: 100, width: 800, height: 600 }, areas), false);
  assert.equal(lib.boundsVisible(null, areas), false);
});

test('chromeUserAgent has no Electron token', () => {
  const ua = lib.chromeUserAgent('140.0.7339.80', 'darwin');
  assert.match(ua, /Chrome\/140\.0\.0\.0/);
  assert.doesNotMatch(ua, /Electron/);
});

test('Store migrates legacy files and writes atomically', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-store-'));
  fs.writeFileSync(path.join(dir, 'workspaces.json'), JSON.stringify([{ id: 'bcc', name: 'BCC', initials: 'BCC', color: '#F2513A' }]));
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ active: 'bcc', bounds: { x: 1, y: 2, width: 900, height: 700 } }));
  const s = new Store(dir);
  assert.equal(s.get('workspaces')[0].id, 'bcc');
  assert.equal(s.get('active'), 'bcc');
  assert.equal(s.get('window').bounds.width, 900);
  s.set('dockBadge', false);
  s.flush();
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
  assert.equal(saved.dockBadge, false);
  assert.equal(fs.existsSync(path.join(dir, 'config.json.tmp')), false);
  fs.rmSync(dir, { recursive: true });
});
