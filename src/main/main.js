// Hub for ClickUp: one window, several ClickUp accounts.
//
// Every workspace is a WebContentsView with its own persistent session partition, so
// accounts never share cookies or logins. A slim rail on the left switches between them.
'use strict';

const {
  app, BaseWindow, BrowserWindow, WebContentsView, Menu, shell, ipcMain, session, nativeTheme,
  desktopCapturer, clipboard, dialog, screen, Notification, powerMonitor,
} = require('electron');
const path = require('path');
const fs = require('fs');
const lib = require('./lib');
const { Store } = require('./store');

const IS_MAC = process.platform === 'darwin';
const RAIL_WIDTH = 76;
const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'renderer');
const PRELOAD = path.join(ROOT, 'preload');
const HELP_URL = 'https://help.clickup.com';

// ---------------------------------------------------------------------------
// Process-level setup (must run before 'ready')

// Builds before the rename stored data under "ClickUp Hub"; carry the workspace list and the
// per-workspace sessions over once. Electron already created userData by now, but partitions are
// only opened when a workspace view is created, so moving them here is safe.
(() => {
  try {
    const legacy = path.join(app.getPath('appData'), 'ClickUp Hub');
    const current = app.getPath('userData');
    if (legacy === current || !fs.existsSync(legacy) || fs.existsSync(path.join(current, 'config.json'))) return;
    fs.mkdirSync(current, { recursive: true });
    for (const name of ['Partitions', 'workspaces.json', 'state.json']) {
      const from = path.join(legacy, name);
      const to = path.join(current, name);
      if (fs.existsSync(from) && !fs.existsSync(to)) fs.renameSync(from, to);
    }
    fs.rmSync(legacy, { recursive: true, force: true });
  } catch (err) {
    console.warn('Could not migrate old data:', err);
  }
})();

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

// Present as plain Chrome: Google refuses sign-in from user agents that mention Electron.
app.userAgentFallback = lib.chromeUserAgent(process.versions.chrome, process.platform);
if (process.platform === 'win32') app.setAppUserModelId('pl.rocksoft.hubforclickup');

// ---------------------------------------------------------------------------
// State

let store;
let win = null;
let rail = null;
let settingsWin = null;
let quitting = false;
let activeId = null;
let updater = null;
let updateReady = null; // version string once an update has been downloaded
const views = new Map(); // workspace id -> WebContentsView
const unread = new Map(); // workspace id -> number | true
const crashes = new Map(); // workspace id -> recent crash timestamps
const loadedAt = new Map(); // workspace id -> when ClickUp last fully loaded (ms)
const configuredSessions = new WeakSet();
const downloads = new Set();

const workspaces = () => store.get('workspaces');
const findWs = (id) => workspaces().find((w) => w.id === id);
const partitionFor = (id) => `persist:clickup-${id}`;
const activeContents = () => views.get(activeId)?.webContents;

function idForContents(wc) {
  for (const [id, v] of views) if (v.webContents === wc) return id;
  return null;
}

// ---------------------------------------------------------------------------
// Sessions

function configureSession(ses) {
  if (configuredSessions.has(ses)) return;
  configuredSessions.add(ses);

  const allowed = new Set([
    'notifications', 'media', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen',
    'display-capture', 'pointerLock', 'idle-detection', 'window-management',
  ]);
  const fromClickUp = (url) => lib.hostMatches(url || '', ['clickup.com']);
  ses.setPermissionRequestHandler((wc, permission, cb, details) => {
    cb(allowed.has(permission) && fromClickUp(details.requestingUrl || wc?.getURL()));
  });
  ses.setPermissionCheckHandler((wc, permission, origin) => allowed.has(permission) && fromClickUp(origin));

  // Screen recording for ClickUp Clips: the macOS picker where available, else the main screen.
  ses.setDisplayMediaRequestHandler((_req, cb) => {
    desktopCapturer.getSources({ types: ['screen'] })
      .then((sources) => cb(sources[0] ? { video: sources[0] } : {}))
      .catch(() => cb({}));
  }, { useSystemPicker: true });

  ses.on('will-download', (_e, item) => handleDownload(item));
}

