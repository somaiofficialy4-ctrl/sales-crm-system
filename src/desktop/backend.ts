import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { accessSync, constants } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import express from 'express';
import { createApp } from '../server/app';
import { openDatabase } from '../server/database/index';
import { scheduleReminderScans } from '../server/services/reminders';

import { desktopDataDirectory, privateDirectory } from './storage';
import { checkStandaloneSnapshot, prepareDesktopDatabase, recoveryArgument } from './recovery';
import type { Recovery } from './recovery';
import type { TrackDatabaseWork } from '../server/routes-operations';

export { desktopDataDirectory, privateDirectory, recoveryArgument };
export const desktopRequestHeader = 'x-crm-desktop-key';

export async function startDesktopBackend(directory: string, clientDirectory: string, recovery?: Recovery) {
  const index = resolve(clientDirectory, 'index.html');
  accessSync(index, constants.R_OK);
  privateDirectory(directory);
  const backupDirectory = privateDirectory(join(directory, 'backups'));
  const secret = randomBytes(32).toString('hex');
  const expected = Buffer.from(secret);
  const db = openDatabase(prepareDesktopDatabase(directory, backupDirectory, recovery));
  let origin: string | undefined;

  let shuttingDown = false;
  const pending = new Set<Promise<void>>();
  const trackDatabaseWork: TrackDatabaseWork = async run => {
    if (shuttingDown) throw new Error('Desktop backend is shutting down');
    const work = run();
    pending.add(work);
    try {
      await work;
    } finally {
      pending.delete(work);
    }
  };

  try {
    const app = createApp(db, {
      backupDirectory, allowOrigin: value => value === origin,
      checkBackupFile: checkStandaloneSnapshot, trackDatabaseWork
    });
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
      if (shuttingDown) {
        res.writeHead(503, { Connection: 'close' }).end();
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
        shuttingDown = true;
        closing ??= (async () => {
          stopReminders();
          const deadline = setTimeout(() => server.closeAllConnections(), 5000);
          deadline.unref();
          try {
            await new Promise<void>((resolve, reject) => {
              server.close(error => error ? reject(error) : resolve());
            });
          } finally {
            clearTimeout(deadline);
            await Promise.allSettled(pending);
            db.close();
          }
        })();
        return closing;
      }
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
