'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hub', {
  onState: (cb) => ipcRenderer.on('state', (_e, s) => cb(s)),
  activate: (id) => ipcRenderer.send('rail:activate', id),
  menu: (id) => ipcRenderer.send('rail:menu', id),
  add: () => ipcRenderer.send('rail:add'),
  settings: () => ipcRenderer.send('rail:settings'),
});
