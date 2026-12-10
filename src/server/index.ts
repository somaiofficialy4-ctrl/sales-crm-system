import { lstatSync } from 'node:fs';
import { createApp } from './app';
import { openDatabase } from './database/index';
import { restoreFile, verifyStagedRestore } from './services/backups';
import { scheduleReminderScans } from './services/reminders';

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

const stopReminders = scheduleReminderScans(db);

const server = app.listen(3000, '127.0.0.1', () => {
  console.log('API ready: http://127.0.0.1:3000');
});

function shutdown() {
  stopReminders();
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
