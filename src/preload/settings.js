'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('settings', {
  get: () => ipcRenderer.invoke('settings:get'),
  saveWorkspaces: (list) => ipcRenderer.invoke('settings:save-workspaces', list),
  add: () => ipcRenderer.invoke('settings:add'),
  remove: (id) => ipcRenderer.invoke('settings:remove', id),
  signOut: (id) => ipcRenderer.invoke('settings:sign-out', id),
  setPref: (key, value) => ipcRenderer.invoke('settings:set-pref', key, value),
  checkUpdates: () => ipcRenderer.invoke('settings:check-updates'),
  onState: (cb) => ipcRenderer.on('settings:state', (_e, s) => cb(s)),
  onIntent: (cb) => ipcRenderer.on('settings:intent', (_e, i) => cb(i)),
});