function handleDownload(item) {
  const dir = app.getPath('downloads');
  const target = lib.uniquePath(dir, item.getFilename(), fs.existsSync);
  item.setSavePath(target);
  downloads.add(item);
  updateDownloadProgress();
  item.on('updated', updateDownloadProgress);
  item.once('done', (_e, state) => {
    downloads.delete(item);
    updateDownloadProgress();
    const name = path.basename(target);
    if (state === 'completed') {
      if (IS_MAC) app.dock?.downloadFinished(target);
      notify('Download complete', name, () => shell.showItemInFolder(target));
    } else if (state !== 'cancelled') {
      notify('Download failed', name);
    }
  });
}

function updateDownloadProgress() {
  if (!win || win.isDestroyed()) return;
  let total = 0;
  let received = 0;
  for (const d of downloads) { total += d.getTotalBytes(); received += d.getReceivedBytes(); }
  if (downloads.size === 0) win.setProgressBar(-1);
  else win.setProgressBar(total > 0 ? received / total : 2); // >1 shows indeterminate
}

function notify(title, body, onClick) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, silent: true });
  if (onClick) n.on('click', onClick);
  n.show();
}

// ---------------------------------------------------------------------------
// Workspace views

function createWorkspaceView(ws) {
  const partition = partitionFor(ws.id);
  configureSession(session.fromPartition(partition));

  const view = new WebContentsView({
    webPreferences: {
      partition,
      preload: path.join(PRELOAD, 'workspace.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
      backgroundThrottling: true,
    },
  });
  view.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#1e1f21' : '#ffffff');
  view.setVisible(false);
  const wc = view.webContents;

  wc.setWindowOpenHandler(({ url }) => {
    if (lib.isClickUpApp(url)) {
      // Task and doc links stay in this workspace instead of spawning windows.
      wc.loadURL(url);
      return { action: 'deny' };
    }
    if (lib.hostMatches(url, lib.IN_APP_HOSTS)) {
      // Sign-in popups must share the workspace's session.
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520, height: 720, autoHideMenuBar: true,
          webPreferences: { partition, sandbox: true, contextIsolation: true },
        },
      };
    }
    if (lib.isHttpUrl(url) || url.startsWith('mailto:')) shell.openExternal(url);
    return { action: 'deny' };
  });

  // Full-page navigations stay in the view (company SSO redirects can go anywhere), but
  // non-web schemes (zoom:, slack:, mailto:) are handed to the OS instead of breaking the page.
  wc.on('will-navigate', (e, url) => {
    if (lib.isHttpUrl(url) || url.startsWith('file:')) return;
    e.preventDefault();
    if (/^(mailto|tel|zoommtg|zoomus|slack|msteams|figma|notion):/i.test(url)) shell.openExternal(url);
  });

  wc.on('page-title-updated', (_e, title) => {
    unread.set(ws.id, lib.parseUnread(title));
    sendRailState();
  });

  wc.on('did-finish-load', () => {
    if (lib.isClickUpApp(wc.getURL())) loadedAt.set(ws.id, Date.now());
  });

  wc.on('dom-ready', () => {
    const z = store.get('zoom')[ws.id];
    if (Number.isFinite(z)) wc.setZoomLevel(z);
  });

  wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    // -3 is ERR_ABORTED: a navigation replaced by another one, not a real failure.
    if (!isMainFrame || code === -3 || url.startsWith('file:')) return;
    showOffline(wc, ws.id, url, desc);
  });

  wc.on('render-process-gone', (_e, details) => {
    if (details.reason === 'clean-exit') return;
    const now = Date.now();
    const recent = (crashes.get(ws.id) || []).filter((t) => now - t < 60_000);
    recent.push(now);
    crashes.set(ws.id, recent);
    if (recent.length <= 3) setTimeout(() => !wc.isDestroyed() && wc.reload(), 1000);
    else showOffline(wc, ws.id, findWs(ws.id)?.url || lib.CLICKUP_ORIGIN, 'This workspace keeps crashing.');
  });

  wc.on('unresponsive', async () => {
    if (ws.id !== activeId || !win) return;
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning', buttons: ['Reload', 'Wait'], defaultId: 0, cancelId: 1,
      message: `${findWs(ws.id)?.name || 'This workspace'} is not responding.`,
    });
    if (response === 0 && !wc.isDestroyed()) wc.reload();
  });

  wc.on('context-menu', (_e, p) => showPageContextMenu(wc, p));

  wc.loadURL(ws.url);
  win.contentView.addChildView(view);
  views.set(ws.id, view);
  return view;
}

