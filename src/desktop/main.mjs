import { app, BrowserWindow, dialog, Menu, session } from 'electron';
import { URL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { desktopDataDirectory, desktopRequestHeader, privateDirectory, recoveryArgument, startDesktopBackend } from '../../dist/desktop/backend.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
let dataDirectory;
let recovery;
let starting;
let window;
let quitting = false;
let stopped = false;

function showStartupError() {
  if (!quitting) {
    dialog.showErrorBox('Sales CRM Desktop', 'Desktop startup failed. Check the build and desktop data directory. See P10-DESKTOP.md for database recovery.');
    app.exit(1);
  }
}

function isDesktopUrl(url, origin) {
  const parsed = URL.parse(url);
  return parsed?.protocol === 'http:' && parsed.origin === origin;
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
  Menu.setApplicationMenu(null);
  starting = startDesktopBackend(dataDirectory, join(root, 'dist', 'client'), recovery);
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
  window.webContents.on('will-attach-webview', event => event.preventDefault());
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
  if (process.platform !== 'win32') process.umask(0o077);
  recovery = recoveryArgument(process.argv.slice(app.isPackaged ? 1 : 2));
  dataDirectory = desktopDataDirectory(app.isPackaged ? dirname(app.getPath('exe')) : root, app.isPackaged);
  const profile = privateDirectory(join(dataDirectory, 'profile'));
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  if (!app.requestSingleInstanceLock()) {
    app.exit(recovery ? 1 : 0);
  } else {
    app.on('second-instance', () => {
      if (window?.isMinimized()) window.restore();
      window?.focus();
    });
    app.on('window-all-closed', () => app.quit());
    app.on('before-quit', quitWithBackend);
    process.on('SIGINT', () => app.quit());
    process.on('SIGTERM', () => app.quit());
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
