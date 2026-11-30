// Runs in every ClickUp view (sandboxed, isolated world). Wraps the page's Notification so
// clicking a notification brings the hub to the workspace it came from.
'use strict';
const { ipcRenderer, webFrame } = require('electron');

const TOKEN = '__hubForClickUpNotificationClick__';

window.addEventListener('message', (e) => {
  if (e.data === TOKEN) ipcRenderer.send('ws:notification-click');
});

webFrame.executeJavaScript(`(() => {
  const Native = window.Notification;
  if (!Native || Native.__hubPatched) return;
  class HubNotification extends Native {
    constructor(title, options) {
      super(title, options);
      this.addEventListener('click', () => window.postMessage(${JSON.stringify(TOKEN)}, location.origin));
    }
  }
  Object.defineProperty(HubNotification, '__hubPatched', { value: true });
  Object.defineProperty(HubNotification, 'permission', { get: () => Native.permission });
  HubNotification.requestPermission = (...a) => Native.requestPermission(...a);
  window.Notification = HubNotification;
})();`).catch(() => {});
