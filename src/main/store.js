// Tiny JSON store in userData. Writes are atomic (temp file + rename) and debounced,
// so a crash mid-write can never leave a half-written config behind.
'use strict';

const fs = require('fs');
const path = require('path');
const { sanitizeWorkspaces } = require('./lib');

const DEFAULTS = {
  version: 1,
  workspaces: [],
  active: null,
  window: { bounds: null, maximized: false },
  zoom: {},
  launchAtLogin: false,
  dockBadge: true,
};

class Store {
  constructor(dir) {
    this.file = path.join(dir, 'config.json');
    this.dir = dir;
    this.timer = null;
    this.data = this.load();
  }

  load() {
    let data = null;
    try { data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch {}
    if (!data) data = this.migrateLegacy();
    data = { ...DEFAULTS, ...(data || {}) };
    data.window = { ...DEFAULTS.window, ...(data.window || {}) };
    data.zoom = data.zoom && typeof data.zoom === 'object' ? data.zoom : {};
    data.workspaces = sanitizeWorkspaces(data.workspaces);
    return data;
  }

  // Early builds kept workspaces.json + state.json; fold them into config.json.
  migrateLegacy() {
    const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8')); } catch { return null; } };
    const ws = read('workspaces.json');
    const st = read('state.json') || {};
    if (!ws) return null;
    return {
      workspaces: ws,
      active: st.active || null,
      window: { bounds: st.bounds || null, maximized: !!st.maximized },
    };
  }

  get(key) { return this.data[key]; }

  set(key, value) {
    this.data[key] = value;
    this.save();
  }

  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 250);
  }

  flush() {
    clearTimeout(this.timer);
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('Could not save config:', err);
    }
  }
}

module.exports = { Store };