function showOffline(wc, id, url, reason) {
  wc.loadFile(path.join(RENDERER, 'offline.html'), {
    query: { url: lib.isClickUpApp(url) ? url : (findWs(id)?.url || lib.CLICKUP_ORIGIN), reason: reason || '' },
  });
}

function destroyWorkspaceView(id) {
  const view = views.get(id);
  if (!view) return;
  try { win?.contentView.removeChildView(view); } catch {}
  try { view.webContents.close(); } catch {}
  views.delete(id);
  unread.delete(id);
}

function showPageContextMenu(wc, p) {
  const items = [];
  if (p.misspelledWord) {
    for (const s of p.dictionarySuggestions.slice(0, 5)) items.push({ label: s, click: () => wc.replaceMisspelling(s) });
    items.push({ label: 'Add to Dictionary', click: () => wc.session.addWordToSpellCheckerDictionary(p.misspelledWord) });
    items.push({ type: 'separator' });
  }
  if (p.linkURL && lib.isHttpUrl(p.linkURL)) {
    items.push({ label: 'Open Link in Browser', click: () => shell.openExternal(p.linkURL) });
    items.push({ label: 'Copy Link', click: () => clipboard.writeText(p.linkURL) });
    items.push({ type: 'separator' });
  }
  if (p.mediaType === 'image' && p.srcURL) {
    items.push({ label: 'Copy Image', click: () => wc.copyImageAt(p.x, p.y) });
    items.push({ label: 'Save Image…', click: () => wc.downloadURL(p.srcURL) });
    items.push({ type: 'separator' });
  }
  if (p.isEditable) items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle' }, { role: 'selectAll' });
  else if (p.selectionText) items.push({ role: 'copy' });
  while (items.length && items[items.length - 1].type === 'separator') items.pop();
  if (items.length) Menu.buildFromTemplate(items).popup();
}

// ---------------------------------------------------------------------------
// Layout, switching, rail

function layout() {
  if (!win || win.isDestroyed()) return;
  const { width, height } = win.getContentBounds();
  rail.setBounds({ x: 0, y: 0, width: RAIL_WIDTH, height });
  const bounds = { x: RAIL_WIDTH, y: 0, width: Math.max(0, width - RAIL_WIDTH), height };
  for (const v of views.values()) v.setBounds(bounds);
}

function activate(id) {
  if (!views.has(id)) return;
  activeId = id;
  for (const [vid, v] of views) v.setVisible(vid === id);
  if (win?.isFocused()) views.get(id).webContents.focus();
  const ws = findWs(id);
  win?.setTitle(ws ? ws.name : app.getName());
  store.set('active', id);
  buildMenus();
  sendRailState();
}

function cycle(step) {
  const list = workspaces();
  if (list.length < 2) return;
  const i = list.findIndex((w) => w.id === activeId);
  activate(list[(i + step + list.length) % list.length].id);
}

function sendRailState() {
  const state = {
    active: activeId,
    platform: process.platform,
    fullscreen: !!win?.isFullScreen(),
    workspaces: workspaces().map((w, i) => ({
      id: w.id, name: w.name, initials: w.initials, color: w.color,
      unread: unread.get(w.id) || 0, shortcut: i < 9 ? `${IS_MAC ? '⌘' : 'Ctrl+'}${i + 1}` : '',
    })),
  };
  if (rail && !rail.webContents.isDestroyed()) rail.webContents.send('state', state);
  const badge = store.get('dockBadge') ? lib.dockBadge(unread.values()) : '';
  if (IS_MAC) app.dock?.setBadge(badge);
  else app.setBadgeCount(Number(badge) || 0);
}

// Applies an edited workspace list: creates, removes and reorders views to match.
function applyWorkspaces(nextRaw, { removedClearData = true } = {}) {
  const next = lib.sanitizeWorkspaces(nextRaw);
  const nextIds = new Set(next.map((w) => w.id));
  const removed = workspaces().filter((w) => !nextIds.has(w.id)).map((w) => w.id);
  store.set('workspaces', next);

  for (const id of removed) {
    destroyWorkspaceView(id);
    if (removedClearData) session.fromPartition(partitionFor(id)).clearStorageData().catch(() => {});
    const zoom = { ...store.get('zoom') };
    delete zoom[id];
    store.set('zoom', zoom);
  }
  if (win) {
    for (const ws of next) if (!views.has(ws.id)) createWorkspaceView(ws);
    layout();
  }
  if (!nextIds.has(activeId)) activeId = null;
  if (win && next.length) activate(activeId || next[0].id);
  buildMenus();
  sendRailState();
  sendSettingsState();
  return next;
}

