import { app, BrowserWindow, dialog, session } from 'electron';
import { URL, fileURLToPath } from 'node:url';
import { join } from 'node:path';
import process from 'node:process';
import { desktopProfileDirectory, desktopRequestHeader, startDesktopBackend } from '../../dist/desktop/backend.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
let starting;
let window;
let quitting = false;
let stopped = false;

function showStartupError() {
  if (!quitting) {
    dialog.showErrorBox('Sales CRM Desktop', 'Desktop startup failed. Check the build and desktop data directory.');
    app.exit(1);
  }
}

function isDesktopUrl(url, origin) {
  const parsed = new URL(url);
  return parsed.protocol === 'http:' && parsed.origin === origin;
}

function configureSession(origin, secret) {
  const isolated = session.fromPartition('crm-desktop');
  const allowed = url => isDesktopUrl(url, origin);
  isolated.setPermissionCheckHandler(() => false);
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  isolated.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !allowed(details.url) }));
  isolated.webRequest.onBeforeSendHeaders((details, callback) => {
    if (!allowed(details.url)) {
      callback({ cancel: true });
      return;
    }
    callback({ requestHeaders: { ...details.requestHeaders, [desktopRequestHeader]: secret } });
  });
  return isolated;
}

async function openDesktop() {
  starting = startDesktopBackend(root, join(root, 'dist', 'client'));
  const { origin, secret } = await starting;
  if (quitting) return;

  window = new BrowserWindow({
    width: 1280,
    height: 840,
    show: false,
    webPreferences: {
      session: configureSession(origin, secret),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      devTools: false
    }
  });

  const denyOutside = event => {
    if (!isDesktopUrl(event.url, origin)) event.preventDefault();
  };
  window.webContents.on('will-frame-navigate', denyOutside);
  window.webContents.on('will-redirect', denyOutside);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.once('ready-to-show', () => window?.show());
  window.on('closed', () => { window = undefined; });
  await window.loadURL(origin);
}

function quitWithBackend(event) {
  if (stopped) return;
  event.preventDefault();
  if (quitting) return;
  quitting = true;
  void (async () => {
    try {
      const backend = await starting?.catch(() => undefined);
      await backend?.close();
      stopped = true;
      app.quit();
    } catch {
      app.exit(1);
    }
  })();
}

try {
  process.umask(0o077);
  const profile = desktopProfileDirectory(root);
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  if (!app.requestSingleInstanceLock()) {
    app.quit();
  } else {
    app.on('second-instance', () => {
      if (window?.isMinimized()) window.restore();
      window?.focus();
    });
    app.on('window-all-closed', () => app.quit());
    app.on('before-quit', quitWithBackend);
    process.once('SIGINT', () => app.quit());
    process.once('SIGTERM', () => app.quit());
    app.whenReady().then(() => {
      if (!quitting) return openDesktop();
    }).catch(async () => {
      const backend = await starting?.catch(() => undefined);
      await backend?.close().catch(() => undefined);
      showStartupError();
    });
  }
} catch {
  showStartupError();
}
