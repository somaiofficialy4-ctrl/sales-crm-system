import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { describe, expect, it } from 'vitest';

describe.skipIf(process.platform !== 'linux')(
  'Linux packaging command',
  () => {
    function invoke(args: string[] = [], fail = '') {
      const root = mkdtempSync(
        join(tmpdir(), 'crm-package-command-')
      );

      try {
        const packaging = join(root, 'packaging');
        const bin = join(root, 'node_modules', '.bin');
        const tools = join(root, 'tools');
        const log = join(root, 'commands.log');

        mkdirSync(packaging);
        mkdirSync(bin, { recursive: true });
        mkdirSync(tools);

        copyFileSync(
          new URL(
            '../../packaging/package-linux.mjs',
            import.meta.url
          ),
          join(packaging, 'package-linux.mjs')
        );

        const stub = `#!/bin/bash
printf '%s' "\${0##*/}" >> "$CRM_TEST_LOG"
printf '|%s' "$@" >> "$CRM_TEST_LOG"
printf '\\n' >> "$CRM_TEST_LOG"
if [[ "$CRM_TEST_FAIL" == "\${0##*/}" ]]; then
  exit 7
fi
exit 0
`;

        writeFileSync(join(tools, 'npm'), stub, {
          mode: 0o755,
        });

        writeFileSync(
          join(bin, 'electron-builder'),
          stub,
          { mode: 0o755 }
        );

        writeFileSync(log, '');

        const result = spawnSync(
          process.execPath,
          [join(packaging, 'package-linux.mjs'), ...args],
          {
            encoding: 'utf8',
            timeout: 5000,
            env: {
              ...process.env,
              PATH: `${tools}:${process.env.PATH}`,
              CRM_TEST_LOG: log,
              CRM_TEST_FAIL: fail,
            },
          }
        );

        return {
          status: result.status,
          commands: readFileSync(log, 'utf8')
            .trim().split('\n').filter(Boolean),
        };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }

    it('builds once and runs both targets sequentially', () => {
      const result = invoke();

      expect(result.status).toBe(0);
      expect(result.commands).toEqual([
        'npm|run|build:desktop',
        'electron-builder|--config|packaging/linux.json|--linux|deb|--x64|--publish|never',
        'electron-builder|--config|packaging/appimage.json|--linux|AppImage|--x64|--publish|never',
      ]);
    });

    it('forwards the local Electron path to both targets', () => {
      const arg = '--config.electronDist=/tmp/Electron With Spaces';
      const result = invoke([arg]);

      expect(result.status).toBe(0);
      expect(result.commands).toHaveLength(3);
      expect(result.commands[1]).toContain(`|${arg}`);
      expect(result.commands[2]).toContain(`|${arg}`);
    });

    it.each([
      '--publish=always',
      '--config.directories.output=dist/shared',
      '--config.appImage.executableArgs=--no-sandbox',
      '--config.electronDist=',
    ])('rejects unsupported argument %s', arg => {
      const result = invoke([arg]);

      expect(result.status).toBe(1);
      expect(result.commands).toEqual([]);
    });

    it('stops when the production build fails', () => {
      const result = invoke([], 'npm');

      expect(result.status).toBe(7);
      expect(result.commands).toHaveLength(1);
    });

    it('stops when the first packaging target fails', () => {
      const result = invoke([], 'electron-builder');

      expect(result.status).toBe(7);
      expect(result.commands).toHaveLength(2);
    });
  }
);