function addWorkspace(name) {
  const list = workspaces();
  const ws = lib.sanitizeWorkspaces([...list, { name: name || `Workspace ${list.length + 1}` }]).at(-1);
  applyWorkspaces([...list, ws]);
  activate(ws.id);
  return ws;
}

async function removeWorkspace(id, parent) {
  const ws = findWs(id);
  if (!ws) return false;
  const { response } = await dialog.showMessageBox(parent || win, {
    type: 'warning', buttons: ['Remove', 'Cancel'], defaultId: 1, cancelId: 1,
    message: `Remove “${ws.name}”?`,
    detail: 'You will be signed out and its local data will be deleted. Nothing changes in ClickUp itself.',
  });
  if (response !== 0) return false;
  applyWorkspaces(workspaces().filter((w) => w.id !== id));
  if (workspaces().length === 0) addWorkspace('ClickUp');
  return true;
}

async function signOut(id, parent) {
  const ws = findWs(id);
  if (!ws) return false;
  const { response } = await dialog.showMessageBox(parent || win, {
    type: 'question', buttons: ['Sign Out', 'Cancel'], defaultId: 0, cancelId: 1,
    message: `Sign out of “${ws.name}”?`,
    detail: 'Clears this workspace’s cookies and cached data. Other workspaces stay signed in.',
  });
  if (response !== 0) return false;
  await session.fromPartition(partitionFor(id)).clearStorageData();
  views.get(id)?.webContents.loadURL(ws.url);
  return true;
}

function showWorkspaceMenu(id) {
  const ws = findWs(id);
  const wc = views.get(id)?.webContents;
  if (!ws || !wc) return;
  Menu.buildFromTemplate([
    { label: ws.name, enabled: false },
    { type: 'separator' },
    { label: 'Reload', click: () => wc.reload() },
    { label: 'Go to Home', click: () => wc.loadURL(ws.url) },
    { label: 'Copy Current Link', click: () => clipboard.writeText(wc.getURL()) },
    { type: 'separator' },
    { label: 'Edit Workspace…', click: () => openSettings({ focus: id }) },
    { label: 'Sign Out…', click: () => signOut(id) },
    { label: 'Remove Workspace…', click: () => removeWorkspace(id) },
  ]).popup({ window: win });
}

// ---------------------------------------------------------------------------
// Menus

function setZoom(delta) {
  const wc = activeContents();
  if (!wc) return;
  const level = delta === 0 ? 0 : Math.max(-3, Math.min(4, wc.getZoomLevel() + delta));
  wc.setZoomLevel(level);
  store.set('zoom', { ...store.get('zoom'), [activeId]: level });
}

