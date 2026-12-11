import { randomUUID } from 'node:crypto';
import { closeSync, constants, copyFileSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { openDatabase } from '../server/database/index';
import { restoreFile, verifyDatabaseSnapshot, verifyStagedRestore } from '../server/services/backups';
import { privateFile } from './storage';

const original = 'desktop.sqlite';
const name = z.string().regex(/^(?:desktop|active-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.sqlite$/);
const manifestSchema = z.object({ active: name, previous: name }).strict()
  .refine(value => value.active !== value.previous);
type Manifest = z.infer<typeof manifestSchema>;

export type Recovery = { staged: string } | { previous: true };

export function recoveryArgument(args: string[]): Recovery | undefined {
  const commands = args.filter(arg => arg.startsWith('--crm-restore') || arg.startsWith('--crm-recover'));
  if (!commands.length) return undefined;
  if (commands.length !== 1) throw new Error('Specify one desktop recovery action');
  const [command] = commands;
  if (command === '--crm-recover-previous') return { previous: true };
  const staged = command.startsWith('--crm-restore=') && command.slice('--crm-restore='.length);
  if (!staged || !z.uuidv4().safeParse(staged).success) throw new Error('Invalid desktop recovery action');
  return { staged };
}

const sidecars = ['-wal', '-shm', '-journal'];
export function checkStandaloneSnapshot(path: string) {
  privateFile(path);
  for (const suffix of sidecars) {
    if (privateFile(path + suffix, false)) throw new Error('Restore snapshot must be standalone');
  }
}

function checkDatabase(path: string, required: boolean) {
  const exists = privateFile(path, required);
  for (const suffix of sidecars) {
    if (privateFile(path + suffix, false) && !exists) throw new Error('Desktop database is missing but has sidecars');
  }
  return exists;
}

function syncPath(path: string, mode: 'r' | 'r+') {
  const fd = openSync(path, mode);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function syncDirectory(directory: string) {
  if (process.platform !== 'win32') syncPath(directory, 'r');
}

function publishManifest(directory: string, manifest: string, value: Manifest) {
  const temporary = join(directory, '.active-' + randomUUID());
  try {
    writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx', flush: true });
    renameSync(temporary, manifest);
  } finally {
    if (privateFile(temporary, false)) unlinkSync(temporary);
  }
  syncDirectory(directory);
}

export function prepareDesktopDatabase(directory: string, backups: string, recovery?: Recovery) {
  const manifest = join(directory, 'active-database.json');
  const state = privateFile(manifest, false)
    ? manifestSchema.parse(JSON.parse(readFileSync(manifest, 'utf8'))) : undefined;
  const active = join(directory, state?.active ?? original);
  if (recovery && 'previous' in recovery) {
    if (!state) throw new Error('No previous desktop database is recorded');
    const previous = join(directory, state.previous);
    checkDatabase(previous, true);
    const schema = openDatabase(':memory:');
    try {
      verifyDatabaseSnapshot(previous, schema);
    } finally {
      schema.close();
    }
    publishManifest(directory, manifest, { active: state.previous, previous: state.active });
    return previous;
  }

  const exists = checkDatabase(active, Boolean(state || recovery));
  if (recovery) {
    const staged = restoreFile(backups, recovery.staged);
    checkStandaloneSnapshot(staged);
    const next = 'active-' + randomUUID() + '.sqlite';
    const destination = join(directory, next);
    copyFileSync(staged, destination, constants.COPYFILE_EXCL);
    try {
      checkStandaloneSnapshot(destination);
      verifyStagedRestore(destination, active, { requireNoSessions: true });
      syncPath(destination, 'r+');
    } catch (error) {
      unlinkSync(destination);
      throw error;
    }
    syncDirectory(directory);
    publishManifest(directory, manifest, { active: next, previous: state?.active ?? original });
    return destination;
  }
  if (!exists) {
    const temporary = join(directory, '.initial-' + randomUUID());
    closeSync(openSync(temporary, 'wx', 0o600));
    try {
      openDatabase(temporary).close();
      syncPath(temporary, 'r+');
      renameSync(temporary, active);
      syncDirectory(directory);
    } finally {
      if (privateFile(temporary, false)) unlinkSync(temporary);
    }
  } else {
    const db = new DatabaseSync(active, { readOnly: true });
    try {
      db.exec('PRAGMA trusted_schema = OFF');
      const schema = openDatabase(':memory:');
      try {
        const version = db.prepare('PRAGMA user_version').get()?.user_version;
        const expectedVersion = schema.prepare('PRAGMA user_version').get()?.user_version;
        if (version !== expectedVersion) {
          throw new Error('Unsupported active desktop database schema version');
        }

        const fingerprint = (database: DatabaseSync) => JSON.stringify(database.prepare(`
          SELECT type, name, tbl_name, sql FROM sqlite_schema
          WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name
        `).all());

        if (fingerprint(db) !== fingerprint(schema)) {
          throw new Error('Active desktop database schema does not match');
        }

        const result = db.prepare('PRAGMA quick_check').all();
        if (result.length !== 1 || result[0].quick_check !== 'ok' ||
            db.prepare('PRAGMA foreign_key_check').all().length) {
          throw new Error('Active desktop database failed integrity check');
        }
      } finally {
        schema.close();
      }
    } finally {
      db.close();
    }
  }
  return active;
}
