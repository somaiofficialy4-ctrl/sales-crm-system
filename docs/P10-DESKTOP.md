# P10A Electron Desktop Foundation

## Development startup

Use the project’s Node.js 24 toolchain and run `npm ci`. Electron is pinned to `45.7.0` in the project and lockfile. The local npm launcher can download the matching platform runtime on first use.

Run `npm run dev:desktop` to build the React client and desktop backend, then start Electron. Close the window or send SIGINT or SIGTERM to exit. Rerun the command after editing source files. Run `npm run build:desktop` to build without opening a window. Browser development still starts with `npm run dev` and uses Vite on port 5173 and Express on port 3000.

The desktop app starts with the CRM’s regular first-run administrator setup. Use synthetic accounts and records for development.

## Runtime and data

Electron’s main process runs the existing Express API, SQLite migrations and reminder scheduler. It serves the Vite output and API on a single origin. The operating system selects an available port on IPv4 loopback, and the window loads only after the database opens and the server confirms it is listening. A second launch focuses the existing window. On quit, the app stops reminder scans, closes the listener, gives active requests up to five seconds to drain, and closes SQLite. Express runs in the main process, so it has no separate process to orphan.

Desktop SQLite data, backups and the Electron profile live in the ignored `.desktop-development/` directory. The database is `.desktop-development/desktop.sqlite`. Desktop startup uses this explicit path and rejects symbolic and hard links for the database and its sidecars. The browser’s `data/studio.sqlite` and its staged restore configuration are outside the desktop startup path. The dedicated Electron session keeps browser cookies out of desktop development and requires a fresh login after each launch.

## Security

The renderer uses context isolation and the Chromium sandbox with Node integration and webviews disabled. The main process provides no preload bridge or application IPC. It denies new windows, cross-origin navigation and permission requests. The renderer session sends a random per-launch header to the desktop origin. Express receives requests only when the header and Host match. CRM authentication, roles, rate limits, CSRF protection and Helmet headers continue to apply. Desktop mutations accept only the assigned desktop origin.

## Remaining work

- Qualify native startup, renderer navigation and shutdown on macOS and Windows, and verify native printing.
- Define packaged application data paths, installers, signing and release updates.
- Qualify desktop backup restore activation and recovery. The Settings workflow can stage a restore in the desktop backup directory. P10A has no desktop activation flow.
- Decide whether a later development phase needs hot reload or persistent desktop login.

## Validation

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