function buildMenus() {
  const list = workspaces();
  const appMenu = [
    { role: 'about' },
    { label: updateReady ? `Restart to Install ${updateReady}` : 'Check for Updates…', click: () => (updateReady ? installUpdate() : checkForUpdates(true)) },
    { type: 'separator' },
    { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => openSettings() },
  ];
  const template = [
    ...(IS_MAC ? [{
      label: app.getName(),
      submenu: [...appMenu, { type: 'separator' }, { role: 'services' }, { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }],
    }] : [{ label: 'File', submenu: [...appMenu, { type: 'separator' }, { role: 'quit' }] }]),
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => activeContents()?.reload() },
        { label: 'Force Reload', accelerator: 'CmdOrCtrl+Shift+R', click: () => activeContents()?.reloadIgnoringCache() },
        { label: 'Reload All Workspaces', accelerator: 'CmdOrCtrl+Alt+R', click: () => { for (const v of views.values()) v.webContents.reload(); } },
        { type: 'separator' },
        { label: 'Back', accelerator: IS_MAC ? 'Cmd+[' : 'Alt+Left', click: () => activeContents()?.navigationHistory.goBack() },
        { label: 'Forward', accelerator: IS_MAC ? 'Cmd+]' : 'Alt+Right', click: () => activeContents()?.navigationHistory.goForward() },
        { label: 'Go to Home', accelerator: 'CmdOrCtrl+Shift+H', click: () => activeContents()?.loadURL(findWs(activeId)?.url || lib.CLICKUP_ORIGIN) },
        { label: 'Copy Current Link', accelerator: 'CmdOrCtrl+Shift+C', click: () => activeContents() && clipboard.writeText(activeContents().getURL()) },
        { type: 'separator' },
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => setZoom(0) },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+Plus', click: () => setZoom(0.5) },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', visible: false, acceleratorWorksWhenHidden: true, click: () => setZoom(0.5) },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => setZoom(-0.5) },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { label: 'Developer Tools', accelerator: IS_MAC ? 'Alt+Cmd+I' : 'Ctrl+Shift+I', click: () => activeContents()?.toggleDevTools() },
      ],
    },
    {
      label: 'Workspace',
      submenu: [
        ...list.map((w, i) => ({
          label: w.name, type: 'radio', checked: w.id === activeId,
          accelerator: i < 9 ? `CmdOrCtrl+${i + 1}` : undefined,
          click: () => activate(w.id),
        })),
        { type: 'separator' },
        { label: 'Next Workspace', accelerator: 'Ctrl+Tab', enabled: list.length > 1, click: () => cycle(1) },
        { label: 'Previous Workspace', accelerator: 'Ctrl+Shift+Tab', enabled: list.length > 1, click: () => cycle(-1) },
        { type: 'separator' },
        { label: 'Add Workspace…', click: () => openSettings({ add: true }) },
        { label: 'Sign Out of Current Workspace…', enabled: !!activeId, click: () => signOut(activeId) },
      ],
    },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'ClickUp Help Center', click: () => shell.openExternal(HELP_URL) }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));

  if (IS_MAC) {
    app.dock?.setMenu(Menu.buildFromTemplate(list.map((w) => ({
      label: w.name, click: () => { showWindow(); activate(w.id); },
    }))));
  }
}

// ---------------------------------------------------------------------------
// Main window

function restoredBounds() {
  const saved = store.get('window').bounds;
  const areas = screen.getAllDisplays().map((d) => d.workArea);
  if (lib.boundsVisible(saved, areas)) return saved;
  const a = screen.getPrimaryDisplay().workArea;
  const width = Math.min(1440, a.width);
  const height = Math.min(920, a.height);
  return { x: a.x + Math.round((a.width - width) / 2), y: a.y + Math.round((a.height - height) / 2), width, height };
}

