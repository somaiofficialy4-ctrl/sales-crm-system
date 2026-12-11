# Historical qualification record

Superseded by the final qualification report. The results and artifact paths below are historical.

# P10E desktop release qualification

**Release hold.** Version 1.0.0 was evaluated from clean `main` at `e12e15d` on Kali Linux x86-64. The AppImage desktop launcher fails the sandbox requirement. Browser E2E did not complete, and native installation and distribution checks remain open. The original artifacts were preserved. Additional spending was USD 0.00.

## Validation results

PASS means the check completed successfully. FAIL means an observed check failed. BLOCKED means a required environment, prerequisite or authorization was missing. NOT TESTED means no check was performed.

| Check | Result | Evidence |
| --- | --- | --- |
| Baseline and initial working tree | PASS | Clean `main` at `e12e15d`, version 1.0.0 |
| Node syntax and Git diff whitespace | PASS | Browser and packaged harness syntax and `git diff --check` |
| Typecheck | PASS | 20.052 s wall time |
| ESLint | PASS | 8.448 s wall time |
| Desktop production build | PASS | 11.428 s wall time. Vite client 554 ms and SSR backend 55 ms |
| Vitest, `npm test -- --maxWorkers=2` | PASS | 260/260 tests across 22 files, 145.06 s reported and 147.43 s wall time. No Wine-cache duplicates or failed tests |
| Browser E2E, sandbox enabled | FAIL | Attempt 1 passed 6/140 numbered checks and timed out after 52.016 s at the **Create business profile** heading. Vite logged a CSS HMR update. Attempt 2 passed 3/140 and timed out after 42.530 s at the **Dashboard** heading. Vite logged a page reload from the concurrent AppImage extraction's `LICENSES.chromium.html`. Both failures occurred after startup checks passed. No third run was made |
| Linux process lifecycle regressions | PASS | 2/2, 503.701 ms reported and 0.589 s wall time |
| Extracted Debian executable on native X11 | PASS | 12.842 s on attempt 2 |
| AppImage extract-and-run on native X11 | PASS | 37.289 s on attempt 2, via direct invocation with sandboxed Electron |
| Extracted AppImage Electron executable on native X11 | PASS | 12.809 s on attempt 2 |
| Debian system-wide install and uninstall | BLOCKED | APT simulation passed. Actual installation and removal require approval |
| AppImage desktop launcher security | FAIL | Embedded `.desktop` uses `Exec=AppRun --no-sandbox %U`. AppRun can also append that switch when its user-namespace probe fails. The unsafe route was not executed |
| AppImage native FUSE | BLOCKED | Native host exposes `/dev/fuse` and FUSE 3, but this runtime requests `libfuse.so.2`, which is absent |
| Windows installer and payload inspection | PASS | NSIS, bundled uninstaller, AMD64 app, unsigned installer and executable, per-user configuration and data retention settings |
| Native Windows installation, runtime, recovery, uninstall and reinstall | BLOCKED | No genuine Windows x64 test environment was available. Linux and QEMU tooling alone do not provide a Windows guest |
| System print dialog and physical printing | NOT TESTED | Earlier development PDF rendering is recorded separately in the desktop guide |

The initial package attempts stopped at the same newly added cookie assertion after successful setup and authenticated login. Wall times were 8.770 s for Debian, 25.649 s for the AppImage wrapper and 26.940 s for the extracted AppImage executable. The Playwright browser-context cookie query did not return Electron's custom-partition session cookie. The final harness queries the CRM window's actual Electron session and checks only the cookie flags. All three second attempts verified four launches each plus a duplicate launch. They covered first-run setup, fresh authentication after restart, HttpOnly and SameSite=Strict, rejected mutation without CSRF, single-instance protection, renderer sandbox and context isolation, denied external loopback access, verified backup, staged restore, recovery of a synthetic customer from the previous generation, exit status 0 and closure of the backend and both inspector listeners. Test fixture cleanup completed.

The first timing invocation for Vitest and browser E2E could not start because `/usr/bin/time` was absent. The results above use shell timing. The browser harness explicitly enables the Chromium sandbox and refuses to run when its loopback test ports are already in use.

## Artifact inspection

All four SHA256 values match the recorded P10C and P10D checkpoints. The original manifest is superseded. The current [final manifest](SHA256SUMS) refers to newer candidates. The Windows blockmap SHA256 is `cad8016f5829bc8e7b9ffd6bdfe0e8aca4395238805d226468c20efabb5c0ead`. The Debian archive lacks a signature member, the AppImage signature slots are zero-filled, and the Windows installer and packaged exe have empty PE certificate directories.

