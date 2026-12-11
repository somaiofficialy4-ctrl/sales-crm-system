import {
  readFileSync,
  writeFileSync,
  copyFileSync,
  chmodSync,
  mkdtempSync,
  mkdirSync,
  existsSync,
  rmSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { describe, expect, it } from 'vitest';

const root = new URL('../../', import.meta.url);

function readJson(path: string) {
  return JSON.parse(
    readFileSync(new URL(path, root), 'utf8')
  );
}

const manifest = readJson('package.json');
const linux = readJson('packaging/linux.json');
const appimage = readJson('packaging/appimage.json');

describe('Linux packaging configuration', () => {
  it('keeps Debian and AppImage targets separate', () => {
    expect(linux.linux.target).toEqual(['deb']);
    expect(linux.appImage).toBeUndefined();
    expect(appimage.linux.target).toEqual(['AppImage']);
    expect(appimage.directories.output)
      .not.toBe(linux.directories.output);
  });

  it('uses the secure AppImage launcher hook', () => {
    expect(appimage.appImage.executableArgs).toEqual([]);
    expect(appimage.afterPack)
      .toBe('packaging/appimage-after-pack.mjs');
    expect(appimage.publish).toBeNull();
    expect(appimage.electronVersion)
      .toBe(manifest.devDependencies.electron);
    expect(appimage.files).toEqual(linux.files);
  });

  it('routes standard packaging through secure configurations', () => {
    expect(manifest.scripts['package:linux'])
      .toBe('node packaging/package-linux.mjs');

    expect(manifest.scripts['package:deb']).toContain(
      '--config packaging/linux.json --linux deb --x64 --publish never'
    );

    expect(manifest.scripts['package:appimage']).toContain(
      '--config packaging/appimage.json --linux AppImage --x64 --publish never'
    );
  });
});

const canRunLauncher =
  process.platform === 'linux' &&
  typeof process.getuid === 'function' &&
  process.getuid() !== 0;

describe.skipIf(!canRunLauncher)('Secure AppRun launcher', () => {
  function launch(
    args: string[] = [],
    options: {
      namespaceFailure?: boolean;
      missingUnshare?: boolean;
      missingBinary?: boolean;
      disableSandbox?: boolean;
    } = {}
  ) {
    const fixture = mkdtempSync(
      join(tmpdir(), 'crm-apprun-test-')
    );

    try {
      const tools = join(fixture, 'tools');
      const app = join(fixture, 'AppDir');
      const marker = join(fixture, 'launched');

      mkdirSync(tools);
      mkdirSync(app);

      const launcher = join(app, 'AppRun');
      const binary = join(app, 'sales-crm-system');

      copyFileSync(
        new URL('packaging/AppRun', root),
        launcher
      );
      chmodSync(launcher, 0o755);

      if (!options.missingBinary) {
        writeFileSync(
          binary,
          '#!/bin/bash\nprintf "%s\\n" "$@" > "$CRM_TEST_MARKER"\n',
          { mode: 0o755 }
        );
      }

      writeFileSync(
        join(tools, 'unshare'),
        `#!/bin/bash\nexit ${options.namespaceFailure ? 1 : 0}\n`,
        { mode: 0o755 }
      );

      const result = spawnSync(
        '/bin/bash',
        [launcher, ...args],
        {
          encoding: 'utf8',
          timeout: 5000,
          env: {
            PATH: options.missingUnshare
              ? join(fixture, 'empty')
              : `${tools}:/usr/bin:/bin`,
            CRM_TEST_MARKER: marker,
            ELECTRON_DISABLE_SANDBOX:
              options.disableSandbox ? '1' : '',
          },
        }
      );

      return {
        status: result.status,
        error: result.stderr,
        launched: existsSync(marker),
        arguments: existsSync(marker)
          ? readFileSync(marker, 'utf8')
          : '',
      };
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  }

  const unsafeFlags = [
    '--no-sandbox',
    '--no-sandbox=true',
    '-no-sandbox',
    '--disable-sandbox',
    '--disable-sandbox=true',
    '-disable-sandbox',
    '--disable-setuid-sandbox',
    '--disable-setuid-sandbox=true',
    '-disable-setuid-sandbox',
    '--disable-namespace-sandbox',
    '--disable-seccomp-filter-sandbox',
    '--disable-gpu-sandbox',
  ];

  it.each(unsafeFlags)('rejects %s', (flag) => {
    const result = launch([flag]);

    expect(result.status).toBe(1);
    expect(result.error)
      .toContain('Unsafe sandbox argument rejected.');
    expect(result.launched).toBe(false);
  });

  it('rejects sandbox-disabling environment variables', () => {
    const result = launch([], { disableSandbox: true });

    expect(result.status).toBe(1);
    expect(result.error)
      .toContain('Unsafe sandbox environment rejected.');
    expect(result.launched).toBe(false);
  });

  it('fails closed when user namespaces are unavailable', () => {
    const result = launch([], { namespaceFailure: true });

    expect(result.status).toBe(1);
    expect(result.error)
      .toContain('User namespaces unavailable.');
    expect(result.launched).toBe(false);
  });

  it('fails closed when unshare is missing', () => {
    const result = launch([], { missingUnshare: true });

    expect(result.status).toBe(1);
    expect(result.error)
      .toContain('The unshare utility is required.');
    expect(result.launched).toBe(false);
  });

  it('rejects a missing application executable', () => {
    const result = launch([], { missingBinary: true });

    expect(result.status).toBe(1);
    expect(result.error)
      .toContain('Application executable missing.');
    expect(result.launched).toBe(false);
  });

  it('preserves ordinary arguments and spaces', () => {
    const result = launch([
      '--example',
      'argument with spaces',
    ]);

    expect(result.status).toBe(0);
    expect(result.launched).toBe(true);
    expect(result.arguments)
      .toBe('--example\nargument with spaces\n');
  });
});