function createWindow() {
  win = new BaseWindow({
    ...restoredBounds(),
    minWidth: 760,
    minHeight: 480,
    show: false,
    title: app.getName(),
    backgroundColor: '#17181a',
    ...(IS_MAC ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 18 } } : { autoHideMenuBar: true }),
  });

  rail = new WebContentsView({
    webPreferences: { preload: path.join(PRELOAD, 'rail.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  rail.setBackgroundColor('#17181a');
  lockDown(rail.webContents);
  rail.webContents.loadFile(path.join(RENDERER, 'rail.html'));
  rail.webContents.on('did-finish-load', sendRailState);
  win.contentView.addChildView(rail);

  if (workspaces().length === 0) store.set('workspaces', lib.sanitizeWorkspaces([{ name: 'ClickUp' }]));
  for (const ws of workspaces()) createWorkspaceView(ws);
  layout();
  const saved = store.get('active');
  activate(findWs(saved) ? saved : workspaces()[0].id);

  if (store.get('window').maximized) win.maximize();
  win.show();

  const saveWindow = () => {
    if (!win || win.isDestroyed() || win.isFullScreen() || win.isMinimized()) return;
    store.set('window', { bounds: win.isMaximized() ? store.get('window').bounds : win.getBounds(), maximized: win.isMaximized() });
  };
  win.on('resize', layout);
  win.on('resized', saveWindow);
  win.on('moved', saveWindow);
  win.on('maximize', saveWindow);
  win.on('unmaximize', saveWindow);
  win.on('enter-full-screen', () => { layout(); sendRailState(); });
  win.on('leave-full-screen', () => { layout(); sendRailState(); });
  win.on('focus', () => activeContents()?.focus());
  win.on('close', (e) => {
    saveWindow();
    // On macOS closing the window keeps the app (and its sessions) alive, like Mail or Slack.
    if (IS_MAC && !quitting) {
      e.preventDefault();
      if (win.isFullScreen()) {
        win.once('leave-full-screen', () => win.hide());
        win.setFullScreen(false);
      } else {
        win.hide();
      }
    }
  });
  win.on('closed', () => {
    win = null;
    rail = null;
    views.clear();
    unread.clear();
  });
}

// ---------------------------------------------------------------------------
// Staying on the latest ClickUp
//
// ClickUp ships updates by deploying a new web app; a workspace picks it up when it reloads.
// Because the hub keeps running for days, reload any workspace whose page is older than
// STALE_AFTER, but only when that can't interrupt you: it's a background workspace, the window
// is hidden or minimised, or you've been away from the computer for a while.
// HUB_STALE_MS shortens the window when running from source, to test this without waiting 8h.
const STALE_AFTER = (!app.isPackaged && Number(process.env.HUB_STALE_MS)) || 8 * 60 * 60 * 1000;
const AWAY_SECONDS = 15 * 60;

function canReloadQuietly(id) {
  if (!win || !win.isVisible() || win.isMinimized()) return true;
  if (id !== activeId) return true;
  return !win.isFocused() && powerMonitor.getSystemIdleTime() >= AWAY_SECONDS;
}

function refreshStaleWorkspaces(reason) {
  const now = Date.now();
  for (const [id, view] of views) {
    const wc = view.webContents;
    const at = loadedAt.get(id);
    if (!at || now - at < STALE_AFTER || wc.isDestroyed() || wc.isLoading()) continue;
    if (!lib.isClickUpApp(wc.getURL()) || !canReloadQuietly(id)) continue;
    console.log(`Refreshing ${id} (${reason}): page is ${Math.round((now - at) / 3_600_000)}h old`);
    wc.reload();
  }
}

function setupFreshness() {
  setInterval(() => refreshStaleWorkspaces('timer'), Math.min(30 * 60 * 1000, STALE_AFTER / 2));
  // Waking from sleep is the most common time to be on an old build.
  powerMonitor.on('resume', () => setTimeout(() => refreshStaleWorkspaces('resume'), 15_000));
  powerMonitor.on('unlock-screen', () => refreshStaleWorkspaces('unlock'));
}

function showWindow() {
  if (!win) createWindow();
  else if (!win.isVisible() || win.isMinimized()) refreshStaleWorkspaces('show'); // still hidden: safe
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// Local UI pages never navigate or open windows.
function lockDown(wc) {
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.setWindowOpenHandler(({ url }) => {
    if (lib.isHttpUrl(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

// ---------------------------------------------------------------------------
// Settings window

function settingsState() {
  return {
    version: app.getVersion(),
    platform: process.platform,
    workspaces: workspaces(),
    palette: lib.PALETTE,
    launchAtLogin: !!store.get('launchAtLogin'),
    dockBadge: !!store.get('dockBadge'),
    updates: updater ? (updateReady ? `Version ${updateReady} is ready. Restart to install.` : 'Automatic updates are on.') : 'Automatic updates are not configured for this build.',
  };
}

function sendSettingsState() {
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('settings:state', settingsState());
}

function openSettings(opts = {}) {
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.show();
    settingsWin.focus();
    if (opts.add || opts.focus) settingsWin.webContents.send('settings:intent', opts);
    return;
  }
  settingsWin = new BrowserWindow({
    width: 620,
    height: 640,
    minWidth: 520,
    minHeight: 420,
    title: 'Settings',
    show: false,
    resizable: true,
    fullscreenable: false,
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#f5f5f7',
    webPreferences: { preload: path.join(PRELOAD, 'settings.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  lockDown(settingsWin.webContents);
  settingsWin.loadFile(path.join(RENDERER, 'settings.html'));
  settingsWin.once('ready-to-show', () => {
    settingsWin.show();
    if (opts.add || opts.focus) settingsWin.webContents.send('settings:intent', opts);
  });
  settingsWin.on('closed', () => {
    settingsWin = null;
    if (win && win.isVisible()) win.focus();
  });
}

// ---------------------------------------------------------------------------
// Updates (electron-updater, enabled only in packaged builds that carry a publish config)

function setupUpdater() {
  if (!app.isPackaged || !fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'))) return;
  try {
    ({ autoUpdater: updater } = require('electron-updater'));
  } catch {
    return;
  }
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.on('update-downloaded', (info) => {
    updateReady = info.version;
    buildMenus();
    sendSettingsState();
    notify(`${app.getName()} ${info.version} is ready`, 'Restart the app to install the update.', installUpdate);
  });
  updater.on('error', (err) => console.warn('Update check failed:', err?.message || err));
  const check = () => updater.checkForUpdates().catch(() => {});
  setTimeout(check, 10_000);
  setInterval(check, 4 * 60 * 60 * 1000);
}

async function checkForUpdates(interactive) {
  if (!updater) {
    if (interactive) dialog.showMessageBox({ message: 'Automatic updates are not configured for this build.' });
    return;
  }
  try {
    const result = await updater.checkForUpdates();
    const latest = result?.updateInfo?.version;
    if (interactive && (!latest || latest === app.getVersion())) {
      dialog.showMessageBox({ message: `You’re up to date.`, detail: `${app.getName()} ${app.getVersion()} is the latest version.` });
    } else if (interactive) {
      dialog.showMessageBox({ message: `Downloading version ${latest}…`, detail: 'You’ll be asked to restart when it’s ready.' });
    }
  } catch (err) {
    if (interactive) dialog.showMessageBox({ type: 'warning', message: 'Could not check for updates.', detail: String(err?.message || err) });
  }
}

function installUpdate() {
  if (!updater || !updateReady) return;
  quitting = true;
  store.flush();
  updater.quitAndInstall();
}

// ---------------------------------------------------------------------------
// IPC (every handler checks which page is talking to it)

const fromRail = (e) => rail && e.sender === rail.webContents;
const fromSettings = (e) => settingsWin && !settingsWin.isDestroyed() && e.sender === settingsWin.webContents;

ipcMain.on('rail:activate', (e, id) => { if (fromRail(e) && typeof id === 'string') activate(id); });
ipcMain.on('rail:menu', (e, id) => { if (fromRail(e) && typeof id === 'string') showWorkspaceMenu(id); });
ipcMain.on('rail:add', (e) => { if (fromRail(e)) openSettings({ add: true }); });
ipcMain.on('rail:settings', (e) => { if (fromRail(e)) openSettings(); });

ipcMain.handle('settings:get', (e) => (fromSettings(e) ? settingsState() : null));
ipcMain.handle('settings:save-workspaces', (e, list) => {
  if (!fromSettings(e) || !Array.isArray(list)) return null;
  // Removal goes through settings:remove (with confirmation), never through a save.
  const keep = new Set(list.map((w) => w && w.id));
  const missing = workspaces().filter((w) => !keep.has(w.id));
  return applyWorkspaces([...list, ...missing]);
});
ipcMain.handle('settings:add', (e) => (fromSettings(e) ? addWorkspace() : null));
ipcMain.handle('settings:remove', (e, id) => (fromSettings(e) ? removeWorkspace(id, settingsWin) : false));
ipcMain.handle('settings:sign-out', (e, id) => (fromSettings(e) ? signOut(id, settingsWin) : false));
ipcMain.handle('settings:set-pref', (e, key, value) => {
  if (!fromSettings(e)) return null;
  if (key === 'launchAtLogin') {
    store.set('launchAtLogin', !!value);
    app.setLoginItemSettings({ openAtLogin: !!value });
  } else if (key === 'dockBadge') {
    store.set('dockBadge', !!value);
    sendRailState();
  }
  return settingsState();
});
ipcMain.handle('settings:check-updates', (e) => (fromSettings(e) ? checkForUpdates(true) : null));

// A web notification was clicked in some workspace: bring that workspace forward.
ipcMain.on('ws:notification-click', (e) => {
  const id = idForContents(e.sender);
  if (!id) return;
  showWindow();
  activate(id);
});

// ---------------------------------------------------------------------------
// App lifecycle

app.whenReady().then(() => {
  store = new Store(app.getPath('userData'));
  setupFreshness();
  if (IS_MAC) app.setAboutPanelOptions({ applicationName: app.getName(), applicationVersion: app.getVersion(), credits: 'Several ClickUp accounts in one window.' });
  createWindow();
  buildMenus();
  setupUpdater();
});

app.on('second-instance', showWindow);
app.on('activate', showWindow);
app.on('before-quit', () => {
  quitting = true;
  store?.flush();
});
app.on('window-all-closed', () => {
  if (!IS_MAC) app.quit();
});

// Never let a stray webContents (e.g. a sign-in popup) gain node access or attach <webview>.
app.on('web-contents-created', (_e, wc) => {
  wc.on('will-attach-webview', (ev) => ev.preventDefault());
});
