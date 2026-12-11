import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

function readProjectFile(path: string) {
  return readFileSync(new URL(path, new URL('../../', import.meta.url)));
}

const manifest = JSON.parse(readProjectFile('package.json').toString('utf8'));
const linux = JSON.parse(readProjectFile('packaging/linux.json').toString('utf8'));
const windows = JSON.parse(readProjectFile('packaging/windows.json').toString('utf8'));

describe('Windows installer configuration', () => {
  it('builds an x64 NSIS artifact with the pinned toolchain in a separate output directory', () => {
    expect(manifest.devDependencies['electron-builder']).toBe('26.15.3');
    expect(windows.electronVersion).toBe(manifest.devDependencies.electron);
    expect(windows.appId).toBe(linux.appId);
    expect(windows.win.target).toEqual([{ target: 'nsis', arch: ['x64'] }]);
    expect(windows.directories.output).toBe('dist/release-windows');
    const artifactName = windows.nsis.artifactName
      .replace('${version}', manifest.version)
      .replace('${arch}', 'x64')
      .replace('${ext}', 'exe');
    expect(artifactName).toBe(`Sales-CRM-System-Setup-${manifest.version}-x64.exe`);
    expect(manifest.scripts['package:windows']).toContain('--config packaging/windows.json --win nsis --x64 --publish never');
  });

  it('installs per user with shortcuts and preserves app data on uninstall', () => {
    expect(windows.nsis).toMatchObject({
      oneClick: true,
      perMachine: false,
      packElevateHelper: false,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      shortcutName: 'Sales CRM System',
      uninstallDisplayName: 'Sales CRM System',
      deleteAppDataOnUninstall: false
    });
    expect(windows.nsis.script).toBeUndefined();
    expect(windows.nsis.include).toBeUndefined();
    expect(windows.asar).toBe(true);
    expect(windows.publish).toBeNull();
    expect(windows.files).toEqual(linux.files);
  });

  it('uses a multi-resolution 32-bit Windows icon for the executable and installer', () => {
    const iconPath = 'packaging/icon.ico';
    expect(windows.win.icon).toBe(iconPath);
    expect(windows.nsis.installerIcon).toBe(iconPath);
    expect(windows.nsis.uninstallerIcon).toBe(iconPath);

    const icon = readProjectFile(iconPath);
    expect(icon.readUInt16LE(0)).toBe(0);
    expect(icon.readUInt16LE(2)).toBe(1);
    const count = icon.readUInt16LE(4);
    const sizes = new Set<number>();
    for (let index = 0; index < count; index++) {
      const entry = 6 + 16 * index;
      const width = icon.readUInt8(entry) || 256;
      expect(icon.readUInt8(entry + 1) || 256).toBe(width);
      expect(icon.readUInt16LE(entry + 6)).toBe(32);
      const bytes = icon.readUInt32LE(entry + 8);
      const offset = icon.readUInt32LE(entry + 12);
      expect(bytes).toBeGreaterThan(0);
      expect(offset).toBeGreaterThanOrEqual(6 + 16 * count);
      expect(offset + bytes).toBeLessThanOrEqual(icon.length);
      sizes.add(width);
    }
    expect(sizes).toEqual(new Set([16, 24, 32, 48, 64, 128, 256]));
  });
});
