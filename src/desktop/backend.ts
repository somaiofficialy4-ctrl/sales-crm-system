import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { accessSync, constants, lstatSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import express from 'express';
import { createApp } from '../server/app';
import { openDatabase } from '../server/database/index';
import { scheduleReminderScans } from '../server/services/reminders';

export const desktopRequestHeader = 'x-crm-desktop-key';

function privateDirectory(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  if (!stat.isDirectory() || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) {
    throw new Error('Desktop data requires a private directory');
  }
  return path;
}

export function desktopDataDirectory(projectRoot: string) {
  return privateDirectory(join(projectRoot, '.desktop-development'));
}

export function desktopProfileDirectory(projectRoot: string) {
  return privateDirectory(join(desktopDataDirectory(projectRoot), 'profile'));
}

function databasePath(directory: string) {
  const path = join(directory, 'desktop.sqlite');
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const stat = lstatSync(path + suffix, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) {
      throw new Error('Desktop database and sidecars must be regular, unlinked files');
    }
  }
  return path;
}

export async function startDesktopBackend(projectRoot: string, clientDirectory: string) {
  const index = resolve(clientDirectory, 'index.html');
  accessSync(index, constants.R_OK);
  const directory = desktopDataDirectory(projectRoot);
  const backupDirectory = privateDirectory(join(directory, 'backups'));
  const secret = randomBytes(32).toString('hex');
  const expected = Buffer.from(secret);
  const db = openDatabase(databasePath(directory));
  let origin: string | undefined;

  try {
    const app = createApp(db, { backupDirectory, allowOrigin: value => value === origin });
    app.use(express.static(clientDirectory, { index: false, redirect: false }));
    app.get('/{*path}', (req, res, next) => {
      if (!req.get('accept')?.includes('text/html')) {
        next();
        return;
      }
      res.sendFile(index);
    });

    const server = createServer((req, res) => {
      const key = req.headers[desktopRequestHeader];
      if (!origin || req.headers.host !== origin.slice('http://'.length) ||
          typeof key !== 'string' || Buffer.byteLength(key) !== expected.length ||
          !timingSafeEqual(Buffer.from(key), expected)) {
        res.writeHead(403).end();
        return;
      }
      app(req, res);
    });

    const listening = once(server, 'listening');
    server.listen(0, '127.0.0.1');
    await listening;
    const address = server.address();
    if (!address || typeof address === 'string') {
      server.close();
      throw new Error('Desktop server has no TCP address');
    }
    origin = `http://127.0.0.1:${address.port}`;
    const stopReminders = scheduleReminderScans(db);

    let closing: Promise<void> | undefined;
    return {
      origin,
      secret,
      close() {
        closing ??= new Promise<void>((resolve, reject) => {
          stopReminders();
          const deadline = setTimeout(() => server.closeAllConnections(), 5000);
          deadline.unref();
          server.close(error => {
            clearTimeout(deadline);
            try {
              db.close();
              if (error) reject(error);
              else resolve();
            } catch (closeError) {
              reject(closeError);
            }
          });
        });
        return closing;
      }
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
