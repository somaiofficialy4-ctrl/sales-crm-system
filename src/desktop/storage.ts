import { constants, accessSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { isAbsolute, join, relative, sep, posix, win32 } from 'node:path';
import { homedir } from 'node:os';

const owner = process.getuid?.();

function isPrivate(stat: Stats) {
  return process.platform === 'win32' ||
    (stat.uid === owner && (stat.mode & 0o077) === 0);
}

export function privateDirectory(path: string) {
  mkdirSync(path, { mode: 0o700, recursive: true });
  const stat = lstatSync(path);
  if (!stat.isDirectory() || !isPrivate(stat)) throw new Error('Desktop data requires a private directory');
  accessSync(path, constants.R_OK | constants.W_OK | constants.X_OK);
  return path;
}

export function privateFile(path: string, required = true) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat && !required) return false;
  if (!stat?.isFile() || stat.nlink !== 1 || !isPrivate(stat)) {
    throw new Error('Desktop database and sidecars must be private, unlinked regular files');
  }
  return true;
}

export function packagedDataPath(platform: NodeJS.Platform, home: string, env: NodeJS.ProcessEnv) {
  if (platform === 'linux') {
    const base = env.XDG_DATA_HOME && posix.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : posix.join(home, '.local', 'share');
    return posix.join(base, 'sales-crm-system');
  }
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA;
    const base = local && /^[a-z]:[\\/]/i.test(local) ? local : win32.join(home, 'AppData', 'Local');
    return win32.join(base, 'Sales CRM System');
  }
  throw new Error('Packaged desktop storage is supported on Linux and Windows');
}

function inside(path: string, parent: string) {
  const difference = relative(parent, path);
  return !isAbsolute(difference) && difference !== '..' && !difference.startsWith('..' + sep);
}

export function desktopDataDirectory(projectRoot: string, packaged = false) {
  if (!packaged) return privateDirectory(join(realpathSync(projectRoot), '.desktop-development'));

  const path = packagedDataPath(process.platform, homedir(), process.env);
  const base = join(path, '..');
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const candidate = join(realpathSync(base), relative(base, path));
  const installation = realpathSync(projectRoot);
  if (inside(candidate, installation) || inside(installation, candidate)) {
    throw new Error('Packaged desktop storage overlaps the installation');
  }
  return privateDirectory(candidate);
}
