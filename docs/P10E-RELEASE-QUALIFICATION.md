# P10E final desktop release qualification

Date: 2026-12-11.
Version: 1.0.0.
Baseline: e12e15d.
Host: Kali Linux x86-64.

Available-host qualification completed.
Publication remains pending.

## Validation results

| Check | Result |
|---|---|
| Vitest | 288/288 across 24 files |
| Browser E2E | 140/140 |
| Process lifecycle | 2/2 |
| Combined validation | 430/430 |
| Packaging regressions | 31/31, included in Vitest |
| Linux runtime modes | 4/4 |
| Linux startup cycles | 16/16 |
| Final artifact checksums | 4/4 |
| Packaged source/build files | 27/27 |
| ASAR entries inspected | 8951 |
| Windows embedded payload | Static inspection PASS |
| Typecheck | PASS |
| ESLint | PASS |
| Production build | PASS |
| Git diff check | PASS |

## Corrections

- Replaced the unsafe AppImage launcher with a fail-closed AppRun.
- Removed sandbox-disabling desktop launcher arguments.
- Added launcher security regression tests.
- Restricted Tailwind source discovery and Vite watcher paths.
- Verified production CSS isolation from generated packaging files.
- Completed all 140 browser checks after corrections.
- Added a combined Linux packaging wrapper.
- Verified argument forwarding with eight simulated regression tests.

## Final artifacts

Three installer candidates were built:

- Linux amd64 Debian package.
- Linux x86-64 AppImage.
- Windows x64 NSIS installer.

Exact paths and hashes are recorded in
[SHA256SUMS](release/SHA256SUMS).

All three application ASARs are byte-identical.

ASAR SHA256:

    6aa8a4258093108e8db945bb41f626520f7cf8678c8d36bcbf55def78af55ff4

Packaged application content matched 27 source/build files.
No forbidden project paths were found outside the dependency tree.

The Windows installer contains an AMD64 application and uninstaller.
Its embedded executable and ASAR match the inspected unpacked build.
The installer and application are unsigned.

The original unsafe AppImage is superseded and must not be distributed.

## Linux runtime qualification

Four native X11 invocation modes passed:

- Extracted Debian executable.
- Final AppImage in extract-and-run mode.
- Extracted secure AppRun.
- Extracted AppImage application executable.

All four completed administrator setup, restart authentication,
cookie checks, CSRF protection, single-instance protection,
renderer sandbox, loopback gating, backup, staged restoration,
previous-generation recovery and clean shutdown.

All 16 startup cycles passed using isolated synthetic data.
No remaining related processes were reported.

## Remaining qualification limits

- Native Windows installation and runtime remain untested.
- Windows ACLs, recovery, uninstall and reinstall remain untested.
- System-wide Debian installation and removal remain untested.
- Native AppImage FUSE execution remains untested.
- Physical printing and system print dialogs remain untested.
- Windows installer and executable are unsigned.
- Real local AI performance is not qualified.
- Public internet deployment is not qualified.
- Backup publication and audit logging are not one crash-atomic transaction.
- Dedicated backup rename failure regression remains outstanding.
- Combined Linux wrapper has simulated command qualification only.

## Release decision

Available-host validation is complete.
Full native distribution qualification must not be claimed.

Public preview publication requires explicit approval.

Additional spending: USD 0.00.

See the [desktop guide](P10-DESKTOP.md) and
[historical qualification](release/P10E-initial-qualification.md).
