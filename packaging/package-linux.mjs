import { spawnSync } from 'node:child_process';
import process from 'node:process';
import console from 'node:console';
import path from 'node:path';
import { fileURLToPath, URL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const extra = process.argv.slice(2);

// Only allow a shared local Electron distribution override.
// Target, output, publishing and security configuration remain fixed.
if (
  extra.length > 1 ||
  extra.some(arg =>
    !arg.startsWith('--config.electronDist=') ||
    arg === '--config.electronDist='
  )
) {
  console.error(
    'Only --config.electronDist=<path> is supported. ' +
    'Use package:deb or package:appimage for target-specific options.'
  );
  process.exit(1);
}

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    shell: false,
  });

  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

const builder = path.join(
  root, 'node_modules', '.bin', 'electron-builder'
);

run('npm', ['run', 'build:desktop']);

run(builder, [
  '--config', 'packaging/linux.json',
  '--linux', 'deb',
  '--x64', '--publish', 'never',
  ...extra,
]);

run(builder, [
  '--config', 'packaging/appimage.json',
  '--linux', 'AppImage',
  '--x64', '--publish', 'never',
  ...extra,
]);
