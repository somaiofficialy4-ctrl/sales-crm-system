# Sales CRM System Desktop

## Development startup

Use the project’s Node.js 24 toolchain and run `npm ci`. Electron is pinned to `45.7.0` in the project and lockfile. The local npm launcher can download the matching platform runtime on first use.

Run `npm run dev:desktop` to build the React client and desktop backend, then start Electron. Close the window or send SIGINT or SIGTERM to exit. Rerun the command after editing source files. Run `npm run build:desktop` to build without opening a window. Browser development still starts with `npm run dev` and uses Vite on port 5173 and Express on port 3000.

The desktop app starts with the CRM’s regular first-run administrator setup. Use synthetic accounts and records for development.

## Runtime and data

Electron’s main process serves the built React client and existing Express API on an OS-assigned IPv4 loopback port. It opens and checks SQLite before creating the window. The Electron single-instance lock is scoped to the selected profile and acquired before opening SQLite or applying recovery. A normal second launch focuses the running window. A second launch carrying a recovery flag exits with status 1, leaving the running database selected.

| Mode | Data root |
| --- | --- |
| Development | `<project>/.desktop-development/` |
| Packaged Linux | `$XDG_DATA_HOME/sales-crm-system/` when the base is absolute, otherwise `~/.local/share/sales-crm-system/` |
| Packaged Windows | `%LOCALAPPDATA%\Sales CRM System\`, with a fallback to `%USERPROFILE%\AppData\Local\Sales CRM System\` |

The data root holds `desktop.sqlite`, restored database generations, `backups/` and `profile/`. Packaged runs start with their own database. Development data stays in its existing location. Startup checks that the root, backup and profile directories are writable and rejects linked application directories. On Linux the application directories and database files must be owned by the current user with no group or other access. Windows uses the per-user local application directory and its inherited ACLs. The desktop database and SQLite sidecars must be regular files with a single link.

Closing the app stops reminder scans, stops accepting requests and lets active connections drain for up to five seconds. After that it closes remaining sockets and waits for already-started asynchronous database work, including backup publication and password hashing, before closing SQLite. Express runs inside Electron. The renderer session is in memory and starts with a fresh login on each launch.

## Restore and recovery

1. In **Settings**, verify and stage the desired backup as an administrator. Save the returned staged restore UUID.
2. Close the desktop app. In development, run `npm run dev:desktop -- --crm-restore=<UUID>`. For a packaged app, pass the same flag to its executable.
3. Sign in and confirm the restored data. Omit the flag on subsequent launches.

Activation accepts a staged UUID from the selected mode’s backup directory. It checks file type, links, permissions, schema, database integrity, foreign keys, business identity, inventory balances and the absence of sessions or separate journal files. The staged snapshot is copied to a new database generation, verified and flushed before the active selection is published through an atomic replacement of `active-database.json`. The staged snapshot and prior database remain available. An interruption before the selection is replaced leaves the prior selection active. A corrupt manifest, a missing selected database or a failed integrity check blocks startup. Normal startup also validates the current schema version, schema fingerprint, SQLite quick check and foreign keys against the application schema. Future desktop schema upgrades require an explicit migration strategy.

To switch back to the recorded previous database, close the app and run `npm run dev:desktop -- --crm-recover-previous` or pass `--crm-recover-previous` to the packaged executable. Recovery verifies the earlier database before switching and retains the displaced file. Newer records are still in the displaced database. Keep the database generations, their SQLite sidecars and `active-database.json` together. The recovery command needs a readable manifest and a valid previous generation. An interrupted operation can leave an unselected file on disk. P10B does not automatically prune database generations.

## Security

The renderer uses context isolation and the Chromium sandbox with Node integration and webviews disabled. The main process provides no preload bridge or application IPC. It denies new windows, cross-origin navigation, webview attachment and permission requests. The standard Electron application menu is removed. The renderer session sends a random per-launch header to the desktop origin. Express receives requests only when the header and Host match. CRM authentication, roles, rate limits, CSRF protection and Helmet headers continue to apply. Desktop mutations accept only the assigned desktop origin.

## P10C Linux x64 packaging

The pinned [electron-builder](https://www.electron.build/v26/docs/) development dependency builds the Linux x64 packages with `npm run package:linux`. Both `sales-crm-system_1.0.0_amd64.deb` and `Sales-CRM-System-1.0.0-x86_64.AppImage` are present under `dist/release/`. All three Linux packaged runtime smoke tests passed on native X11.

The smoke harness uses synthetic home and XDG directories and isolates each launch's process session and temporary directory. It identifies the owned Electron PID over raw Chromium CDP before initializing Playwright. The Electron main inspector checks the actual window's context-isolation preference. Shutdown checks the process session and all three loopback listeners before separately requiring exit status 0 from the launcher.

From the project root in a terminal on the native X11 desktop, run each qualification separately:

```bash
mkdir -p dist/p10c-deb dist/p10c-appimage
dpkg-deb -x dist/release/sales-crm-system_1.0.0_amd64.deb dist/p10c-deb
npm run test:packaged:linux -- 'dist/p10c-deb/opt/Sales CRM System/sales-crm-system'

