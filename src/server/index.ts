import { lstatSync } from 'node:fs';
import { createApp } from './app';
import { openDatabase } from './database/index';
import { restoreFile, verifyStagedRestore } from './services/backups';
import { scanReminders } from './services/reminders';

process.umask(0o077);

const backupDirectory = 'data/backups';
const staged = process.env.CRM_RESTORE_ID;
const path = staged ? restoreFile(backupDirectory, staged) : 'data/studio.sqlite';
if (staged) {
  if (!lstatSync(path).isFile()) {
    throw new Error('Staged restore file is invalid');
  }
  verifyStagedRestore(path, 'data/studio.sqlite');
}

const db = openDatabase(path);
const app = createApp(db, { backupDirectory });

const timer = setInterval(() => {
  try {
    const businesses = db.prepare('SELECT id FROM businesses LIMIT 2').all();
    if (businesses.length === 1) scanReminders(db, String(businesses[0].id));
  } catch {
    console.error('Local reminder scan failed');
  }
}, 60_000);
timer.unref();

const server = app.listen(3000, '127.0.0.1', () => {
  console.log('API ready: http://127.0.0.1:3000');
});

function shutdown() {
  clearInterval(timer);
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