- **Debian:** `sales-crm-system` version 1.0.0, amd64, with an x86-64 ELF executable and an Office launcher targeting `/opt/Sales CRM System/sales-crm-system`. The install script registers an alternative, handles the Chromium sandbox permissions, refreshes desktop metadata and conditionally installs an AppArmor profile. Removal removes the alternative and profile. Neither script targets the user data directory.
- **AppImage:** The x86-64 Electron executable has the same ELF build ID as Debian. Static inspection detected the unsafe embedded desktop entry and the AppRun user-namespace fallback. The direct runtime paths listed above passed the sandbox checks on the qualified host.
- **Windows:** The unsigned NSIS launcher is PE32 with an `asInvoker` manifest. It contains the AMD64 PE32+ Electron payload and `Uninstall Sales CRM System.exe`. Product metadata identifies Sales CRM System 1.0.0. Configuration specifies one-click per-user installation, both shortcuts and `deleteAppDataOnUninstall: false`. Neither the elevation helper nor the update feed is in the embedded payload.

All three application ASARs were byte-identical with SHA256 `98c61d822ce2ad9592b375a8258af71208499c9c41fe56c1b7250b5eeb255b8f`. Inspection found only the project entry point, compiled assets, package metadata and the production dependency tree. All 114 packaged module manifests matched production name/version entries in the lockfile. The package inventory contained no project databases, backups, credential files, test fixtures, development records, source maps or extra project source. This check covers packaged paths and expected project files.

Compared with the fresh build, the desktop entry point and SSR backend were byte-identical. The fresh client CSS added one generated Tailwind rule, `.static{position:static}`. The CSS filename and 20 JavaScript chunk filenames changed, and the HTML now references the new names. After mapping generated filenames, every JavaScript chunk matched. The application source is unchanged from the baseline. None of the release artifacts was rebuilt.

## Manual qualification and release gates

### Debian system-wide installation

The read-only command `apt-get -s install ./dist/release/sales-crm-system_1.0.0_amd64.deb` resolved the host dependencies and proposed installing only the CRM. The package declares GTK 3, libnotify, NSS, Xss, Xtst, xdg-utils, AT-SPI, libuuid and libsecret.

With explicit approval, run these commands from the project root in a root shell on a disposable Debian-compatible x64 test host:

```sh
apt-get install ./dist/release/sales-crm-system_1.0.0_amd64.deb
apt-get remove sales-crm-system
```

Between these commands, as the disposable desktop user, launch from the installed menu and qualify the installed binary using `npm run test:packaged:linux -- '/opt/Sales CRM System/sales-crm-system'`. Verify the shortcut and alternative, sandbox, app data location and restart. Close the app before removal. Verify the launcher and executable are gone and synthetic user data remains.

### AppImage native FUSE

First correct and requalify the desktop entry and AppRun so every launch keeps Chromium sandboxed. Preserve the checkpoint artifact and assign a new checksum to the corrected candidate. On a disposable host with a usable `/dev/fuse`, check `apt-cache policy libfuse2t64 libfuse2` and use the package that provides `libfuse.so.2`. Neither provider was available from the local package information inspected during this run. Installing it requires approval and a root shell. [AppImage FUSE prerequisites](https://docs.appimage.org/user-guide/troubleshooting/fuse.html)

```sh
apt-get install libfuse2t64
# On distributions that provide the older package name:
apt-get install libfuse2
```

Use only the applicable command. With the corrected image, check native mounting using `env -u APPIMAGE_EXTRACT_AND_RUN ./Sales-CRM-System-corrected.AppImage --appimage-mount`. Then run the corrected launcher from a disposable user account without extract-and-run, confirm that the session is sandboxed, repeat the package smoke scenarios, and verify the mount and listeners disappear at exit. A VM or container may also need device access configured by its administrator.

### Windows x64

Follow the [native Windows checklist](P10-DESKTOP.md#native-windows-qualification) on a clean VM or a disposable standard-user account. Verify the SHA256 and unsigned status, install without elevation, check both shortcuts and the Installed Apps entry, and exercise first-run setup, login, restart, single instance, loopback and renderer security. Check inherited ACLs with `Get-Acl "$env:LOCALAPPDATA\Sales CRM System"`. Verify synthetic backup, restore and recovery. Close the app, record synthetic data hashes, uninstall, check that installed files and shortcuts are removed and those data hashes match, then reinstall and sign in without first-run setup.

### Browser and release review

Run `npm run test:e2e` in isolation with ports 3000 and 5173 free and no concurrent writes from package extraction or builds. Require all 140 checks before closing the browser gate. Review the [current draft release notes](1.0.0-draft.md). Hold distribution until the AppImage security failure and required installation and browser gates are cleared. No artifacts were published.