npm run test:packaged:linux -- dist/release/Sales-CRM-System-1.0.0-x86_64.AppImage

(cd dist/p10c-appimage && ../release/Sales-CRM-System-1.0.0-x86_64.AppImage --appimage-extract)
npm run test:packaged:linux -- dist/p10c-appimage/squashfs-root/sales-crm-system
```

The AppImage command tests the runtime in extract-and-run mode. It requires the generated AppRun's unprivileged user-namespace probe to succeed. The final command tests the explicitly extracted Electron payload with the AppImage runtime and AppRun bypassed. Prefix a run with `DEBUG=pw:protocol` to trace the initialization commands if Playwright stalls. The revised harness waits for the CRM setup or login page before attaching Playwright. Native X11 qualification passed for all three packaged runtime modes.

## Remaining work

- Qualify Debian system-wide installation, native AppImage FUSE execution and a native Windows build, including Windows ACL inheritance and interruption durability. Verify the system print dialog and printer output.
- Implement the Windows installer and qualify signing and release updates.
- Decide whether a later development phase needs hot reload or persistent desktop login.

## P10B validation

- Typecheck, ESLint, desktop build and Git diff check passed. All 15 focused regression checks passed across the desktop and shared operations suites. They cover Linux and Windows path resolution, storage links, invalid recovery inputs, persistent restore and rollback, corruption and a disconnected request with database work still in progress. Two additional regression tests confirm that modified schemas and unsupported versions are rejected without changing the database file.
- Native Linux x64 on Electron 45.7.0 passed under Xvfb with an isolated synthetic project. The native test exercised the application menu, renderer restrictions, backend health and access restrictions, normal and recovery-mode duplicate launches, restore activation, persistence across a plain restart, and previous-generation recovery. The process exited cleanly and the loopback port refused connections after each launch.
- An issued invoice rendered in Electron and produced a PDF through Chromium’s native print engine. The existing Reports link completed a native CSV download, and the file contained the expected quoted headers. The system print dialog, physical printers and packaged builds remain unverified.
- The browser database and existing desktop development records were not accessed. No full browser or application regression suite was run for P10B.

## P10A validation

Native validation passed on Linux x64 under Xvfb using the project-local [Electron 45.7.0 stable release](https://releases.electronjs.org/release/v45.7.0) and a fresh synthetic project fixture.

| Check | Result |
| --- | --- |
| Native window | Visible setup screen with the Create Admin button rendered. |
| Backend readiness | The renderer received `status: ok` from `/api/health` on an OS-assigned loopback port. A request outside the Electron session received HTTP 403. |
| Renderer security | Context isolation and sandbox were enabled. Node integration and preload were absent, and the page had no `require` or `process` globals. Popups, off-origin navigation and geolocation were denied. |
| Database isolation | The desktop fixture created and migrated its own SQLite database to V9. Its synthetic browser database sentinel and the real browser database and sidecar filesystem metadata stayed unchanged. Real database contents were never opened. |
| Graceful shutdown | Closing the window returned exit code 0. The Electron main PID was gone and the loopback health port refused connections. |

The first runtime download stalled. The official Linux archive passed the release SHA-256 check and was provisioned through Electron’s installer using a temporary loopback mirror. The native smoke passed again with the standard local launcher and no runtime override.

The desktop build and all three focused desktop integration tests passed. The previously recorded full run remains 250 automated tests and 140 browser checks. This native validation run exercised only the desktop tests.


## P10C final Linux validation

- Linux x64 DEB and AppImage version 1.0.0 built successfully.
- Native X11 extracted Debian runtime: PASS.
- Native X11 AppImage extract-and-run runtime: PASS.
- Native X11 extracted AppImage executable: PASS.
- All three runs passed administrator setup, authenticated login after restart, isolated SQLite, single-instance protection, context isolation, renderer sandbox, backend health and clean shutdown.
- Process cleanup and launcher exit status 0 verified.
- Playwright startup timing issue resolved in the qualification runs by waiting for application page readiness before attachment.
- Standalone process lifecycle regressions: 2/2 PASS.
- Previously completed Vitest suite: 257/257 PASS.
- Final syntax, typecheck, ESLint and Git diff checks passed.
- No production security settings weakened.
- Debian system-wide installation and native AppImage FUSE execution remain pending for P10E.
- Windows installer implementation remains pending for P10D.

### Final Linux artifact SHA256

- sales-crm-system_1.0.0_amd64.deb:
  `b1dd8eb7434c12bc1149115679c89f8be0b9b59373f8aa6af8323a7d6ebc4196`
- Sales-CRM-System-1.0.0-x86_64.AppImage:
  `ef30f110a76c506c07fa6478ce1a4c2f089d1ba4b1a634b3cbb35f22f6bc7413`

Additional spending: USD 0.00.
