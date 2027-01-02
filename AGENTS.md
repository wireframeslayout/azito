# AZITO - Agent Development Workspace

## Project Overview
AZITO is a browser-based tmux session manager that enables autonomous agent development through "Sidekick Mode". It manages multiple coding agents (Claude Code, Codex) across local, SSH, and agent servers, driving them through a UnitType-defined phase loop.

## Quick Start

```bash
# From the repository root:
# UI token is auto-generated on first start (saved to data/ui-token).
# To set a fixed token: echo "AZITO_UI_TOKEN=$(openssl rand -hex 32)" >> packages/server/.env && chmod 600 packages/server/.env
# Start backend (Fastify, :3001) + frontend (Vite, :5173) together, with hot reload
npm run dev
# Runs dev:server (PORT=3001 tsx watch packages/server/src/main.ts) + dev:web (vite) in parallel.
# tsx watch auto-reloads the server on file changes — usually no manual restart is needed.
# NOTE: tsx watch does NOT type-check (esbuild transpile only); run `tsc --noEmit` to catch type errors.
# Do NOT also launch a standalone `npx tsx src/main.ts` — it competes for :3001 (EADDRINUSE).

# Access at http://localhost:5173 (dev) or via Tailscale
```

`packages/server/.env` (git-ignored) is auto-loaded via `tsx watch --env-file-if-exists=.env`.

| Variable | Required | Notes |
|---|---|---|
| `AZITO_UI_TOKEN` | no | API/WS auth token. Resolution: env -> `$AZITO_DATA_DIR/ui-token` -> auto-generate. Use `azito token show/rotate` to manage |
| `AZITO_DATA_DIR` | no | Persistent data directory. Consolidates `data.g2.db` (`data.db` up to v0.13), `master.key`, `vapid-keys.json`, `ui-token`, `webhook-token`, `browser-profile/`, `sidekicks/` under one path (mode 700). Default: repo root (`data.db` + `data/`) |
| `AZITO_BIND` | no | Listen address, default `127.0.0.1`. `0.0.0.0`/`::` are rejected — use a Tailscale IP for remote access |
| `AZITO_PUBLIC_URL` | no | URL that supervisors / remote agents use to reach the hub. Required when using `tailscale serve` (set to `https://<MagicDNS>`). Auto-detected from Tailscale IP if unset, but unreachable when bind is `127.0.0.1` |
| `AZITO_ALLOWED_ORIGINS` | no | CORS + WS Origin allowlist, default `http://localhost:5173,http://localhost:3001` |
| `AZITO_WEBHOOK_TOKEN` | no | hook/agent-signal/supervisor shared token. Resolution: env -> `$AZITO_DATA_DIR/webhook-token` -> auto-generate |
| `AZITO_MASTER_KEY` | no | DB secret-column encryption key; falls back to auto-generated `$AZITO_DATA_DIR/master.key` (back it up) |
| `AZITO_BROWSER_UA` | no | CDP ブラウザの User-Agent 文字列を上書き。未設定時は Chrome 130 相当の既定値 |

MinIO credentials (`MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD`) live in the **repo-root** `.env` — that is
`docker compose`'s env file, not the server's. Both are required when running `docker compose up`.

After changing `AZITO_UI_TOKEN` (or running `azito token rotate`), re-run `harness/setup.sh --azito-url <url> --webhook-token <t> --ui-token <t>
--server-name <name>` on every server, or `/azt-*` skills get 401. `azito token rotate` auto-updates
the local `~/.azito/operator.env` and `~/.claude/settings.json` MCP token (if present) — it does
**not** touch `~/.azito/azitoctl*.env`, which never carries `AZITO_UI_TOKEN` (Issue #28 Phase B:
operator/task credential separation — `azito auth doctor` checks local drift). Full procedures
(migration, new environment, Tailscale, troubleshooting): `docs/ja/security-setup.md` /
`docs/en/security-setup.md`.

### Production (Daemon)

```bash
./deploy/daemon-install.sh              # Build + install systemd user unit + start
# Access at http://localhost:3001 or http://<tailscale-host>:3001

systemctl --user status azito           # Status
systemctl --user restart azito          # Restart
systemctl --user stop azito             # Stop
journalctl --user -u azito -f           # Logs

# Rebuild after code changes:
npm run build && systemctl --user restart azito

# Dev coexistence: daemon uses :3001, so stop it before `npm run dev`:
#   systemctl --user stop azito
# After dev, restart with:
#   systemctl --user start azito

./deploy/daemon-uninstall.sh            # Uninstall
```

### Release Build (distribution)

The published artifact is a self-contained tarball: an esbuild bundle + a downloaded Node binary,
so an end user needs neither npm nor a checkout.

```bash
# Build one platform's tarball into packages/server/dist-hub/
npx -w packages/server tsx scripts/build-hub.ts --version v0.3.0 --platform linux --arch x64
```

- `scripts/build-hub.ts` stages `azito-hub.cjs`, `azito-supervisor.cjs`, the Node binary, `public/`,
  `harness/`, `deploy/` templates and the native `node_modules`, then validates the stage
  (`assertStageContents`) before tarring. Native modules are `external` in the bundle and copied in.
- `scripts/run-hub.sh` becomes `run.sh` in the bundle. It resolves the host PATH (nvm/nodenv/Homebrew)
  and a UTF-8 locale, because systemd/launchd hand the service a minimal environment.
- A Windows bundle (`--platform win32`, built on a Windows host) is a zip with `node.exe` and `run.ps1` (from `scripts/run-hub.ps1`) instead of
  `node` / `run.sh`. `install.ps1` (repository root, a release asset listed in `SHA256SUMS`; not inside the bundle) installs it for the current user on
  Windows PowerShell 5.1 into `<prefix>\hub\<version>\`, records the version in `<prefix>\hub\current.txt` (no `current` symlink on Windows), has the
  bundled hub create `hub\.env` and `data\` through `azito-hub.cjs init-env` (so the owner-only ACL comes from `SecretFileGuard`), and writes
  `<prefix>\bin\azito.cmd` (reads `current.txt`; `start` / `stop` / `status` forward to `azito-hub.cjs service ...`; `run` runs `run.ps1` in the foreground). CI runs the whole
  path on real `powershell.exe` in "Hub bundle (Windows)" (`scripts/smoke-install-win32.ts` with `-NoService`, and `scripts/smoke-service-win32.ts` for the task).
- **The Windows hub as a Task Scheduler task** (#380 B3a): `createServiceManager` (`modules/system/createServiceManager.ts`) returns `createWindowsServiceManager` on win32 (the hub's own misao stays `unsupported_os`
  through `createMisaoServiceManager` until B3b). Unless `install.ps1 -NoService`, install.ps1 runs `azito-hub.cjs service install`, which registers task `AzitoHub` from XML generated by
  `modules/system/windowsHubService.ts` (`buildHubTaskXml`; logon trigger, least privilege, restart on failure; `userId` = `WindowsIdentity.GetCurrent().Name` read by `readWindowsUserId` (never `%USERDOMAIN%`: an SSH session on a workgroup machine reports `WORKGROUP`); an existing task is compared with the account's case ignored), then writes `current.txt`, then starts
  it with `/Run` and waits for `/api/health`. The task runs `conhost.exe --headless powershell.exe -EncodedCommand <launcher>`; the launcher reads `hub\current.txt` at each start and runs that version's
  `run.ps1 -Service -LogFile <prefix>\logs\hub.log`, so the definition names no version (an update only switches the pointer and restarts, see "In-app update on Windows"). `run.ps1 -Service` runs the hub under `cmd.exe` (`>> hub.log 2>&1`; at start a log over 10 MB is moved
  to `hub.log.1`) and sets `AZITO_HUB_EXIT_WITH_PID` to its parent `conhost.exe`: the hub (`app/hubExitWithParent.ts`, reusing `agent/parentWatch`) shuts down when that process is gone, because the Task Scheduler's End
  ends only the conhost. `azito service stop|restart|reload` (`modules/system/windowsHubOperations.ts`, driven by `cli/serviceCommand.ts`) first checks that the registered task belongs to this prefix (read back from the task's launcher, `registeredHubPrefix`) and exists, finds the hub `node.exe` of any version under `<prefix>\hub\` (`findHubProcesses`: same user, whole-argument match, given and real path, never itself) BEFORE `/End` and again AFTER it (the launcher may have started a hub in between; both sets are waited for before `/Run`), waits `HUB_GRACE_MS` for them to shut down by themselves, and `endHubProcesses` ends only the same id+creation-time that is left. `service install` registers again when only the definition copy is left, and replaces another prefix's stopped task only with `--yes`.
  `DeployModeDetector` has a `taskscheduler` mode (the hub was started with `AZITO_HUB_EXIT_WITH_PID`, so no schtasks call per request): `canUpdate()` is true there, except on an architecture with no release (win32-arm64, with the reason).
- **Coming back from a crash on Windows** (#380): `conhost.exe --headless` reports exit code 0 whatever its child did and RestartOnFailure does not fire for a non-zero exit code either
  (`shared/os/taskScheduler/restartOnFailure.windows.test.ts`), so nothing outside the hub restarts it. **AzitoHub**: the fixed launcher (`buildHubLauncherScript`, `HUB_RESTART_TIMING`) is a loop: it reads
  `current.txt` and runs `run.ps1 -Service` at every start, and when `run.ps1` ends with a **non-zero** code it waits 5 s (doubling up to 60 s; a run of 5 minutes starts over from 5 s) and starts again; an exit code 0
  (graceful shutdown: SIGTERM, or the followed `conhost.exe` being gone) is not started again. `/End` (`azito stop|restart|reload`) ends the `conhost.exe` and the launcher with it, and a launcher that outlives its
  `conhost.exe` notices (same process id and start time) and ends, so there is no "stopped by the hub" state. A bad pointer is logged and retried every 60 s. Every restart goes to `hub.log` (`launcher: ...`) and
  `<prefix>\logs\hub-launcher.json` (`hubLauncherState.ts`, shown by `azito status` as `launcher:`). The whole script travels in the task command line, so `hubTaskExec` refuses one over 8191 characters (the paths are
  written once, `$hubRoot`). The launcher changed, so a task of the first 0.12 builds (`buildSingleRunLauncherScript`, recognised as `singleRun`) is still this install's (operable) and is replaced by
  `azito service install` (not while running). **AzitoMisao** (the hub's own): `LocalMisaoWatchdog` (`modules/system/misao/`) is `AgentRecoveryWatchdog`'s sibling for this machine, same waits (`shared/recoveryBackoff.ts`:
  15 s look, 1 min first, doubling to 15 min, a "running" task without a daemon is ended from the 2nd attempt) calling `MisaoServiceService.reviveWindowsDaemon` = `MisaoWindowsInstaller.reviveDaemon` on the local target,
  inside the same one-at-a-time slot as install / update / the CLI (`MisaoServiceService.exclusive`: the in-process flag plus, on Windows, the cross-process slot `misaoRootLock.ts` / `shared/processLock.ts` — a named pipe `\\.\pipe\azito-lock-<hash of the root + the secret `<root>\.lock-key`>` that the holder listens on (the key — `misaoLockKey.ts`, made once atomically via SecretFileGuard + hard link, checked owner-only on every use, no fallback — keeps another user from naming and pre-creating it; EADDRINUSE = busy, the OS frees it when the holder dies, never waited for; a connection to the holder lives 2 s from connect at most and all are destroyed on release; a held pipe is looked at — `misaoPipeHolder.ts`: Windows's `GetNamedPipeServerProcessId` + `GetOwnerSid`, never the holder's own word — this user's process = `busy` (+ pid), another user's or unidentifiable = `lock_foreign` (a possible pre-emption: the name is visible while held; detected, not prevented), which the watchdogs treat as `foreign_lock:<reason>` = not an attempt, warned once per reason); `MisaoAgentInstaller` takes the same slot for a Windows agent whose reported misao root equals the hub's own (`localMisao`, by name), otherwise only the per-server mutex; Unix is not locked; `busy` = not an attempt), and only for the misao AZITO installed here (`MISAO_SOCKET` managed, `taskStartsMisaoOf`); started in `main.ts` with the agent watchdog. Nothing
  restarts either while the hub is down (the launcher brings the hub back, then the hub brings misao back). CI: `scripts/smoke-recovery-win32.ts`.
- Releases are cut by tagging `v*`; `.github/workflows/release.yml` builds linux-x64/arm64,
  darwin-arm64 and win32-x64 and publishes them with `SHA256SUMS` and `install.sh`. Tags containing a hyphen
  (`v0.3.0-rc1`) are published as pre-releases.
- **macOS release builds on our own Mac**: the repository variable `MACOS_RUNNER` (JSON, `["self-hosted","azito-release-macos"]`) sends the darwin build of `release.yml` to a self-hosted runner;
  delete the variable to go back to GitHub's `macos-15`. `scripts/release/setup-macos-runner.sh` prepares a Mac once (the user `azito-builder`, which cannot log in, and one `sudo` command), and
  `scripts/release/start-macos-runner.sh <user@mac>` registers a runner for **one** job, waits for it and removes it: start it after tagging. No workflow that a pull request can start may use this
  label (the repository is public), and only the job that publishes has `contents: write`. `release.yml` run by hand (`workflow_dispatch`) builds `v0.0.0-test` and publishes nothing.
- **win32-x64** (#380 B1): `--platform win32 --arch x64` produces `azito-hub-<ver>-win32-x64.zip` and must run on a Windows host
  (better-sqlite3 / node-pty come from that host's `node_modules`, never cross-built). `node.exe` is the official zip checked
  against `SHASUMS256.txt` (`scripts/nodeAssets.ts`, not `download-node.sh`: a Windows runner has no guaranteed curl / unzip);
  archives are read and written with the OS's `System32\tar.exe` (`scripts/archive.ts` `hostTar()`, because the GNU tar that ships
  with Git for Windows can't read a zip). `assertStageContents(platform)` requires `node.exe`, `better_sqlite3.node` and node-pty's
  `conpty*.node` / `conpty/` files instead of `run.sh` / `node` / `spawn-helper`. The launcher `run.ps1`, `install.ps1` and the CLI
  are B2; the zip is booted in CI (`ci.yml` "Hub bundle (Windows)" and the release build) by `scripts/smoke-hub-win32.ts`, which
  runs `node.exe azito-hub.cjs` directly and waits for `/api/health`.
- Installed layout: `~/.azito/hub/<version>/` with a `current` symlink, `~/.azito/hub/.env`
  (config, outside the versioned dir) and `~/.azito/data/` (DB, keys, token).
- In-app update: Settings → System. Works under systemd, launchd and the Windows Task Scheduler; not for a source checkout, and
  not for pre-releases (GitHub's `releases/latest` returns stable releases only).
- **In-app update on Windows** (#381 U2): `SystemUpdateService.launchUpdateScript` registers the one-shot task `AzitoHubUpdate` (`windowsHubUpdateTask.ts`: no trigger, `conhost.exe --headless powershell.exe -EncodedCommand`,
  a script that runs the CURRENT version's `node.exe azito-hub.cjs update-run ...`, the Task Scheduler's 1 h limit is only a backstop: it ends the task's `conhost.exe`, not the `node.exe`; `update-run` itself follows that `conhost.exe` (`AZITO_HUB_EXIT_WITH_PID`, set by the script, the hub's own mechanism) and gives up after 50 min: a stop is looked at before and after each step (a working step is waited for, never cut), then the run records a failed run and, if it had switched, puts the old version back; a stop that arrives during the last step (the health check) leaves a completed update a success with a `note` in the state; downloads time out after 10 min) and `/Run`s it, because a process the hub spawns would die with the hub's own task when the update
  ends `AzitoHub` (measured on a real Task Scheduler: a task started by a process inside another task survives that task's `/End`, and can delete its own task while running). A task cannot carry an environment variable, so the
  bind address and port go as `--health-url` and `AZITO_GITHUB_TOKEN` in `<data>/update-token` (owner-only; `update-run` reads and deletes it first, it is never on a command line). A leftover `AzitoHubUpdate` is replaced (after its previous `update-run` process is found and ended, and a leftover `update-token` removed) only when its
  script is recognised as AZITO's (`inspectHubUpdateTask`); an unknown one, or another install's running one, stops the update with the reason. `update-run` (`updateScript.ts`) is the same download → verify → extract → smoke-test
  → switch → restart → health-check → rollback sequence as Unix, with an `UpdateBackend` per OS (`unixUpdateBackend.ts`, `windowsUpdateBackend.ts`): the zip is unpacked by `extractZipSafely` into `hub\<tag>` (an existing
  folder is used only if it holds everything the zip holds, never written into), the smoke test runs the NEW `node.exe --version`, `switch` is `writeHubPointer` (`current.txt`), and `restart` is `runOnWindows('restart')`, the very
  sequence of `azito service restart` (this process is never one of the hub processes it ends). Failure after the switch puts the old pointer back, restarts and waits for the old version's `/api/health`; the folder this run made
  is removed (an existing one never). misao is a separate task and is not touched. `update-run`, and `azito service install|start|stop|restart|reload`, take the hub's `ProcessLock` (`hubLock.ts`, a named pipe named from
  `<prefix>\hub` and `hub\.lock-key`) so that they never run at the same time; a taken lock is a refusal with the reason. `update-run` deletes its own task when it ends. `AZITO_UPDATE_API_BASE` (an `http://` loopback
  address only; the hub does not start with anything else) points the release API at a local server and exists for the CI smoke test (`scripts/smoke-update-win32.ts`).
- **Old versions on Windows** (#381 U3): after a successful update (the new version answered `/api/health`; never after a rollback) `update-run` tidies `<prefix>\hub\` through the optional `UpdateBackend.pruneOldVersions` that only `windowsUpdateBackend.ts` has, so the Unix hub keeps its old versions as it always did (`windowsHubPrune.ts`, `windowsHubFolderOps.ts`). Kept: the version now in `current.txt`, the one it named before the update (the way back), every version a running process uses (`findHubVersionsInUse`: the executable or command line of any process is under `<hubRoot>\<version>\`), and everything whose name is not a release tag (`.staging-*`, `.env`, `current.txt`, `v1.0.0.bak.old`), which is not looked at. Removed: a real folder directly under `hub\` named like a release tag (`isReleaseTag`). **Preconditions, each of which stops the whole tidying with the reason in `update.log` and the state's `note`** (the update stays a success): `hub\` can be changed only by this user, SYSTEM and Administrators (`assertHubDirOnlyOwnerWritable`, its ACL read with `Get-Acl`: nobody else can swap a folder for a link while it works; those three can do anything to this user's files anyway); and every process whose use of a version cannot be ruled out is accounted for when it is this user's (its executable and command line are read from WMI, the image path again with the least right, `QueryFullProcessImageName`; one of this user's whose image is still unknown, or an interpreter such as node.exe / powershell.exe / cmd.exe with no readable command line, stops the tidying with its name — on a desktop that is usually the user's own window running as administrator (an elevated PowerShell), whose path a non-elevated hub cannot read, and the note says so: closing it lets the next update tidy up (the hub never closes it); the kernel's own pseudo-processes have no image file and are skipped). By owner (`GetOwnerSid` against this user's SID): a process whose owner is read and is another account's is not held to that: the hub lives under the user's profile, which no other standard user can read (only SYSTEM and Administrators), and a non-administrator cannot read the path of smss / csrss / svchost / MsMpEng, so stopping for them would stop every run (found on a real Windows 11). Its use of a version is still caught, because a running exe / loaded DLL is a mapped image that `whyAFileIsHeld` (below) cannot open for writing whoever maps it, and an open handle makes the isolating rename fail; either way the version is kept whole. A path or command line that does name a version counts for any account. A process whose owner cannot be read (maybe this user's own elevated process) stops the tidying when it is a known interpreter with no readable command line (it may have read a version's script and load another module from it later, with nothing mapped or open); any other such process is skipped. Before a folder is renamed, every writable file in it is opened for writing (`whyAFileIsHeld`): a mapped image or DLL of a running program stays mapped after its handle is closed and cannot be deleted, so a folder with one is left whole and reported, instead of being removed in part. A `.prune-*` is picked up again only if it is `.prune-<release tag>-<8 hex>` (`isIsolatedName`). **Links are not entered**: a junction or symlink under `hub\` named like a version is left as it is and logged (it is somebody's arrangement). A version folder is renamed to `.prune-<tag>-<random>` inside `hub\` and removed with `cmd.exe /d /c rd /s /q` (System32, absolute path): `rd` removes a reparse point inside the tree (junction, symlink, volume mount point) as the link only, which Node's own removal cannot be trusted to do (`lstat` shows a volume mount point as the folder it points at). A window between the real-path check and the rename remains in principle (Node has no `openat2`); the ACL precondition is what closes it. A folder that cannot be renamed or removed (a file held open, EBUSY / EPERM / EACCES, `rd` failing) is kept, written to `update.log` and to `note`, and a half-removed `.prune-*` is removed by the next update (every update looks at all folders). If the processes cannot be listed nothing is removed. CI: `windowsHubPrune.windows.test.ts` (real junctions, a volume mount point made from a VHD when the runner allows it, a really held file, the real process list and ACL) and `scripts/smoke-update-win32.ts` (step 6b: a, b, c).
- Windows one-liner: `irm https://github.com/wireframeslayout/azito/releases/latest/download/install.ps1 | iex` (Windows PowerShell 5.1). `install.ps1` is one script block called at the end of the file, so it runs as text
  (iex / `& ([scriptblock]::Create((irm <url>))) -Port 3010 -Yes`) as well as `-File`: never `exit` (a failure is a terminating error), nothing left in the caller's session, options also from `AZITO_INSTALL_<OPTION>`
  variables. `release.yml` replaces the one `__AZITO_RELEASE_TAG__` placeholder with the tag, so the downloaded installer installs its own release (a checkout asks the GitHub API for "latest"). `-Port` goes to
  `init-env --port` (PORT + AZITO_ALLOWED_ORIGINS); git is checked first and, if missing, the winget / git-scm.com guidance is printed. CI: `scripts/smoke-oneliner-win32.ts`.
- The tarball also carries the misao **native binary** (Rust, no Node / node-pty needed) for every target
  (`misao/<target>/{misao,LICENSE,NOTICE,THIRD-PARTY-LICENSES.txt}` for `x86_64`/`aarch64-unknown-linux-musl` and
  `aarch64`/`x86_64-apple-darwin`, plus `x86_64-pc-windows-msvc`, plus `misao/manifest.json` with each file's sha256) (every hub tarball has all five targets, four Unix ones and `x86_64-pc-windows-msvc`: the hub installs its own from them, since hubs run on linux x64 / arm64 and
  darwin arm64, and the same bundle serves an agent host of another OS / architecture; `AgentInstaller`'s preflight currently accepts
  x86_64 agents only, so arm64 agent support is out of scope here). The archives are pinned release assets: version, URL and sha256 are constants in
  `scripts/misaoAssets.ts`, verified at build time (offline builds set `AZITO_MISAO_ASSET_DIR`). The install target is chosen from the
  host's OS / architecture (`misaoTargetFor` in `MisaoBundle.ts`; the hub uses its own, an agent reports its own); a host without a
  binary is an `unsupported_host` error, never a fallback. The Windows build is a zip asset (extracted with `unzip`, which the
  build host must have; its absence is an explicit error; a Windows build host reads it with `hostTar()` of `scripts/archive.ts`) whose executable is `misao.exe`, keyed `misao` in the manifest
  (`misaoFileName` in `MisaoBundle.ts`, `misaoReleaseFileName` in the build script). It is installed on Windows **agents** (below); for the hub's own
  service on a Windows hub, `status` reports `unsupported_platform` and `install` / `update` fail with `not_managed` (the Windows hub, #380). Also `deploy/azito-misao.service` / `com.azito.misao.plist`
  (`ExecStart=<prefix>/misao/current/misao serve ...`, no `__NODE__`). misao is **a separate service**
  (`azito-misao` / `com.azito.misao`) unpacked to `~/.azito/misao/<version>/` with `misao/current` switched only by an explicit
  `azito misao update` (or the Setup row's update button): stopping the daemon closes every pane, so a hub update or restart never
  touches it. `azito misao install|update|start|status` (`cli/misaoCommand.ts`) and `GET/POST /api/system/misao[/install|start|update]`
  share `modules/system/misao/MisaoServiceService`; `install.sh` just calls the bundled CLI. tmux is optional on a release install.
  The same bundled misao is installed on **agent servers** by `modules/system/misao/MisaoAgentInstaller` (the binary that fits the agent's OS /
  architecture and its licenses are sent through the agent and sha256-checked on both ends, never downloaded by the agent; the unit template is
  rendered by the shared `misaoUnit.ts`; macOS agents run it as a background process; `install()` never switches or stops a running daemon, except that with
  nothing running `current` is pointed at the new release, since the unit needs the binary layout; the previous link and unit are put back if that fails).
  `update()` is the explicit switch of a running one (`POST /api/servers/:name/update-misao`, operator only even in compat mode, and the Setup row's
  "Update misao" button after a confirmation): save the previous link + unit, stop (systemd unit, `misao stop`, SIGTERM to the process naming the managed
  socket), switch, start, and on any failure restore both and start the previous release. For the hub's own service, an update from a Node-era 0.2.0 install
  (`azito misao update`) keeps the old version directory, and a failed update restores the previous unit file as it was (not a re-rendered one; launchd
  jobs are booted out before a definition changes, since a loaded job keeps its old one). `AgentInstaller.install` runs the install after the agent is healthy, and
  `POST /api/servers/:name/install-misao` (`system/misao/agentMisaoRoutes.ts`, operator only even in compat mode; `GET` = progress for both) runs it on demand.
  `AgentUpdater` never touches the daemon.
  On a **Windows hub** (#380 B3b) `MisaoServiceService` hands install / update to the agent's `MisaoWindowsInstaller` aimed at the local machine
  (`misao/misaoLocalWindows.ts`: in-process commands, `LocalFileOps`, pipe probe and `stageMisaoReleaseFile`), so there is one misao per user:
  `<prefix>\misao\<version>\misao.exe`, the `current` file, the task `AzitoMisao` and the pipe of that folder, shared with a Windows agent on the same
  machine (another folder or an unrecognised task is refused unless install explicitly uses `--replace-socket`; a running task is not switched). `resolveMisaoPaths(prefix, windowsUser)` takes the
  Windows branch (drive path; spaces, parentheses, `&`, `%`, `!` allowed: such a path reaches the task through a PowerShell launcher script with the paths in environment variables, `conhost.exe` re-reads a command line with them wrongly; `"` and line breaks refused). The pipe name is made from the folder's real spelling: the host that owns the folder resolves it once at its entry point with `shared/os/realPath.ts` `resolveRealPath` (nearest existing ancestor via `realpath.native` + the missing part unchanged; the hub for its prefix, the agent for its home, reported as `misaoRoot`), and `windowsMisaoPipe`, the task XML and the ownership check (`taskStartsMisaoOf` / `misaoTaskVersion`, which rebuild the whole action — the plain or launcher form of before, or the retrying launcher — and compare it, plus the task's principal) only take strings. update / start refuse a task of another folder like install; the pipe is written to `hub\.env` as
  `MISAO_SOCKET` after the daemon answers, and `run.ps1` loads it. `install.ps1` runs `azito misao install --prefix` after the hub's task (skipped with
  `-NoService`; a failure is a warning). `hasMisaoToRelyOn` takes `windowsTaskDefined` (the Task Scheduler is asked in `main.ts`). No unit template is
  rendered for Windows. Panes on the hub's own Windows misao start a worker as a program (#371).
  **Windows agents** (#369 A3; `MisaoAgentInstaller` hands a `hostProfile.platform === 'win32'` target to `MisaoWindowsInstaller`, the Unix path is unchanged): the same upload route
  (the agent stores `misao` as `misao.exe`) puts the release in `%USERPROFILE%\.azito\misao\<version>\` (the root is made owner-only with `PROTECT_SCRIPT` first); there is no link — `<root>\current`
  is a file holding the version and the Task Scheduler task `AzitoMisao` (logon trigger, `misaoWindowsTask.ts`: `conhost.exe --headless cmd.exe /d /c ""<exe>" serve --socket "<pipe>" --data "<root>" >> "<log>" 2>&1"`,
  `TaskDefinitionInput.argumentsLine`) names the release's `misao.exe` directly. Everything on the host runs through the agent's `/api/run` (PowerShell `-EncodedCommand` via `powershellEncodedArgs`, `SchtasksClient`
  over `createScriptCommandSpecRunner`) and its file API. The endpoint is the named pipe `windowsMisaoPipe(root, user)` (= the SDK's default for `MISAO_DIR=<root>`); the agent decides it once at startup
  (`resolveAgentMisaoSocket(env, home, windows)`, `MISAO_SOCKET` may name another pipe) and reports `host.windows` (`systemRoot`, `userName`, `misaoRoot`) in `GET /api/misao/status`, whose `socketPresent` is a
  pipe connect probe. `install()` still never stops a running daemon; `update()` = `misao.exe stop` (through the pipe) -> End the task + sweep (`shared/os/windowsProcessSweep.ts`, the process sweep the agent install shares) if it stays up
  -> switch -> start, restoring the previous `current` + task XML on failure. Trials: hub env `AZITO_WIN_MISAO_TASK_NAME` / `AZITO_WIN_MISAO_DIR` (in `WindowsAgentOptions`; the folder reaches the agent as `AZITO_MISAO_DIR` in its settings file when not the
  default). A Windows agent's panes are `%ComSpec%` opened bare (`PaneShell.commandArgs === null`; a worker is started as the window's program, #371). Tests: `MisaoAgentInstaller.windows.test.ts` (fake agent host, Linux-safe) and
  `MisaoWindowsInstaller.misaoIntegration.test.ts` (real `misao.exe` + real agent on Windows CI, job "misao integration tests (Windows)").

## Where to read (v0.14.0)

User guides are `docs/{ja,en}/`; read the page of the area before changing it.

| Area | Guide | Code |
|---|---|---|
| Carrying out several sub-threads together (`batch-standard`, `/azt-mission`) | `batch.md` (use), `sessions.md` (how it works) | `modules/workflows/batch/`, `harness/workflows/batch-standard.toml`, `harness/skills/azt-mission/` |
| Headless conversations (chat) | `chat.md` (use), `sessions.md` (how it works) | `modules/sessions/`, `server/src/runner/` |
| Wiki and its MCP tools | `wiki.md` | `modules/wiki/`, `modules/mcp/` |
| Device tokens, pairing, WebSocket tickets | `devices.md`, `security-setup.md` | `modules/clients/` |
| Database generations, confirmation, rollback | `upgrade-0.14.md`, `install-and-update.md` | `shared/db/generation/`, `modules/system/generation/` |
| API contract and who may call each route | `api-contract.md`, `security-setup.md` | `packages/contract` (`src/access.ts`) |

## Architecture

```
packages/
  contract/                        # HTTP API contract (#772): one Zod definition per route -> route registration (server `shared/http/registerRoute`), typed calls (frontend `api/contractClient`, `import type` only), `openapi.json`; new routes must be written here (`app/contractRatchet.test.ts`, which also pins each route's guards in `routeGuards.txt`) with `validateInput: true`. The dev hub reads its source (`--conditions=azito-source`). Guide: docs/{ja,en}/api-contract.md
  server/                          # Fastify + TypeScript (feature-first)
    src/
      main.ts                      # Composition root: wires repositories/services, registers routes, starts Fastify
      agent/                       # Lightweight agent entry point (deployed to remote servers)
        main.ts, routes.ts         # Agent process HTTP/WS surface
        misaoRelay.ts, misaoRoutes.ts  # `/ws?mode=misao` byte relay to the agent's own misao socket (fixed at startup, 128 at once) + `GET /api/misao/status` / `PUT /api/misao/upload` (the release files, staged under `~/.azito/misao/<version>.upload/`; on Windows the pipe replaces the socket) — all behind the agent token
      modules/                     # Feature modules (1 module = 1 responsibility; routes+service+repository together)
        tmux/                      # [base] TmuxClient, PaneOutputStream/PaneStream(Factory), TmuxHookManager
          routes/, ws/             # HTTP routes (sessions, hooks) + WS handlers (terminal, agent-terminal)
          misao/                   # MisaoMuxClient (IMuxClient over the misao daemon), MisaoConnection, MisaoTerminalStream (browser terminal attach, one dedicated daemon connection per terminal), MisaoPaneStateEvents (the daemon's `pane.state` activity events, consumed by `operations/misaoActivityBridge.ts`), MisaoPaneStream (task output read from the daemon's line stream instead of pipe-pane; a gap is only logged as `pane_stream_gap` — completion/questions are detected from the signal file) — the driver is always registered (no feature flag; an absent daemon is `daemon_unreachable`); `MisaoServers` holds one node (connection + driver) per daemon — the hub's own for every local server, one per agent server that has misao (created lazily, dropped when the server is edited/deleted; the SDK reaches it through `MisaoClient({ connect })` over the agent relay) — and `MisaoDriverRouter` is the registered driver that routes each call by server; an agent server lists misao only once it has a node (`MuxDriverRegistry` `hosted`), otherwise `not_installed`
        servers/                  # [base] Server entity, SqliteServerRepository, install status parsing
          transport/               # ServerTransport interface + Local/Ssh/Agent implementations, AgentPaneStream/EventStream
          ssh/                     # SshClient (persistent shell pool, marker-based exec)
          auth/                    # Token-based auth for agent connections
          agent-deploy/            # AgentBundler, AgentInstaller, AgentUpdater, HarnessInstaller
        agents/                   # [mid] Worker (Claude/Codex/Generic), SessionStrategy(Factory), IAgentProvider registry, LaunchCommand, InputCatalog/InputCandidateService (harness input suggestions)
        git/                      # [mid] IWorktreeService, Local/RemoteWorktreeService(Factory), GitDiffService, DiffParser,
                                  #       PathContainment (assertPathContained/assertDirectoryContained) — worktree listing API
                                  #       (GET .../git/worktrees) and diff scope (uncommitted/base/commit) also live here
          providers/               # GitProviderService (GitHub/GitLab provider abstraction)
        llm/                      # [mid] LlmClient, Provider, CodexExecClient, PaneClassifier, LlmContentExtractor
        prompt/                   # [mid] PhasePrompt, PhasePromptRenderer, PromptModuleLoader, RenderSkillPromptUseCase
        sidekicks/                # [mid] SidekickPackage (Claude Skill型パッケージ: SKILL.md+scripts/+references/),
                                  #       SidekickPackageLoader (builtin/user 2層マージ), SidekickPackageService, renderSidekickBody
        runs/                     # [upper] a task's executions (`runs`, `run_snapshots`): SqliteRunRepository, GET /api/tasks/:id/runs. A task's execution state is read from its newest run and written through a `RunRef` (which run an operation began with). Each run has an `engine` (`legacy` | `steps`), fixed when made and not inherited; recovery selects only `legacy` runs, and the current execution entry points refuse a `steps` run with 409 `run_engine_unsupported` before writing or touching the mux
        threads/                  # [upper] Thread, SqliteThreadRepository, ThreadArchiveService and /api/threads routes: a row of `tasks` used as a thread (project-less cross-project, or a project task with at most one parent level and its first conversation); unrun rows are hidden from task lists and read-client detail; archiving stops and archives its conversations (`ThreadArchiveService` with `sessions/SessionPutAway.ts`); `references/` tracks source refs and run PR URLs, `notes/` stores versioned Markdown (`thread_notes`), `artifacts/` gathers what a thread and its sub-threads made at each call (`GET /api/threads/:id/artifacts`: pull requests, notes, wiki proposals, references marked `artifact`; no table of its own), `marks/` lists what the conversations of a thread made and when (`GET /api/threads/:id/marks`, operator only; no titles of actions), which the screen puts into the log by time (`frontend/src/components/chat/marks/`), `changes/` counts changed files and lines per run worktree / conversation folder (`GET /api/threads/:id/changes`, read-only git, nothing stored)
        actions/                  # [upper] the ledger of a thread's confirmations and to-dos (`actions`): `ActionService` checks every write, `/api/actions` (operator only); no route answers one. `ActionDelivery` hands an answer to the conversation that asked, once (`kind: 'answer'`, the answer's ID as the message's; docs: `docs/{ja,en}/sessions.md`)
        workflows/                # [mid] Workflow definitions (TOML in `harness/workflows/`, `<data dir>/workflows/`, `<data dir>/workflows/projects/<id>/`): Workflow の型と検査 (workflowSchema.ts)、3 層の読み込みと問題の報告 (WorkflowLoader.ts)、GET /api/workflows, GET /api/workflows/:name（operator のみ）。snapshot/ は実行前の写し（`steps/1`）の型 (RunSnapshotContent.ts)、工程ごとの写しの構築と全問題の収集 (buildRunSnapshot.ts)、スキルファイルの読み込み (readSkillFiles.ts)、指紋と読み戻し (fingerprint.ts)。steps/ は写しのステップを `after` のとおりに動かす所（`runs` に書くので、この部分は上位層の扱い。開始の入口はまだ無い）: 次にすることを決める副作用の無い関数 (decideNext.ts)、記録してから相手に頼む StepRunner.ts、相手の口 StepRuntime.ts。だれが行を動かすか（始める・答える・止める・片付ける・調べる・再開）と再起動のあとの決め方は、種類ごとの表で選ぶ（`KindStepRuntime.ts`。種類は写しから読み、読めない行は会話の相手に回す。`agent` と `evaluate` はどちらも会話。`kind = "threads"`（サブスレッドを 1 件ずつ別のワークフローで進める。`batchRules.ts`・`snapshot` の `batch`・`run_items`）の相手はまとめ役 `workflows/batch/`（`app/wiring.ts` が `BatchMerge` とともに `createStepExecution` に渡す）。前のまとめの続きからの扱いは `batch/carryOver.ts` の 1 関数が決め、`start/resumeBatch.ts` が事実を読んで写しの `batch.items[].resume`・`batch.resume` に入れる（適用はステップの 1 回目だけ）。まとめ役: ステップの行と同じトランザクションで `run_items` を書き、試行（`run_item_attempts`、`start_request_id`・`base_commit`）を書いてから `startFromSnapshot` を `beforeCreate` 付きで呼ぶ。鍵（親子で同じ `ThreadGate`）の中では行を書くだけで、サブを始める・止める・取り込むは外。サブの状態は写さず実行から読む。理由の語は `packages/shared` の `batchReasons.ts`（書き手の型と、画面の言葉の網羅試験が使う）。画面は `frontend/src/components/threads/workflow/batch/`、1 件ずつの返事は `batch/batchProgress.ts`、サブのスレッドが持つ `batch` は `SqliteThreadViewRepository`。実行の PR は `workflows/steps/recordPullRequest.ts`（`verify = "push"` のステップが済んだ実行の終わりに記録するだけ）。取り込みの口 `MergePort` の本物は `batch/BatchMerge.ts`（git は `git/GitMerge.ts`。フック・署名・rerere などを `-c` で外し、設定ファイルは書き換えない）: 取り込む前にサブと親を確かめ（違えば何も触らず `merge_check`。git が黙って上書き・破棄しうる未追跡・無視のファイル（取り込む側が変えたパスと、ファイルとフォルダーがぶつかる時の別名 `名前~HEAD` / `名前~<コミット>`）と、`assume-unchanged` / `skip-worktree` の実際の編集（取り込みが触らないものも）を先に調べる）。フォルダーの改名は追わない（`merge.directoryRenames=false`。改名されたフォルダーに足されたファイルは元の名前の下に残る。書かれる場所を調べた所だけにするため）、`merge_into`・`merge_from` を書いてから `merge --no-ff`。`--abort` するのは、自分の git がぶつかって終わった（終了コード 1）時だけ。マージのコマンド行の `azito.merge=<親のフォルダーの指紋>` で生き残った git を見つけ、終わったと分かるまで（プロセスの一覧が取れない時も）は `unsettled`: 件は `merging` のまま離さず、ほかを取り込まず、行の `waiting_to_stop` に出して見直し続ける。まとめ役が知っている親の先頭は `run_steps.batch_head`（動いていれば人が「もう一度取り込む」で見せた先頭を受け入れる）。続きからの実行では、まとめより前のステップの行の `batch_head` にも、始まりと終わりの親の先頭を書いてつなぐ（`batch/parentHeadTrail.ts`、`StepRuntime.ending`。実行自身のコミットは受け入れ、人が足した・戻したコミットは `parent_moved`）。`threads` のステップは、1 件ずつのワークフローのどの分かれ道にも人の確認がある時だけ、後ろの `writes = true` の確認に数える（`batchRules.ts` の `childConfirms`。定義の読み込みは `WorkflowLoader`、写しの読み戻しは `fingerprint.ts`）。全件とばして終わったまとめの行の理由は `nothing_merged` で、その後ろにつながるステップは、ほかの依存先が済んでいても飛ばす（`stepStatus.ts`。応答の `nothingMerged` は `shared/db/nothingMerged.ts`）。まとめの PR の題と本文はハブが作る（`batch/batchPullRequest.ts`。`PushCheck` が使い、エージェントには PR を作らせない。件の題はコードスパン、`Closes` はイシューから作って取り込んだ件だけ。外の人が書いた親の題は PR の題にせず本文へ。本文の末尾の印と中身が合う時だけ、続きの実行が書き直す）。実行の PR の向き先は `start/resolveRunTarget.ts` の 1 か所で決める（スレッドの指定、無ければ `origin` にある元の枝、それ以外は既定の枝）。前からある PR は向き先が違ってもそのまま使い、行の理由に `pr_other_base` を残す。外の人の文があるスレッドの実行は、依頼文を PR の本文に入れない。件を離す時（`endAll`）は試行の `stop_pending` を消す。ぶつかりは 1 件に 1 回だけ `batch.fix` の実行（試行の `kind = fix`）。「済み・とばした」と数えることと離すことは別で、離す（`ended_at`）・親のステップを済みにする・新しい試行を始めるのは、止まったと `childStops.ts` が言ってから（実行は相手が止まる前に `failed` になる）。止まるまでは間を置いて止め直し、行の理由に `waiting_to_stop: #番号` を書く。「まとめ全体を止める」は答えと同じトランザクションで `run_steps.stop_requested` に残し、再起動のあとも止める方を続ける。人に聞く件は `confirm` にして source `run_item` に出す。終わっていない `run_items` のサブスレッドは、新しい実行・しまう・消すを 409 `owned_by_batch`（`runs/runEngine.ts`）で断る。まとめのある親をしまう・消すは `ThreadGate.withStopped`（鍵の中で印、鍵の外で停止、鍵を取り直して確定。鍵を待つ間にまとめが始まっても同じ道に入る（`withBatchStopped`）。印はメモリだけ）。`kind = "evaluate"` のステップは AI が `choices` から 1 つを選び（`step_report` の `choice`。人が承認で付ける・替える）、`when` の合わないステップは飛ばす（行は作らない。定義の検査は答えの全組み合わせで行う: `workflowRoutes.ts`）。`conversation = "run"` のステップは、戻って答えが変わり別の道になっても、実行の同じ会話を続ける。1 つのステップは `profiles` の名前ごと、または `count`（1〜5、写しでは同じ名前の並び）の数だけ、別々の相手（レーン）に並べて頼む。2 つ以上なら名前は `steps/laneName.ts`。`writes = false` のステップに渡す文には、ファイルを変えず `failed` で報告する決まりが入る（`stepPrompt.ts`）。その `claude` には `Edit`・`Write`・`NotebookEdit` も渡さない（`Bash` は残るので防げはしない）。前後の作業ツリーを読み取り専用で比べ（`git/readTreeState.ts`。実行ごとの基準は `runs.read_only_baseline`、`steps/runtime/ReadOnlyGuard.ts`）、並んだ分は最後の 1 本が終わる時に `StepRunner` が 1 回比べて、違えば・読めなければ確認で止める。基準は、人が判断した所（変更を見つけた行は、それを承認するまで残す）と、書くステップが始まる所でだけ消し、ほかは次の書かないステップに引き継ぐ。行は `run_steps`、`steps` の実行への書き込みは `modules/runs/runWrite.ts` の `writeStepsRun`。steps/runtime/ はステップをヘッドレスの Claude Code の会話で動かす `StepRuntime`（ハブの自分のサーバーだけ）: 会話は `StepConversations` の口ごしに使い（`sessions` を直接 import しない。組み立ては `app/createStepExecution.ts`）、結果は MCP の道具 `step_report`（どのステップかは会話の鍵で決まり、行ごとの合言葉 `code` が合うものだけを受ける。発言の回が始まる前と、質問の答えを待つ間は断る）、終わりの判断は `decideStepEnd.ts`。ステップの会話は `sessions.for_step` で、一覧と連絡の相手に出ず、`AskUserQuestion` を持たない。ステップの会話の `claude` には UI トークンを渡さない（空にする。自分の確認に答えられないようにするため。チャットの実行役も CLI のウィンドウ（`cliLaunch.ts`、窓の環境、作り直し）も同じ。鍵を持って起動した古い実行役は、起動の署名（`claudeArgs.ts` の `holdsMoreThanAllowed`）で見分けて、手の空いた所で入れ替える。同じ OS の利用者のファイルまでは守れない）。本物の `claude` で測る台本は `packages/server/scripts/try-steps.ts`。ハブの再起動のあとは steps/recovery/ が引き継ぐ: 会話の復旧（`sessions.recover()`）のあとに、行と会話の様子から 1 行ごとに決める（decideStepRecovery.ts、同時に 3 実行、頼む仕事は待たない）。送る文は会話が書き留めるまで `run_steps.command_text` に残し、同じ ID で送る。つながるか終わったと分かるまでのランナーは作業中とみなして聞き直さない。`StepRunner.close()` のあとは何も書かない。作業ツリーは、作る前に場所と枝の名前を `runs.worktree_path` / `worktree_planned_branch` に書く。引き継ぎでは `git/plannedWorktree.ts` が場所の様子を見て、何も無ければ作る・作り終えた同じ枝の作業ツリーはそのまま使う・ファイルの無い作りかけは片付けて作り直す・それ以外は触らずに人の確認にする（`--force` で消さない）
          `verify = "push"` のステップは、`done` の報告のあと行を `running` + `push_check = checking` にして、ハブが確かめる（`steps/runtime/PushCheck.ts`。git は読むだけ、PR が無く鍵があれば Unit の自動作成と同じ `findOrCreatePullRequest` で作る）。確かめは実行の鍵の外（`PushChecks.ts`。止める・終了で打ち切り、再起動のあとは `planRecovery` の `checks` で確かめ直す）。次にすることは `pushVerdict.ts`（足りなければ会話に 1 回だけ伝え、そのあと・確かめられない時は人）
          ワークフローのステップの push は追跡していないファイルを黙って入れない: ステップの会話の env（`sessions/stepEnv.ts`）の `AZITO_COMMIT_TRACKED_ONLY=1` を `push.sh` / `push.mjs` が読む。`PushCheck` は追跡中の残りを不足にし、追跡外は会話に 1 回だけ名前を見せる。名前は `run_steps.files`（画面の分）と `untracked_files`（全件。`steps/stepFiles.ts`）に残り、受け入れ済み（push が残した・人が読むだけの確認で承認した）はまとめの取り込みと「続きから」の「コミットしていない」判定だけから除く（上書き・破棄の確かめは除かない）。読むだけの確認では、承認した追跡外の普通のファイルはまた変わっても止めず `changedAgain` に残す
          start/ は、スレッドで `steps` の実行を始める・止める入口（`/api/threads/:id/workflow-runs`、operator のみ。上位層の扱い。まとめの画面の候補は `GET /api/threads/:id/batch-candidates`（`batchCandidates.ts`。git を読まない）、イシューからのサブスレッドは `POST /api/threads/:id/subthreads/from-issue`（`threads/issueSubthread.ts`。同じイシューの子は 1 つ、本文を説明に持つ `untrusted`）。画面は `frontend/src/components/threads/workflow/batchStart/`）: push するステップの注意は `pushNotices.ts`（preview の `notices`。指紋に入れない。リモートの URL は種類の判定にだけ使い、応答・ログに出さない）。人が止めた実行は `status` が `failed` のままで、判定は `shared/db/stoppedByPerson.ts` の 1 か所（ステップの行の理由。応答の `stoppedByPerson`。`GET /api/tasks/:id/runs` には出さない）。 対象を決める resolveRunTarget.ts と作業ツリーの確認 checkWorkspace.ts（`new` / `continue`。何も消さない）、始められない理由をまとめる WorkflowRunStarter.ts。見せた指紋が同じ時だけ、`runs`・写し・承認を 1 つのトランザクションで書く。内側の入口 `startFromSnapshot` は、用意された写し・指紋・サーバー・要求の番号から始める（定義は読み直さず、いまの状態は `preparedProblems.ts` で確かめる。スレッドの家族の鍵を取るので、持ったまま呼ばない）。写しの `branches.baseCommit`（内側の入口だけ）があれば、作業の枝は `base` の名前でなくそのコミットから作る。作業ツリーは会話なしでも `StepWorkspace.ensureWorktree` で用意できる。`steps` の実行が残すものの決まり: 作業ツリーは、変更があるか確かめられない間はだれも消さない・作り直さない（`TaskCleanupService` は `removeIfClean`。個別に無視されたファイルや `assume-unchanged` も変更とみなす。枝は消さず、コミットの有無は `git/leftoverBranch.ts` で判断する）。止まったと確かめられていない相手は `run_steps.stop_pending` に残し、その間は始める・消す・しまうを断る。Unit の入口はすべて `modules/runs/stepsWork.ts` の `assertUnitMayWork` を通る。ステップを会話に渡す前に `StepWorkspace.assertPlace` で場所と枝を確かめる。自動で名付けた、コミットの無い残りの枝は基準の枝の位置まで進めて使う（`git/leftoverBranch.ts` の `bringToBase`）。片付ける作業ツリーの中の別の作業ツリー・リポジトリは `git/nestedWork.ts` が見る。片付けの場所の書き方は相手の `files().platform` で判定し、Windows ではフォルダーを開いているプロセスが無いのを `git/waitUntilFree.ts` で確かめてから消す（タスクの削除は先に `StepRunner.stopAndLetGo` で手の空いた会話のプロセスを終わらせる）
        profiles/                 # [mid] 実行設定 (execution profile): AI の起動設定（ハーネス・モデル・考える深さ・許可・追加の引数）に名前を付けたもの。ExecutionProfileService / SqliteExecutionProfileRepository、GET/POST /api/execution-profiles, PUT/DELETE /api/execution-profiles/:name（operator のみ）。画面は Settings → 実行設定（`frontend/src/components/settings/executionProfiles/`）
        automations/              # [upper] automations (a workflow, what it works on, what starts it; one per thread; docs: `docs/{ja,en}/automations.md`): `/api/automations` (operator only), tables `automations` / `automation_seen` / `automation_fires`. "Try once" starts one, and so do the clock for a schedule with a fixed request and, over a repository's issues (`issues/`), the watch (`enable` takes the fingerprint of `preview` and keeps what was shown, at most 2 MiB, read back only by `preview` as `approved`). An issue of an allowed author (kept as service, host, user number and kind, never compared by name; `issues/allowedAuthors.ts`) becomes a `reserved` fire with no person asked (30 at most waiting); whether it may is said by one function, `issues/approvalNeed.ts`, from the issue and the provider's record of who wrote it (`getIssueProvenance`), read for the watch, for the preview's count and again just before the start, and anything that cannot be told asks a person. A person can try an issue (`issue`) or run an ended fire's again (`rerunOf`) through the trial routes (`issues/trialIssue.ts`): a `trial` fire with the issue's key, which the triggers of 139 leave alone (migration 140). Over issues: `enable` writes the open ones to `automation_seen` as `baseline` unless `includeExisting` (read twice, refused over 1000); `AutomationIssueWatch` reads every 5 minutes (or at the schedule's time, one oldest issue), past the cache, holding no lock while the provider answers, and makes at most 20 fires `waiting_approval`, each with a copy of the issue (a read cut short keeps what it got and the next one goes on from that page, kept in memory only; a scheduled time is not said to have nothing before the last page was read; no wait asked by a provider is longer than a day, `issues/readHold.ts`); a person answers them in the list of waiting items (source `automation_fire`, bound to the fire's `rev` and the hash of the copy); just before the start the issue is read again (changed: asked again; closed, unlabelled, gone, moved: cancelled; unreadable: waits) and the run is given the approved copy, on a subthread that is `untrusted` and whose description stays empty (a `read` client sees threads: the body is only on the fire and in the run's snapshot). An issue whose fire never ran and was not ended by a person's "no" or by the issue itself is given back by trigger (migration 139). `AutomationSchedule` looks every 30 s, only once confirmed and after the steps' recovery, and does no more than record a fire: the newest time passed (`dueTime.ts`; older than a day is recorded as skipped), `automation_seen` (`at:<UTC>`) and `next_at` in one write. `AutomationFireRunner` holds a `due` fire with no run to `checkDueFire` each time it takes it up. All that can be read without waiting is one function, `refusalNow` (on, the same `rev` and approval (`approval_no`), not put away, not being changed / turned off / removed / archived (`runner.hold`, `ThreadArchiveService.isArchiving`: the fire waits), not outdated, nothing of it waiting for a person, room under `max_parallel`), asked before what it would run is read, after, and at `beforeCreate`: add a condition there, never at one of the three. Then the settings' fingerprint has to be the approved one (else skipped and `paused_reason = changed`; a check that cannot be made is a failure). Three failures in a row (`AutomationOutcomes`, counted with the fire's change of state; what a person did, skips, no room and tries do not count) turn it off; both ways of being turned off by the hub push (`automationPush.ts`, a `read` device gets the thread's number for the name). `disable` is written before the automation's lock is waited for (and bumps `off_no`, so that an `enable` asked for earlier answers 409 `turned_off_meanwhile`), then calls off fires with no run, stopping the ones at work only when asked. Turning on again records a time that had passed as skipped (`recordDueTime.ts`), and only fires of the approval that is on are started or counted. A fire is written to `automation_fires` before anything is made and runs as an ordinary workflow run in a new subthread, started by `startFromSnapshot` from the snapshot kept with it (`AutomationFireRunner`: lock order automation → thread family; the run is found by the fire's `start_request_id`, its state never copied; taken up after the steps' recovery and looked at every 60 s; no room = stays `reserved` for 10 min, a `due` fire of an issue however long, only the oldest asking again). A start asks `beforeCreate` (of `startFromSnapshot`) in the family lock, right before the run row, whether the fire is still to be started. The worktree of a fire that ends `completed` is looked at by `AutomationWorktreeCleanup` (one at a time, no lock of the automation or of a thread family; `automation_fires.worktree_cleanup`, written `pending` with the end of the fire and `removing` right before the folder goes): it is removed through `TaskCleanupService.removeStepsWorktreeWhenDue` (the same `FolderGuard` claim and `removeIfClean`) only while it is the thread's newest run, its conversations are at rest, it is on its branch, the base branch still holds `runs.worktree_base_commit`, the branch holds no commit the base's tip does not (`leftoverBranch`), and no PR is on record; then the unsent branch the run itself made (`runs.worktree_made_branch`) is dropped and `runs.worktree_path` cleared. `removed` is written only when the path is seen to be gone right before. Before a folder is taken to be gone it is looked for under the name of the in-use check too (`lookForFolder`; one that cannot be renamed back is `moved_aside`). The commits only the worktree's HEAD reflog holds are judged in `removeIfClean` (`headOnlyCommits.ts`), so a deletion keeps them too (where the caller keeps the branch, `branchStays`, what the branch's reflog holds is not counted as lost; a removal by itself counts it, since it may drop the branch; code `loose_commits`); a missing or empty reflog file keeps the folder. The deletion of an automation answers 409 `worktree_cleanup_running` while one of its folders is still being removed after 5 s. A removal cut off with the worktree no longer whole, or a `removing` left by a hub that went away over an existing folder, is `partly_removed` (also what a deletion answers for a worktree without its `.git`), and becomes `removed` once the folder is gone. The count of folders left is answered from what was last seen and refreshed in the background. A stop is waited for outside the automation's lock, and a fire stays `started` while a partner of its run is not seen to have stopped. A fire whose run was never made has its untouched subthread archived (`TRACES_OF_USE`, asked and marked in one transaction; a new table that names a thread has to be listed there or in `NOT_TRACES_OF_USE`). `DELETE /api/tasks/:id` of an automation's thread asks the same `running=stop|keep` as deleting the automation. The settings fingerprint is the run fingerprint without what varies by run (`settingsFingerprint.ts` `VARIES_BY_RUN`: add to that list, never pick fields to include) plus the automation's own; what a run would be comes from `workflows/start/describeRun.ts`. The workflow's layer is in it too. `preview` returns `contents` (`previewContents.ts`): all the fingerprint is made of that may be shown; what is left out is listed with its reason in `settingsFingerprint.test.ts`. Archiving the thread turns it off by trigger (migration 133)
        held-answers/             # [upper] an answer kept 5 s, during which it can be taken back, then given (`held_answers`, `/api/held-answers`, operator only). What differs between the things that wait is behind `AnswerSource` (`sources/`: actions, headless conversations' requests, wiki proposals, the confirmations and questions of workflow runs (`run_step`, read by `workflows/steps/waitingSteps.ts`, written by `StepRunner.decide` / `takeAnswer`, which return once written), plans and questions of runs, execution approvals of untrusted tasks); the same ID is taken once; answer and title are erased when done (docs: `docs/{ja,en}/sessions.md`)
      waiting-items/            # [upper] GET /api/waiting-items (operator only): everything that waits for the user, gathered from the answer sources at each read; `WaitingItemsWatcher` sends an empty `waiting-items:updated` when the list changes
      tasks/                    # [upper] Task, TaskStatus, ExecutionLog, SqliteTaskRepository
          execution/               # ExecuteTaskUseCase, WorkerWaiter, PromptExpander, GitInfoCollector, PushVerifier
          recovery/                # RecoverStuckTasksUseCase (startup stuck-task recovery)
          ws/                      # taskLogHandler
        windows/                  # [upper] Window, SqliteWindowRepository, WindowRespawnService
        units/                    # [upper] Unit (behavior + runtime, merged Operation+WorkerProfile), SqliteUnitRepository
        operations/               # [upper] running-execution-runs API only (GET /api/operations); no operations table
        projects/                 # [upper] Project, ProjectServer, SqliteProjectRepository/SqliteProjectServerRepository
        files/                    # [upper] FileBrowseService (browse/read/write/create/delete/rename), FileSearchService
                                  #       (rg-preferred, grep fallback), SqliteStorageSettingsRepository
                                  # Storage onboarding is resolved once from an optional validated `distribution.json` at startup; `--distribution` includes it in a hub build. Storage status probes the bucket and distinguishes unconfigured, unreachable and ready. Project storage operations use validated relative paths and folder markers; folder moves copy before deletion and are limited to 1,000 objects. See `docs/en/storage.md` and `docs/ja/storage.md` for the API and configuration.
          storage/, ws/            # MinioStorageClient + file-tail WS handler
        wiki/                     # [upper] Wiki (#788, docs/{ja,en}/wiki.md): Markdown pages with a git history under `<data dir>/wiki/{global,project-<id>-<hash>}`,
                                  #         SQLite FTS5 (trigram, and pairs of characters for shorter terms) as a rebuildable index, propose -> apply.
                                  #         `autoApply.ts` is the only place that lets a proposal in without a person, and its limits count from
                                  #         what a person last saw (`wiki_page_state`). `WikiJournal` ties each commit to its database row.
                                  #         `WikiGit` uses plumbing commands with an allow-listed environment; writes hold `wikiLock`.
                                  #         Services take a `WikiAccess` (operator / one project's session). Routes `/api/wiki/*`: operator only.
        messages/                 # [upper] messages between conversations (docs/{ja,en}/sessions.md): ledger, W-number resolution, dispatcher, notice carrier, MCP tools
        input-candidates/         # [upper] input suggestions of chats and windows (GET /api/input-candidates): InputCandidateTargetResolver (conversation/window -> server, folder, harness), overlays of the command definitions
        usage/                    # [upper] UsageService, Claude/CodexUsageCollector (token usage aggregation)
        notifications/            # [upper] NotificationBus, webhooks (agent-done), push subscriptions
          push/, ws/               # PushNotificationService, VapidKeyManager + notificationHandler
        browser/                  # [upper] CDP browser (shared server-side browser, tab snapshots, agent ops)
        supervisors/              # [base] SupervisorRegistry/Launch/Path — tui-supervisor process management
        system/                   # [upper] SystemUpdateService, DeployModeDetector, UpdateChannelResolver,
                                  #         updateScript (out-of-process self-update),
                                  #         serviceManager (ServiceManager over systemd / launchd for the hub and misao; launchd always uses user/<uid> with a Background-limited plist, moving older gui/<uid> installs)
        clients/                  # [upper] Registered clients (devices) and their hashed tokens: ClientService, `/api/clients` (UI token only), ClientConnections (revocation cuts open `/ws`)
        health/                   # [upper] GET /api/health (hub-wide flags: scopedAuthEnabled)
      shared/
        fs/                       # IFileOps, LocalFileOps (Node fs on the host), fileOpsWire (agent /api/fileops request/response)
        db/                       # Database.ts (SQLite/WAL) + migrations/ (001-083 and 089 onwards; 084-088 are not used)
  frontend/                        # React 19 + Vite + TypeScript
    src/
      components/                  # Layout, Terminal, Modal, FileExplorer, TaskLogView, etc.
        ui/                        # TabBar, TabGroup, IconButton, etc.
        workspace/                 # GlobalSettingsPanel, GlobalTasksPanel, ServersSidebar, etc.
      pages/                       # Workspace (unified), Tasks, Units, etc.
      hooks/                       # useTabPersistence, useTabGroups, useTmuxTouchScroll, useLongPress, useApi, useWebSocket
```

### Module Structure Rules
- 1機能 = 1モジュール（`modules/<name>/` 配下に routes・service・repository を同居させる）。
- 依存方向: `shared` → `tmux`/`servers`（基盤層） → `agents`/`git`/`llm`/`prompt`/`sidekicks`（中間層） → 上位モジュール
  （`tasks`/`windows`/`units`/`operations`/`projects`/`files`/`usage`/`notifications`） → `main.ts`。
  循環依存は禁止（`npm run depcruise` で検証。ルールと現状の例外は `.dependency-cruiser.cjs` を参照）。
- インターフェース（`I〜`）は実装が2つ以上ある場合のみ定義する（例: `IWorktreeService` は Local/Remote の2実装）。
- `routes.ts` は薄く保つ。リクエスト/レスポンスの変換とサービス呼び出しに徹し、ビジネスロジックは service/use case 側に置く。

## Key Technical Decisions

### Server Transport Abstraction
- Three transport types: `local`, `ssh`, `agent`
- `ServerTransport` interface abstracts command execution, file operations, tmux management
- `LocalTransport`: direct `execFile` + local tmux
- `SshTransport`: SSH shell pool with marker-based execution
- `AgentTransport`: HTTP/WebSocket to a lightweight agent process on the remote server
- Host OS (`hostProfile`, #379 P5): every transport knows `HostProfile { platform: linux|darwin|win32, arch: x64|arm64 }` of the host it
  runs on (`shared/os/hostProfile.ts`; `ServerConfig.hostProfile`, distinct from `host` = the address). A local server's is the hub's own
  (`TransportFactory.hostProfileFor`, from its `HostEnv`, never stored). An agent's is recorded in `servers.host_platform/host_arch`
  from its own report `GET /api/host` (`agent/hostRoutes.ts`, behind the token; never in `/health`) by `AgentHostRecorder` — after
  install/update and when reached with none recorded — and from the SSH preflight's `node -p "process.platform+' '+process.arch"` on install.
  NULL = an agent registered before the OS was kept = a Unix agent (existing sh paths keep working; a 404 from `/api/host` is `agent_outdated`
  and leaves it NULL). `exec(command: string)` is `@deprecated` (POSIX-only) and throws `unsupported_os` when the host is win32. misao pane
  shells are per node (`modules/tmux/misao/paneShell.ts`): the hub's shell for its own daemon, the agent's reported shell (`$SHELL`, else its user's passwd login shell) for an agent's
  (neither is an error; an agent too old to report keeps the hub's shell); a Windows agent's node opens its reported `%ComSpec%` bare (a worker is started as the window's program, #371), and so does a Windows hub's own (`hubPaneShell`, the hub's `%ComSpec%`; #380 B4a)

- Task files (#371 T2): `GET /api/host` also reports the agent's `homeDir` / `tmpDir`. `TaskTempFiles` names a task's signal / pipe / output / rules files
  from a `TaskTempServer` (`local` = the hub's tmpDir; `agent` = the agent's OS notation via `hostPathFor` + its reported tmpDir). The hub asks once per
  transport (`TransportFactory.taskTempServer` → `AgentTransport.loadTaskTempHost`, kept in memory, nothing stored; an unrecorded agent is a Unix `/tmp`) and it
  must be awaited before an agent pane stream is created. `ManagedStreamFiles(platform, allowedDirs)` judges paths by the agent's own rules (a win32 agent has no `/tmp`).
  `WorkerWaiter.readPhaseOutputFile` / `GitInfoCollector.writeRemoteFile` use `IFileOps` (a missing output file is `null`, an unreadable one throws); `GitInfoCollector.collectGitInfo`
  and `gitConfigOps` run git as an argv through `runGit` (local and remote are one path).

### A window that was not made
- A create route refusing before anything was asked of the mux answers `created: false` (`mux_kind_unavailable`), which the screen reads as "not made" (`lib/requestOutcome.ts`). A misao that only does not answer is first asked about Windows application control (`appControlBlocksMisao`: the hub's own service, or `MisaoAgentInstaller.isBlockedByAppControl` on a Windows agent).

### Local server on a Windows hub: misao only (#380 B4a)
- `hostFeatureSupport(profile, 'tmux')` (`@azito/shared`) is the one decision. `SqliteServerRepository(db, hubHost)` stamps the hub's own host on a local server's `hostProfile` when it reads it
  (never stored) and reads a `tmux` default as `misao` where tmux is closed (the row is untouched). `muxKinds.hostRunsTmux` / `supportedMuxKinds` follow it; `registerTmuxDriver` registers the tmux driver
  so a host without tmux does not `hosted` it and answers `unsupported_os` (new `MuxDriverUnavailableReason`); `LocalTransport.execMux` / `openTerminal` refuse a stray call. `TmuxHookManager` install / uninstall,
  the startup linked-session GC and the `install-status` tmux row are skipped for it (one info line at startup); `install-tmux` and `PUT defaultMux: tmux` answer 501 `unsupported_os`. Unix hubs: unchanged.
- Panes are the hub's `%ComSpec%`, bare. Create / rename / delete / send-keys / capture / the browser terminal / `tier0_mux` work. A worker (claude / codex / a command) is **not typed into a Windows pane** and no shell pane is replaced (#371): `WorkerLaunch` (`modules/agents/WorkerLaunch.ts`, built by `IAgentProvider.buildLaunch` / `ISessionStrategy.buildRespawnLaunch` / `buildWorkerLaunch`) is one definition with two renderings: a POSIX host gets `renderLaunchLine` typed into the shell (after the `cd` line, unchanged text); a Windows host (`workerStartsAsProgram`) gets the worker as **the first pane of the window it is created with**: `PaneProgram` (`{ argv, cwd, cols, rows }`, built by `agents/workerProgram.ts`) goes to `openWorkspace` / `openWindow` (`opts.program`) and `MisaoMuxClient.createWindowWithPane` hands it to `pane.open` (misao resolves `claude` -> `claude.cmd` with the child's PATH / PATHEXT and names the profile after it); the pane env is the call's `extraEnv`. Add Window (and the quick add) on a Windows host is one call: `POST /mux/workspaces[/:ws/windows]` with `launch: { command, workerType, workingDirectory }` (`SessionsRouteOptions.planNewWindowProgram`, wired in `buildServer.ts`), which answers `agentSessionId` for the window row (`POST /projects/:id/windows` takes `agent_session_id`); `launch-agent` on an existing window is `unsupported_os` on Windows. `WindowRespawnService.respawn` recreates the window, so it passes the program to that creation. Task execution (`execute` / `followUp` / restore) is built the same way (#371 T6, "Tasks on Windows" below): the worktree is made first and the window is created with the worker as its first pane. The terminal size is `tmux/terminalSize.ts` (120x40) because a Node TUI does not follow a later ConPTY resize. A command line (generic worker, the Add Window command) is split only when it is plain / `'single quoted'` words (`splitCommandLine`), else `unsupported_os`; every word of the argument list must also be free of cmd.exe's `% ^ & | < > " ! ( )` because a `.cmd` shim is run through cmd.exe (`launchArgv`; escaping on misao's side is separate work). A `~` working directory is expanded against the host's home before `pane.open`. Respawn of a window with a saved pane layout, a plain shell window with a working directory, or a generic / custom-command worker window (its command is not stored, so no launch can be rebuilt) is `unsupported_os` on Windows, refused before the window is destroyed; respawning a window a task owns works the same way (T6). The respawn destroys the old window before it creates the new one, so a program that cannot be found (PATH / PATHEXT) fails after the old window is gone, with that said in the error. The session id `planNewWindowProgram` reports is read from the split argument list and recorded only if it is a UUID. Windows CI: `scripts/smoke-misao-win32.ts`, and the `program` cases of `MisaoWindowsInstaller.misaoIntegration.test.ts`.

### SSH / agent servers from a Windows hub (#380 B4b)
- `SshClient` takes an `SshClientEnv` (`homeDir`, `platform`, `authSock`, `defaultUser`) resolved once in `wiring.ts` by `ssh/sshClientEnv.ts` (`HostEnv.homeDir` = `%USERPROFILE%`, `USERNAME` on win32, `USER`/`LOGNAME` elsewhere);
  it never reads `process.env`. Keys (`id_ed25519`, `id_rsa`, `id_ecdsa`) and `config` are under `<homeDir>\.ssh`; `IdentityFile ~/…` / `~\…` expand to that home (ssh-config returns `IdentityFile` as a list: the first is used).
  A server written without `user@` and with no `User` in the config and no OS user is an error (`No SSH user for …`), not an empty name. There is no `known_hosts` reader and no key-permission check: host keys are pinned by the hub's
  own fingerprint store (trust on first use, a changed one is refused) on every OS, and ssh2 reads the key as a buffer (a Windows ACL check would add nothing the hub acts on).
- ssh-agent (`ssh/sshAgentSocket.ts`, `resolveSshAgent`): `SSH_AUTH_SOCK` wins everywhere (socket path, `\\.\pipe\…`, or `pageant`; ssh2 1.17 takes all three). Unset on Windows → the OpenSSH agent pipe
  `\\.\pipe\openssh-ssh-agent` if it exists (the "OpenSSH Authentication Agent" service must be running; it is Disabled by default). Absent → "no agent" with a reason (`ResolvedHost.agentUnavailableReason`, logged once per reason), and the key
  files are still tried. Unset on Unix is also "no agent". `run-hub.sh` still looks for the login session's socket; `run-hub.ps1` needs nothing (the pipe name is fixed). A pipe/socket that exists but is dead makes ssh2 emit `error` (pre-existing, Unix too).
- The agent bundle always carries the **Linux x86-64** `pty.node`, whichever OS the hub runs on, together with the npm node-pty's macOS / Windows prebuilds (debug symbols dropped; one bundle serves every agent OS, so a Windows or macOS hub can also deploy to Linux, and the agent-on-Windows install still gets `prebuilds/win32-x64`). `build-agent.ts` stages node-pty's JS + prebuilds + `build/Release/pty.node` (Linux needs no `spawn-helper`) and takes the Linux binary from
  the host when that is Linux x64, otherwise from `--node-pty-linux <dir>` / `AZITO_AGENT_NODE_PTY_LINUX` (a folder with `package.json` + `build/Release/pty.node` built on Linux x64; it must be the same node-pty version as the checkout, and an ELF x86-64
  file — Mach-O / PE / arm64 are refused). Without it a Windows / macOS / arm64 host fails with the reason, never a bundle that dies at the agent's first `require('node-pty')`. `AgentBundler.ensureBuild` passes the environment on.
  The release workflow builds that node-pty once (`agent-native`) and gives it to every platform job, so all hub tarballs / the zip carry the same agent (same bundle hash).
- Archives for another host are packed in Node (`shared/fs/tarGz.ts`: ustar + PAX for long/non-ASCII names, explicit modes), never with the hub's `tar`: the agent tarball (`run.sh` and node-pty's `spawn-helper`s are 0755), the harness (`#!` files are 0755, `HarnessInstaller.transferHarness`) and the
  sidekick packages (`scripts/` is 0755, `SidekickSyncService.buildTarball`). A symlink in a tree is packed as a link entry (`lstat` + `readlink`), never followed or read: a link that points outside, dangles or loops is carried as written. The mode of an npm-package file in the agent bundle is 0644 (not the package's own) except `run.sh` and the `spawn-helper`s: everything is started through `node`. `agent-deploy/agentBundleCheck.ts` reads the tarball back (files present, `run.sh` executable and LF, `pty.node` an ELF x86-64, the macOS / Windows prebuilds present and the darwin `spawn-helper`s executable); `build-agent.ts` and
  `build-hub.ts` run it. `.gitattributes` (`* text=auto eol=lf`, repository-wide) keeps every text file LF on a Windows checkout (a CRLF `run.sh` shebang, `\r` inside shell text embedded in TS, and a different bundle hash otherwise). `bundle-hash.txt` hashes forward-slash paths, so it is the same on every OS.
- CI: `agent-native` (Linux build + `scripts/verify-agent-tarball.ts`), `agent-bundle-windows` (the bundle built on Windows from that node-pty, read back by the hub's reader and `tar.exe`), `agent-bundle-from-windows` (same bundle hash as Linux; unpacked
  with the installer's tar flags on Linux, `run.sh` executable, node-pty spawns a pty), `ssh-windows` (`scripts/smoke-ssh-win32.ts`: the runner's real sshd over loopback with a key under the hub's home, the ssh-agent pipe with no key file, a stopped agent service as "no agent",
  a changed host key refused; it restores sshd / ssh-agent / `administrators_authorized_keys`). Unit tests run the agent protocol over a real named pipe on Windows (`SshClient.agent.test.ts`).

### Shell text (ShellDialect, #379 P9)
- `shared/os/shellDialect.ts`: `ShellDialect` (POSIX sh / PowerShell 5.1) is for the two places text goes through a shell on the target — a fixed SSH bootstrap script and the line typed
  into a pane — never for ordinary commands (those are a `CommandSpec`). `shellDialectFor(hostProfile)` is the one chooser (NULL / linux / darwin → POSIX, win32 → PowerShell). `shellQuote` is the POSIX
  `quote`. Pane lines (`renderLaunchLine` / `buildWorkerLaunchCommand`, `wrapWithSupervisor`, the `cd` before a launch) take the server's dialect; a Windows worker is not a line (see Panes above)
  (`shellDialectFor(transportFactory.hostProfileFor(server))`). PowerShell `wrapScript` is the fixed `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand <UTF-16LE base64>`
  (≤ 8000 characters, `MAX_WINDOWS_COMMAND_LINE`: cmd.exe's 8191 less what starts it); a native program with arbitrary arguments is `invoke`d through a fixed `node -e` launcher given `{ file, args }` as base64 JSON (nothing is placed on the host; `node` must be on PATH).
  A Windows agent's bare cmd.exe pane works (`paneShell.ts`); a worker is started as the window's first pane (#371).
- Tasks on Windows (#371 T6; `hostFeatureSupport` has no `taskExecution` row any more). The worker is the window's first pane, so the task's worktree must exist before the window: `ExecuteTaskUseCase.execute` runs
  `createTaskWorktree` (`tasks/execution/TaskWorktreeSetup.ts`, the same step POSIX runs after the window) inside the old-window-closed / new-window span and passes `programFor(launchPlan.launch, worktree)` to `openWindow`
  (a failed window removes the worktree again); `followUp` creates a sleeping / lost window again with the resume launch (`planResumeWorkerLaunch`) instead of waking a shell window; `TaskRestoreService.restore` makes the
  worktree first and resumes the saved session as the program. `IWorkerRuntime.launch` gets `startedAsProgram` and only waits for the TUI. POSIX order and text are unchanged. The prompt envelope takes an `EnvelopeHost`
  (`resolveEnvelopeHost`, `AzitoctlPath.ts`): POSIX keeps `cat <<EOF` / `echo >>` / the bash azitoctl; Windows gets no shell syntax, only `node "<home>/.azito/harness/bin/azitoctl.mjs" signal|output|complete|questions`
  with quoted forward-slash paths (file-writing tool for the output; questions in `<output>.questions.json`; a path with `"`, `$` or a backtick is refused). `harness/bin/azitoctl.mjs` is the Node azitoctl
  (`azitoctl.test.ts` compares it with the bash one); `pushing-default/scripts/push.mjs` is the Node push (`pushScriptNode.test.ts`); `{{sidekick.dir}}` is the host's full path (`resolveSidekickDirOnHost`).
  `ensureClaudeTrust` files the project under the backslash key Claude Code uses (`claudeProjectKey`, from 2.0.50 `cli.js`). Code distribution is closed on a Windows agent by `hostFeatureSupport(profile, 'codeDistribution')` (#464).
- The harness on Windows (#371 T5) is Node, not bash: `harness/setup.mjs` (+ `harness/lib/`) and `harness/hooks/azito-hook.mjs` (skills = directory junctions, rules = copies,
  `azitoctl*.env` in the JSON-string form, owner-only ACL). `HarnessInstaller.installOnAgent` sends the files through the agent's `IFileOps` and runs `node setup.mjs` through `run` (tokens in `env`, not argv);
  the status row and `HarnessUpdater` read through `IFileOps` for every agent. POSIX keeps `setup.sh` and the bash hooks; `hookParity.test.ts` runs both hooks against one HTTP server and compares the bodies,
  `harnessNodeParts.test.ts` fails when `harness/lib/winAclScripts.mjs` drifts from `windowsSecretFileGuard.ts`. Docs: `docs/{en,ja}/harness.md` (Windows).
- Unix-only install scripts (tmux / browser runtime / harness `setup.sh` on a Unix host / misao on an agent / hub-transfer `RemoteBundleOps` / isolation doctor / agent redeploy over SSH) stay sh; each entry point starts with
  `assertPosixHost(transport.hostProfile, label, operation)` and a win32 server gets `HostProfileError('unsupported_os')`, which `mapAppError` answers as 501 `{ error: <reason>, code }` (the UI shows `error`).
  A host with no recorded OS is a Unix one. Their Windows versions are separate functions (#369 / #380); what stays closed on a Windows agent is the `hostFeatureSupport` table (tmux, code distribution and isolation #464, browser runtime #500), and removing an agent from a Linux / macOS host is #499.
- Windows agent docs (#372): `docs/{en,ja}/windows-agent.md` is the one page for it (prepare, add, what works, update, remove, limits, troubleshooting); `install-and-update.md` and the area docs link to it instead of repeating it.

- A process that is ending (#735): an ending `powershell.exe` of the user is still listed while its command line or token can no longer be read. `Test-Ended`
  (`shared/os/windowsProcessInfo.ts` `WINDOWS_PROCESS_ENDED`) leaves such a process out only when it is shown to have ended (no process has the id, or the one with the same start time has an
  exit code; looked at again for up to 2 s); anything else unreadable stops the script as before. Used by the sweeps and presence check (`windowsProcessSweep.ts`), the process records of the
  agent removal (`WINDOWS_PROCESS_RECORDS`), the hub process search (`findHubProcesses`) and the old-version tidying (`findHubVersionsInUse`). A start time is read once (`Start-Of`): a
  process that goes away meanwhile gives `$null`, and a method on it stops the script. A command line sent over SSH may have 8000 characters (`MAX_WINDOWS_COMMAND_LINE`; cmd.exe's 8191
  includes what starts it); `WindowsAgentDeployer.script` sends a longer script as a file. Real-Windows cases: `windowsProcessSweep.windows.test.ts`.

### File operations (IFileOps, #379 P7)
- `IServerTransport.files()` returns the host's `IFileOps` (list / stat / read / write / create / remove / rename / realpath): Node `fs` on the machine that owns the files, no shell,
  the same code on every OS. `LocalFileOps` (`shared/fs/`) is the hub's own and what the agent runs for each request; an agent server gets `RemoteFileOps` over `POST /api/fileops`
  (`shared/fs/fileOpsWire.ts`: Zod-validated request, the refusal in the 200 body as a `FileOpsError`). An agent registered before its OS was recorded (`hostProfile` NULL) has no such endpoint and gets
  `ShellFileOps` (the old sh commands); `AgentTransport.files()` chooses once, and a failing route is never retried through the other.
- Paths of another host are plain strings handled with `pathApiFor(platform)`; `invalidHostPathReason` refuses a Windows device path, a drive-relative path and an alternate data stream before the host is touched.
- Containment (`modules/git/PathContainment.ts`) resolves both sides on the host with `fs.realpath.native` and compares with `isHostPathContained` (the host's `relative()`, plus exact case on win32);
  `assertNewPathContained` resolves the nearest existing ancestor for a path that does not exist yet. A race with an ancestor swapped after the check remains (Node has no `openat2(RESOLVE_BENEATH)`).
- File content search is open on Windows (#370 R5a; it has no host feature, so nothing closes it): `FileSearchService` picks `rg`, else `grep` (Unix only), else `IFileOps.searchContent`
  (Node, `engine: 'builtin'`) on the Windows hub's local server and, through `RemoteFileOps` -> `/api/fileops`, on a Windows agent; hit paths are root-relative with `/` and the frontend turns them back into host paths.
  Git is open on Windows (#370 R5b; no host feature, no `assertGitSupported`): `runCommandSpec` resolves a bare `git` on a Windows host by itself (`shared/exec/windowsGit.ts` `GitLocator`, on the host that runs the spec: the hub for a local server, the agent for `POST /api/run`): PATH with the PATHEXT extensions, then `%ProgramFiles%` / `%ProgramFiles(x86)%\Git\cmd\git.exe` and `%LOCALAPPDATA%\Programs\Git\cmd\git.exe` (only `cmd\git.exe`; the PATH of a Task Scheduler agent is minimal and a winget install is not in a running process's PATH). A found path is kept (re-checked per call), a miss for 30 s. No Git for Windows: `GitNotFoundError` (`GIT_NOT_FOUND` over the agent wire), which `mapAppError` answers as 501 `{ error: <reason with `winget install --id Git.Git -e` and the searched places>, code: 'git_not_found' }`; the git routes that catch errors (`git/routes.ts`, `servers/routes.ts` branches / discover-repositories, `projects/routes.ts` discover-repositories) rethrow it. The UI shows that reason as the error of each git screen (`isGitNotFoundAnswer`). A restored file tab whose first `/servers` fetch fails shows the reason with a retry (`ServerStatusProvider.serversError`) instead of loading forever.
- New code that touches files on a server uses `transport.files()`, not `transport.exec(<sh string>)` (`execStringRatchet.test.ts` counts what is left).

### Resource guard (#531)
- `modules/servers/resources/ResourceGuard`: `measure()` returns `{ measurement, unavailable }` (5 s cache, shared in-flight). Where the values come from is decided by the host's OS (`hostProfileFor`):
  linux / darwin / an agent with no recorded OS keep the sh `MEASURE_COMMAND` (darwin's "available" is the reclaimable set, not `os.freemem()`); a **win32** host (the hub itself, or an agent) is measured with
  Node (`shared/os/hostResources.ts`: `os.totalmem/freemem`, `fs.statfs` of the `%SystemRoot%` drive). An agent serves it at `GET /api/host/resources` (`agent/hostResourcesRoutes.ts`, behind the token, not in `/health`);
  an older agent's 404 is `agent_outdated`. Windows has no loadavg, so `loadPerCore` is `null` there and only the load judgement is skipped (the memory one still runs; thresholds are unchanged).
- A server that cannot be measured has `measurement: null` and `unavailable.reason`: `agent_outdated` / `unreachable` / `timeout` / `failed`. `check()` still lets the operation through (fail-open), but
  `ResourceStatus.skipped` carries the reason: it is logged once per reason per server, appended to the task's execution log (`resource_guard_skipped`, shown by `TaskLogView`), and returned as `resourceCheck: { skipped }` by the window / session creation APIs.
  The UI shows it as the grey `unknown` health level ("not measurable (reason)"), never as red; `getWorstHealth` orders critical > warning > unknown > healthy.

### Agent Server Type
- Lightweight Node.js agent deployed to remote servers via SSH bootstrap
- Auto-install: bundles server code, copies via SSH, runs via nohup
- Auto-update: checks version hash, redeploys if changed
- Token-based authentication between hub and agent
- Uses HTTP REST for commands + WebSocket for terminal/file streaming
- DB migrations: 021 (agent server columns), 022 (agent bootstrap status)
- Windows agent (#369 A2): `AgentInstaller.install` branches on the preflight's OS to `WindowsAgentDeployer` (SFTP + PowerShell
  EncodedCommand over SSH; the Unix sh bootstrap is untouched). The bundle is unpacked by `tar.exe` into `%USERPROFILE%\.azito\agent\<version>\`
  (owner-only folder, no symlink: the task names the version folder), the settings go to an owner-only `agent.env`, and the service is a
  Task Scheduler logon task (`AzitoAgent`, Q2's `buildTaskXml` + `SchtasksClient` run on the host through `windowsSshRunner`) that starts
  `conhost.exe --headless node.exe --env-file=<agent.env> <entry>` (no console window; Windows 10 1809+): the agent runs only while that user is
  logged on. A reinstall is transactional (`WindowsDeployment.commit/rollback`: the previous task XML, `agent.env`, same-version folder and
  running state are kept aside until the new agent answers). `windowsFirewall.ts` checks (and, when the
  SSH session is elevated, adds) the inbound rule first. `AZITO_WIN_AGENT_TASK_NAME` / `AZITO_WIN_AGENT_DIR` / `AZITO_WIN_AGENT_PORT`
  (`windowsAgentConfig.ts`, resolved in `app/wiring.ts`) move the task, folder and port for a trial. The agent skips tmux hooks on win32, relays misao over its named pipe (A3, above) and writes `AZITO_AGENT_LOG_FILE`. Agent update (#372) runs the install's transaction (`windowsAgentUpdate.ts`: deploy, start, health, commit / rollback) with the agent's current token, holds the per-server lock so `AgentRecoveryWatchdog` cannot restart the agent mid-update, and keeps only the current and previous release folders (`WindowsAgentDeployer.pruneOldVersions`; a folder in use stays and is retried at the next update). Agent removal (#372): `POST /api/servers/:name/agent/uninstall` (`agent-deploy/agentUninstallRoutes.ts`, operator only, Windows agents only — 501 `unsupported_os` for the rest, #499; never deletes the row) runs `WindowsAgentDeployer.uninstall` (`windowsAgentUninstall.ts`) under the host and server locks: the task (only one that has a single Exec action equal to what the install writes, `agentTaskAction`, with the host's own node.exe), `~\.azito\agent`, and with `removeMisao` the misao task (`misaoTaskArgumentsOf`, shared) and folder (left in place, with the reason, when it is a hub's — the `AzitoHub` task's folder, or a hub process running without that task — or no task started it). AZITO stops no process itself (the task is ended; a process still running from the folder keeps the folder and is reported by pid and path; for misao, whose daemon outlives its task (ending the task does not end it, measured on Windows CI), the daemon is asked to stop through its own pipe (`misao.exe stop` of the recognised task's release) only when Windows says the process serving the task's pipe is a `misao.exe` of the user's own whose program lies under the folder (`misaoHolderScript` / `decideMisaoStop`); in any other case nothing is stopped and the step fails with the way to stop it by hand. "Uses the folder" = the process's program or command line contains the folder in any spelling — `/` or `\`, any case, long or 8.3 form, or its part below the home — and a process of the user's own whose program or command line the host did not give also stops the deletion; other users' processes are out of reach) and removes no firewall rule (it lists the rule with its Name and the command; the UI keeps the steps of a successful removal and, after the row is deleted, shows what was left in place — the rule and its command, a misao that is a hub's — in a dialog with a Close button and copyable commands). Each step answers `done` / `absent` / `failed` / `skipped`; links are never followed. The UI (`DeleteServerPanel`) removes the host first and deletes the row only on success.

### Subagent Delegation
- Worker delegation can route by worker type; per-task overrides are stored via `024_subagent_config`
- The `IAgentProvider` registry (`modules/agents/registry.ts`) is the single source of truth for agent/model definitions (codex shown as gpt-5-codex)
- `PromptModuleLoader` injects rule files (`harness/prompt-modules/rules/*`: common/typescript/php/ai-antipattern) and design/review/UI principles into subagent prompts; `025_inject_prompt_modules` controls injection
- `023_worker_extra_args` stores extra CLI args; worker launch command is derived from workerType + model + extra args

### Sidekick Package (Issue #263 Phase 4)
- **Sidekick** (new meaning, name freed up in Phase 3) = a Claude Skill-style skill package: a directory with a required
  `SKILL.md` (flat `key: value` frontmatter, no YAML lib — self-parsed) + optional `scripts/` + `references/`
- Two-layer resolution: builtin (`harness/sidekicks/`) + user (`data/sidekicks/`, overridable via `AZITO_SIDEKICKS_DIR`,
  resolved once at startup). Same name → user layer wins; `SidekickPackageLoader.list()` tags each entry with
  `layer`/`overridesBuiltin`. mtime-based caching (directory mtime for add/remove, per-`SKILL.md` mtime for edits)
- `renderSidekickBody()` expands `{{task.*}}`/`{{project.*}}`/`{{module.*}}`/`{{sidekick.dir}}`/`{{sidekick.name}}` via
  the existing `expandPromptTemplate`; script file contents are never template-expanded (values reach scripts only via
  env vars/args, to avoid injection)
- CRUD via `/api/sidekicks` (`SidekickPackageService`): POST scaffolds into the user layer; PUT copy-on-writes a
  builtin package into the user layer before editing; DELETE only removes the user-layer copy (reverts to builtin, or
  fully removes a user-only package); builtin-only DELETE is rejected
- 6 builtin packages ship in `harness/sidekicks/`: `planning-default`/`implementing-default`/`reviewing-default`/
  `testing-default`/`pushing-default` (bodies originally matched the final `phase_prompts` seed after migrations
  through 038; since Issue #263 Refine D they intentionally diverge — the seed-comparison migration's own expected
  seed constants are unchanged, but the shipped bodies no longer carry `PHASE_COMPLETE`/`QUESTIONS_JSON`/`TEST_FAILED`,
  see "Execution protocol envelope" below) and `issue-default` (no phase tag — a general-purpose package, ported from
  `harness/skills/azt-issue/SKILL.md`). `pushing-default` additionally
  ships `scripts/push.sh`: it commits and pushes the worktree's **current work branch** (never checks out; fails on
  detached HEAD), then creates a PR with `--head <work branch>`. Env vars: `AZITO_COMMIT_MESSAGE` (required),
  `AZITO_PR_BASE` (optional PR base; omitted → gh repo default), `AZITO_PR_BASE_FROM` (source branch to create a
  missing PR base from, via a remote-only ref push), `AZITO_SKIP_PR`, `AZITO_PR_TITLE`, `AZITO_PR_BODY`. The SKILL.md
  body keeps the same template variables (PushVerifier checks `git ls-remote --heads origin <work branch>` +
  `gh pr list --head <work branch>`); completion signaling is now added by the execution envelope, not the body
- `039_export_edited_phase_prompts` migration: compares each `phase_prompts.prompt` row against the known seed final
  form; unedited rows do nothing (builtin package takes over), edited rows are exported once to
  `<user-layer>/<phase>-default/SKILL.md` (never overwritten if already present). `enabled` is intentionally ignored
  when comparing — phase enable/disable is out of scope for the package format (deferred to Phase 5)
- This phase does **not** change the existing `phase_prompts`-based rendering path (`RenderSkillPromptUseCase`,
  `PhasePromptRenderer`) — that replacement is Phase 5
- Harness skills (Issue #263 Phase 7): `/azt-sidekick <name> [task_id]` executes any Sidekick package on demand via
  `GET /api/sidekicks/:name?render=1`; `/azt-summon` scaffolds a new Sidekick from the current conversation via
  `POST /api/sidekicks`. `azt-plan/implement/review/test/push` remain thin wrappers over `/api/phase-prompts`
  (server-side resolves the Unit's `phase_config` Sidekick); `azt-issue` is now a thin wrapper fetching
  `issue-default` (the implementation body lives there, not in `azt-issue/SKILL.md`). `/azt-mission
  [--parallel] <taskId|#issue>...` is the way into a batch: it makes sub-threads from the issues, shows the preview of
  `batch-standard` and starts it once the user agrees, then says what waits; where that cannot be done (an old hub, another
  machine, different projects, tasks that are not sub-threads of one thread) it says why and follows the Unit method kept in
  `references/unit-method.md` (a mission integration branch, a PR per task, one mission→base PR, final merge left to the user)
- **Execution protocol envelope** (Issue #263 Refine D, `modules/prompt/executionEnvelope.ts`): a `SKILL.md` body
  describes capability only, never the completion/question/test-failure signaling protocol. `stateMachineEnvelope()`
  (used by `PhaseLoopRunner` via `renderForStateMachine`) and `skillEnvelope()` (used by `RenderSkillPromptUseCase`
  via `renderForSkill`) each append that protocol on top of the rendered body, gated by
  `signalCapabilitiesForPhase(phase)`; the standalone `/api/sidekicks/:name?render=1` path applies no envelope at all

### Headless conversations (#782, v0.14.0 S1)
- `modules/sessions/` (ledger, delivery, routes) + `runner/` (a separate process per conversation that owns `claude -p` stream-json; bundled as `azito-runner.cjs`) + `shared/sessionRunner/` (wire and file formats). Everything on the conversation's machine goes through `IRunnerHost` (`LocalRunnerHost`; an agent server is S4). Runners are started in one place, `SessionRunners.start` (conditions: `assertMayStart`).
- Questions and permission requests (S2): `requests/` (`SessionRequests`, migration 092). Written down before shown, answered once, sent until the runner confirms (`request_answered`); `pickerReader` is for terminal windows only.
- A message is recorded before it is sent and handed to `claude` at most once; when that cannot be told the turn is `broken` and is never re-sent by itself. The conversation text is not stored (the harness transcript is the record). Docs: `docs/{ja,en}/sessions.md`.
- `claude` of a chat is given what a window the user opens is (`AZITO_URL`, `AZITO_PREFIX`, `uiTokenEnvForServer`; `SessionsDeps.claudeEnv` -> `LaunchRequest.env` -> the spec), never the webhook token or the hub's own environment (`runnerEnv.ts`).
- Harness (the program that runs the AI; only Claude Code): what differs per harness is asked of it, never written into the common side (`harnessBoundary.test.ts`). The hub's part is `harness/` (arguments, launch signature, server readiness, transcript reader), the conversation machine's is `host/harness/` (process identification, program, environment; also in the agent bundle). `sessions.harness` with an unknown name is listed and opened; starting, sending, forking and opening in a CLI answer 409 `harness_unsupported`. Inside the runner and in what reads its records, a line is read only as the common events (`shared/sessionRunner/harness/`: one `HarnessReader` per harness, used by both sides; `harnessReaders.ts` by name), and the program is driven through `HarnessDriver` (`runner/harness/`; `RunnerSpec.harness`, absent = `claude`; an unknown one starts nothing). `HarnessDriver`'s optional members and the schedule list become `welcome.features`. `runner/testing/perTurnHarness.ts` (a process per message, tests only) keeps the common side fit for both forms. The wire names `source: 'claude'`, `claude_exit`, `claudePid`, `claudeStartMs` stay, whatever the harness. The CLI side is the harness's optional `terminal` (command line, default folder, folder trust, `workerType`); a harness without it answers `terminal_unsupported` (`terminalOf`). Requests to an agent name the harness (absent = `claude`; `host/harness/hostHarnesses.ts`); one not every agent runs (`everyAgentRunsIt`) is asked for first (`harness-home`) and the start's answer is checked. Adopting a terminal window is still Claude Code's. For a harness other than Claude Code every connection to a runner checks the name in `welcome` (`SessionRunners.connect`; a runner that stays after being refused is not connected to again). A conversation a CLI has of a harness without a `terminal` here comes back only through `unseenHandback.ts` (no window, no process; its record is not read), also when its server is removed. The screen reads `hasTerminal` of the conversation.

- A terminal window's conversation is moved into a chat by `AdoptWindow` (`GET/POST /api/windows/:id/session`, `modules/sessions/`): everything is checked first, then it is written down as a conversation the CLI has and taken back by `SessionHandoff.toChat`; the row is removed only when nothing was ended. ID and folder come from the SessionStart hook (`windows.claude_reported_session`, migration 115) or the command line, never from a guess; `movableToChat` on a project's windows says which ones "chat" moves. `terminal/cliBusy.ts` judges the screen, the record and the Bash tool's shells.

### Chat mode conversation logs (Issue #361)
- `modules/transcripts/`: `TranscriptReader` (sync; Claude/Codex JSONL parsing, runs on the machine that owns the files) is
  wrapped for the hub as the async `TranscriptSource`: `LocalTranscriptSource` (hub's own `~/.claude`/Codex dir) or
  `AgentTranscriptSource` (HTTP to the agent). `TranscriptSourceProvider.forServer(server)` picks per server
  (`local` -> hub files, `agent` -> agent API, anything else -> `null` = `unsupported_server`)
- The agent serves its own readers at `/api/transcripts/:agent/sessions[/:id/{meta,entries,tail}]` (`agent/transcriptRoutes.ts`,
  registered after the token `onRequest` hook, `agent/authHook.ts`). No endpoint takes a file path; `entries` is offset/before
  ranged. HOME / `CLAUDE_CONFIG_DIR` / `CODEX_HOME` are the agent process's own. Changing it changes the agent bundle
  (agents update via the normal version-hash redeploy; an older agent yields `agent_outdated`)
- `WindowSessionResolver.resolve()` does session resolution (window/task link -> cwd match, process start-time gate) for agent
  servers too; `ps` goes through `transport.exec`, pane pids through the mux driver. Unresolved reasons: `unsupported_server`,
  `no_recent_session`, `agent_unreachable` (offline / breaker open), `agent_outdated`. `GET /api/transcripts/:agent/:id`
  takes `windowId` to pick the window's server (503 `agent_unreachable`, 501 `agent_outdated`). Activity probing
  (`getActivityStatus`) stays local-only. Isolated servers are not special-cased: docs/{en,ja}/isolated-execution.md section 8

### Pictures and files of a conversation (#613)
- A `media` block (`mediaId`, name, sniffed type, size, state) stands for an image of a record or an attached file; bytes are never in a list of entries. The readers make it (`transcripts/media/`): images by `img:<conversation>:<subagent>:<line offset>:<record key>:<position>`, attachments by `att:<folder>/<stored name>` in `asShown`, after the block of references (`stripReferenceBlock`) has been taken off.
- Which attachment folders may be read is decided by the hub (`sessions/attachmentFolders.ts`, `session_windows`) and only the names are sent (to an agent too: no path is ever accepted). Attached paths are taken out of the text only at the start or end (`@azito/shared` `attachmentText.ts`, shared with the screen).
- Bytes: `GET /api/sessions/:id/media-url` / `windows/:id/media-url` -> `GET /api/media/*` (`sessions/ConversationMedia.ts`, looked up again at every read). Only PNG / JPEG / GIF / WebP by content are served as themselves; everything else is an attachment download, with CSP `sandbox`.

### Token Usage Tracking
- `UsageService` aggregates Claude/Codex token usage from local JSONL session files (`ClaudeUsageCollector`, `CodexUsageCollector`)
- Exposed via `GET /api/usage`; rendered in the header `UsageDropdown`

### Webhooks
- `POST /api/webhooks/agent-subagent` receives authenticated subagent refresh signals for the current parent session.
- `POST /api/webhooks/agent-done` receives agent completion notifications (validated request body); shared `AZITO_WEBHOOK_TOKEN` required
- `POST /api/webhooks/agent-activity` receives event-driven agent activity signals (`{serverName, sessionName, windowIndex, windowName, paneIndex, event: 'start'|'stop'}`)
  from the Claude Code `UserPromptSubmit`/`Stop` hooks (`harness/hooks/azito-activity.sh`, wired by `setup.sh --server-name`); same
  `AZITO_WEBHOOK_TOKEN`. `AgentActivityMonitor.recordHookSignal()` resolves the signal against the `windows` table and, when matched,
  flips that key's state immediately (Tier 1), bypassing the sliding-window heuristic (Tier 2) until either a crash-failsafe
  (foreground pane reverts to a bare shell without a Stop signal) or the window disappears clears the hook state
- `POST /api/webhooks/agent-interaction` receives pending-answer signals (`azito-interaction.sh` = Notification hook, no question
  text, no ID; `azito-question.sh` = PreToolUse hook (matcher `AskUserQuestion`), with the AskUserQuestion `tool_input` and the call's
  `tool_use_id` as `toolUseId`), which drive `InteractionMonitor` and the chat question card. **The screen is the truth for what the chat
  answers.** The window's screen is read on a timer (`watchQuestionScreen`, every 4 s per window holding a question) and the picker the
  question's pane shows now is read as a structure (`transcripts/pickerReader.ts` `readQuestionPicker`: header, question text, the numbered options between the last top rule and the key hint, and a
  fingerprint: a SHA-256 of the raw lines from the top rule to the key hint, cursor mark `❯ ` of the option rows being the only thing left out). The card shows that picker (the hook's content is only the fallback when the screen cannot be read, and
  for several questions), and the number sent is the number the screen draws. The answer (`window-signal` `action: 'answer'`) carries the key, the picker's `fingerprint` and the question's `toolUseId` (when it has one); just before the digit the pane is
  read again and the digit is sent only when the fingerprint of the picker shown now equals the one received and the number is within that picker's options (`WindowInputService.verifyAnswerScreen`); otherwise nothing is sent: 409 `question_screen_changed`
  (carries the picker read again, the card is replaced and the user chooses again), 503 `question_screen_unreadable`, 400 `option_out_of_range`. The question is answerable only when the screen's picker is one question, single select
  (`shape: single_select`: a lone `☐` header, no check-box rows, both items Claude Code adds - `Type something.` / `Chat about this`, which are never options; several questions, check boxes, other forms are shown and answered in the terminal) and the pane is known;
  the hub's content only vetoes (several questions, multi select, previews). **The ID does not decide where a digit goes**: it tracks and closes the question (a `tool_result` with the ID in the transcript - `getSessionTailState().askUserQuestions`,
  main conversation only, and only when the transcript is the window's current conversation - closes it; absence from a list, a cut list or `held: unknown` never does) and the chat's answer must match the monitor's question by ID (409 `question_not_current`); a question with no ID
  (an older hook) is answerable once its picker is read and its pane known. A picker never seen is not closed by a screen that is not the picker, nor by time; a picker seen and now certainly gone, or every pane being a bare shell (no Stop), closes it; a screen that cannot be read never closes
  one, and after 3 unreadable looks the card turns into a pointer to the terminal (`screen_unreadable`). After a hub restart the one unanswered `tool_use` at the end of the transcript is tied to the one pane that shows a picker (`questionTranscriptSync.ts`; several waiting calls or panes: not taken up).
  What remains: the race between the check and the key, and two different questions drawn exactly alike. Full spec of the activity tiers, hook profile resolution (`AZITO_PREFIX`) and the question
  lifecycle: `docs/ja/activity-detection.md` (canonical) / `docs/en/activity-detection.md`

### Worker
- Runs in tmux pane via `send-keys`
- Long text (>500 bytes) sent via `tmux load-buffer` + `paste-buffer`
- Auto-approve confirmation prompts (y/n, Continue?, etc.)
- Worker types: claude (--dangerously-skip-permissions), codex (--dangerously-bypass-approvals-and-sandbox), generic
- The prompt body never goes through the pane (#532): `PromptFileDelivery` writes it to a task temp file (`azito-prompt-<taskId>-<nonce>.md`, through the host's `files()`) and
  `TuiWorkerRuntime.sendPrompt` types one shell-harmless line that names the file (`AZITO prompt file. ...: <path>`; a path with any shell-special character is refused). Before that the
  screen is read (`runtime/workerScreen.ts`): a Claude/Codex dialog (trust, bypass, Codex update prompt) or a pane back at a shell stops the task with `worker_not_ready: <reason>` and nothing is typed.
  Codex is launched with `-c check_for_update_on_startup=false`, and its worktree is trusted in `$CODEX_HOME/config.toml` (`agents/codex/ensureCodexTrust.ts`, appended section only) when the worktree is made
- Codex's shared background server (0.164.0+) is avoided with `--no-daemon`, added only where the codex that starts takes it (`codex --no-daemon --help` succeeds) (#944, `agents/codex/noDaemon.ts`; the arguments are read by `codexArguments.ts`, shared with the message delivery's process check: no flag for a non-conversation subcommand, `--remote`, or a line that cannot be split): a POSIX line asks its own shell (`$(codex --no-daemon --help … && echo --no-daemon)`);
  a Windows host is asked through `transport.run` and the codex asked is started by its full path (`probeNoDaemon.ts`, so `programFor` takes `run`). Recorded / displayed lines (`renderRecordedLine`) carry neither.

### Worktree Service
- `IWorktreeService` interface abstracts git worktree operations (create/exists/remove/getBranch/getDiff/getPrUrl)
- `RemoteWorktreeService`: the only implementation, for `local` servers too (`WorktreeServiceFactory.create(transport)`): git runs through `transport.run` (argv, no shell) and file operations through `transport.files()`; paths use the host OS rules (`hostPathFor`), a leading `~` / `~\` is resolved against the host home by `resolveGitPath` (`runGit` does it for `cwd` and `-C`); paths are checked with `assertGitPathArg`, branch names with `assertSafeBranch`
- `WorktreeServiceFactory`: wraps the server's transport (local/ssh/agent alike) in a `RemoteWorktreeService`
- Worktree creation fails fast: on failure, task is set to `failed` status (no fallback to original directory)
- Optional `branchName` parameter: user-specified branch checks for existing branch before creating; auto-generated branch always recreates
- A work branch is read only as `refs/heads/` then `refs/remotes/origin/` (`git/namedBranchRef.ts`) and refuses `HEAD`, `origin/…`, `refs/…`, another remote's branch names and commit IDs. A base is read as: branch here → `origin`'s → another remote's → tag → commit ID (`heads/x`, `origin/x`, `HEAD` too), so a branch wins over a tag of its name. A new worktree is checked to be on its branch before it is recorded
- Removing a task's worktree goes through `tasks/FolderGuard.ts`: kept while anything that stays works in it (windows of what is being removed count while they are on their server). Meanwhile nothing begins there — the same `assertStays` is asked by `windowRepo.add/update`, `guardMuxClient` (`cwd` / `program.cwd`), `createTaskWorktree`, the workflow start and conversations. A window is brought back (respawn, wake, restore) only through `FolderGuard.resuming`, which refuses a folder being removed and holds the saved ones meanwhile
- Writes made after a task is gone must not fail: `execution_log` inserts nothing for a missing task, and execution loops run under `ExecuteTaskUseCase.followLoop` (never an unhandled rejection)
- Deleting a project (`app/projectClosing.ts`): stop Unit starts (`ExecuteTaskUseCase.startSettled` waits for one still starting, which takes back its own window) → `stopProject` + `stopAndLetGo` → `SessionPutAway.endForDeletion` (ends, never archives; a CLI at work is not ended) → `removeStepsWorktreeOf`. Unit worktrees and windows are left and listed (`leftBehind`); 409 deletes nothing, and `evenIfUnreachable` passes only an unreachable server
- `skipPr` option: when enabled, pushing phase skips PR creation (commit+push only), `verifyPushCompleted` skips PR existence check
- SSH code:0 detection: `RemoteWorktreeService` uses `hasGitError()` to detect `fatal:`/`error:` in stdout/stderr (SSH transports always return exit code 0)
- Stale worktree recovery: when `git worktree add` fails with "already used by worktree", extracts the stale path, prunes or force-removes, then retries
- Post-creation verification: `assertWorktreeSuccess()` confirms worktree directory actually exists after creation

### Task Execution (pipe-pane based)
- `tmux pipe-pane` streams pane output to a file with ANSI stripping (`sed -u`)
- `PaneOutputStream` monitors the file via `fs.watch` + polling
- Unique markers per phase: `AZITO_DONE_<taskId>_<nonce>`, `AZITO_QUESTIONS_<taskId>_<nonce>`
- `QUESTIONS_JSON` structured output for agent questions (parsed as JSON)
- `PaneClassifier` provides LLM-based fallback classification when markers are not detected
- `LlmContentExtractor` extracts plan markdown from pane output via LLM
- Design doc: `docs/task-execution-design.md`

### Terminal Handling
- **Linked sessions**: Each browser tab creates `tmux new-session -t <source> -s <unique>` to allow independent window selection across tabs
- **Resize guard**: ResizeObserver skips fit when container < 10px (prevents 0-size on hidden tabs)
- **WebSocket auth**: one-time `ticket` query parameter (see "Client tokens")
- **WebSocket modes**: `terminal` (node-pty / agent proxy), `task-logs` (EventEmitter), `events` (notification stream), `file-tail` (agent-process WS, streaming file content)

### Startup Task Recovery
- `RecoverStuckTasksUseCase` が起動時に非終端タスク（planning/implementing/reviewing/testing/pushing/in_progress）を自動検出・復旧
- local サーバーのみ対象（v1）。ペイン生存確認 → done-marker 検査 → resume or advance
- `in_progress`（follow-up 中断）は execution_log から最後の phase_prompt を検索してフェーズを推定
- done-marker の signal ファイル（`/tmp/azito-pipe-<taskId>-sig-*.log`）で完了判定。完了済みは次フェーズへ前進、未完了は現フェーズ再実行
- pushing 完了済みは `review` に直接遷移（PR 重複防止）
- 同時 resume は最大3件、`app.listen` をブロックしない（fire-and-forget）

### Database
- SQLite (better-sqlite3) with WAL mode
- Migration files in `packages/server/src/shared/db/migrations/`
- DB path: one file per **generation** (`shared/db/generation/generations.ts` is the one place: `CURRENT_GENERATION`, the first migration of each, `REWRITTEN_BY_CURRENT_GENERATION`). Generation 1 = `<project-root>/data.db` (v0.13 and before), 2 = `data.g2.db` = a copy of 1 with migrations 090 and later. An older generation's content is never written
- Opening: `openHubData` is the one entry (run lock `hub-run.lock` -> old-location import -> build: copy by SQLite backup -> migrate -> checks (`checks.ts`; add a release's own there) -> rename). The older files are held `locking_mode=EXCLUSIVE` while the hub runs. Change detection: a content hash (`contentHash.ts`), skipped while size and mtime of the file and its WAL are unchanged. A migration (090+) that changes existing data must name it in `REWRITTEN_BY_CURRENT_GENERATION`, or the content check stops the build
- After an upgrade, startup recovery, agent / harness updates, watchdogs (`app/startLiveWork.ts`) and the routes in `modules/system/generation/executionGate.ts` wait for a confirmation (`ConfirmationGate`). **A new route that starts an agent or a run belongs in that list**. Names made from a task's number outside the database come from `shared/resourceNames.ts` (`g2-<id>`: worktree, branch, window, temp files; `task-<id>` is the older generation's and is only read, or reused when the task recorded it). The locks on older generations and `hub-run.lock` are held by a child process (`lockHolder.ts`: opening the file in the hub would drop a POSIX lock). Both changed + confirmed = the hub serves only the question (`app/choiceServer.ts`). Starting and typing are also refused at the mux clients (`guardMuxClient.ts`: a new `IMuxClient` method must be classified). The installed `azito` script delegates to the bundle's `cli.sh` / `cli.cmd`. CLI: `azito db status|prepare|confirm|choose`, `azito rollback` (docs: `docs/{ja,en}/install-and-update.md`)
- A rollback inside one generation keeps the file: an older version then writes rows without the columns and tables that later migrations added, and those migrations do not run again. What such rows need before they are read is filled in by `completeOlderRows.ts` each time the database is opened (`openDatabase`). A migration whose column the code cannot do without needs a line there
- Current migrations: 001-083, 089-096, 098-114, 115, 116, 117, 118, 119, 120, 121, 122, 123, 124, 125, 126, 127, 128, 129, 130, 131, 132, 133, 134, 135, 136, 137, 138, 139, 140, 141, 142, 143, 144, 145, 146; the next one is 147 (a number between 115 and 129 that is missing here belongs to another issue: check before taking it; 084-088 and 097 are not used) (146 `tasks.created_by_session_id`: the conversation that made a sub-thread, 145 `runs.default_profile` / `run_steps.reason_parts`: the profile a run was started with and a step's reason with the hub's words and an agent's apart, NULL = not known, 144 `automation_fires.worktree_*` and `runs.worktree_base_commit` / `worktree_made_branch`: clearing the worktree of a finished fire, 143 `run_steps.push_base` / `files` / `untracked_files`: what a push step added and left out, and what a read-only step found changed, 142 `run_steps.push_check` / `push_told`: the hub's check of a `verify = "push"` step, 141 `run_items.skipped_at`, `run_item_attempts.merged_at`: when a sub-thread was gone on without or taken in, for the thread activity, 140 `automation_fires.unattended_author_id` / `rerun_of` / `took_key` (a rerun that ends with no run gives its issue back), the triggers of 139 limited to `due` fires, and allowed authors kept by name alone dropped, 139 automations over issues: `baseline_target` / `read_failures` / `read_retry_at`, `automation_fires.rev` / `answer_id`, and the triggers that call off waiting fires and give an issue back, 138 `run_steps.batch_head`, `run_items.seen_head`, `run_item_attempts.conflict_files` / `remerge_asked`: merging a batch, 137 `automations.approved_view_json` / `approved_at` / `approval_no` / `off_no` and `automation_fires.approval_no`: what a person was shown when they turned it on, and which approval a fire is of, 136 `run_items.decision_answer_id`: the answer a person gave about an item, and `run_steps.stop_requested`: a stop asked of a batch, 135 automation fires: number, snapshot, outcome, 134 `run_items` / `run_item_attempts`: the sub-threads of a `threads` step, 133 `automations`, `automation_seen`, `automation_fires`, 132 `run_steps.stop_pending`: a called-off partner not yet seen to have stopped, 131 `runs.start_request_id` / `start_request_hash`: the request that started a workflow run, 130 `sessions.cli_record_conversation`: which conversation `cli_record_offset` is a place in, 129 `runs.read_only_baseline` / `sessions.no_file_tools`, 128 `runs.approval_round`: the number of each wait for an execution approval, 127 `thread_references.artifact`, 126 `run_steps.decision_answer_id`, 125 `sessions.create_request_id` / `create_request`: the request that made a conversation, so that sending it again makes no second, 123 answer IDs: `wiki_proposals.answer_id`, `runs.decision_answer_id`, `held_answers.actor_class` / `actor_id`, 122 `run_steps.choice`: the answer of an evaluate step, 121 held answers, 120 actions, 119 thread notes: one current Markdown note per thread and the latest 20 bodies, 118 thread references: what a thread points at (issues, pull requests, files, …), kept in step with the task and its runs, 117 thread archive and conversations: a trigger restores what was archived with a thread, 116 threads and their conversations: `tasks.thread_origin` / `title_from_main`, `sessions.archived_with_thread`, 115 what Claude Code last reported of a terminal window, 114 schedules handed over from the CLI, 113 `run_steps.command_text` / `runs.worktree_planned_branch`, 112 `session_windows`: the windows a conversation has been open in, 111 step reports: `run_steps.report` / `report_turn` / `asked_again` / `note`, `sessions.for_step` / `last_result` / `schedules_left`, 110 `run_steps`, 108 servers.max_chats, 107 runs.engine ('legacy' | 'steps'), 106 conversation messages `notified_via`, 104 session title source, 103 execution profiles copied from Units, 101 conversation messages, 100 session number, 098 terminal side of a conversation, 094 wiki, 095 session tokens, 093 runs / run snapshots / `run_id` on a run's records, 092 pending requests, 091 headless sessions, 099 push subscription client, 096 `pairing_codes`, 090 `clients` / `client_tokens`, 089 file upload settings and staging records, 082 storage_settings.configured, 083 window Claude configuration directories, 081 window label source, 080 server host profile `host_platform`/`host_arch`, 023 worker extra args, 024 subagent config, 025 inject prompt modules, 026 task target branch, 027 pushing target branch, 028 deduplicate project windows, 029 task summary, 030 agent session id, 031 task skip pr, 032 task working directory, 033 pushing prompt skip pr template vars, 036-038 Sidekick redesign split/rename, 039-041 Sidekick package export/phase-config/tags, 042 merge Operation+WorkerProfile into Unit, 043 agent turns, 044 agent watches, 045 server mux runtime, 046 remove orchestrator mode, 047 task current phase, 048 unit type column, 049 worker runtime, 050 window supervised, 051 resource guard settings, 052 project secrets, 053 browser tab snapshots, 054 ssh host fingerprint, 069 window mux ref, 070 supervisor launch pane ref and watch normalize, 071 agent watches window_id, 072-073 mux_ref kind fixes, 074 herdr navigation lock, 075 remove herdr remnants, 076 pending follow-up, 077 server default mux (servers.default_mux split from mux_runtime), 078 normalize misao window rows (mux_ref kind misao, tmux_target `<workspace>:<window id>`, duplicate rows merged), 079 merge duplicate `type=local` servers into one (rows re-pointed, `server_aliases` keeps the old names for webhooks / saved tabs for one release, #313))

### Client tokens (#778)
- `azt.client.<clientId>.<secret>` (only sha256 is stored; returned once). `Principal` class `client` with `scope` `operator` | `read`. Managed by `/api/clients` and `azito client add|list|revoke` (the CLI calls the running hub, so that revoking also cuts open WebSockets)
- `operator` scope passes every route and WebSocket mode the UI token does, except client management (`requireUiTokenOperator`). It is not a boundary against the device's owner: a terminal on the hub can read the UI token
- `read` scope: the routes whose line in `packages/contract/src/access.ts` says `read: true` and `/ws?mode=events` only. A client's refusal is enforced in compat mode too (`routeAuth.ts` `STRICT_CLASSES`)
- The auth hook is `app/authHook.ts`, the `/ws` check `app/wsAuth.ts`
- Revoking / re-issuing cuts the client's `/ws` sockets and HTTP requests in progress (`ClientConnections`), and a `preHandler` checks the token again after the body was read
- A `read` client gets project repository URLs without credentials (`modules/projects/visibleTo.ts`); a new route added to the read list must be checked for stored secrets the same way
- A thread title that follows a chat is an excerpt of the conversation: a `read` client gets `#<task id>` (`modules/tasks/visibleTo.ts`, also the events socket and agent activity) and 404 for a chat / thread row that never ran; `agent-session:waiting` carries it no chat name; a chat's CLI window is `W-<number>` to it (`modules/windows/visibleTo.ts`: every answer that carries a window's `label`); a branch of such a task is named by number (`generateTaskSlug`). A new way of sending a task title or a window label to a `read` client, or of putting a title outside the hub, goes through these
- A registered client cannot register another one, so pairing codes come only from a screen signed in with the UI token or `azito pair`
- Pairing (#779, `modules/clients/PairingService`, migration 096): one active code at a time (8 symbols of 30, 5 min, once, sha256 only). `POST /api/pairing/claim` is the one token-less route (exact path in `app/apiAuthScope.ts`); wrong entries are limited per peer (`PairingAttemptLimiter`, in memory; loopback peers are told apart by `X-Forwarded-For`) and per code (20). The code goes into a URL only as a fragment (`#pair=`). Screen: Settings → Devices (`components/settings/devices/`), `GET /api/auth/me` says whose token is in use
- WebSocket tickets (#781): the screen never puts a token into a `/ws` URL. `POST /api/ws-ticket {mode}` (`app/wsTicketRoute.ts`) issues a one-time, 30 s ticket bound to the principal and the mode, kept in memory (`shared/auth/WsTicketStore`, no table); revocation drops it. A task token gets none. The DevTools URL carries a 60 s one issued by `GET /api/browser/devtools`. `?token=` is accepted through v0.14. New screen sockets use `openSocket` (`frontend/src/api/wsUrl.ts`)
- The frontend clears its stored token on `operator_required` only when it is a task token; a client keeps it and gets `ClientRefusedError`. A view a `read` client cannot fetch is wrapped in `components/ReadScopeGate`
- A `read` device also sends no such request: `GET /api/auth/me` gives it `readableRoutes`, and the `api()` helpers refuse everything else locally (`api/readScope.ts`, set by `AuthSelfProvider` before the app mounts), so polling leaves no audit rows. `AuditLogService` collapses a client's identical `route_auth.denied` for an hour (everything else 30 s)
- A browser already signed in that opens `#pair=` is asked before it becomes the new device (`components/PairingOffer`); Settings → Devices names two roles, on the screen only: a management client (signed in with the UI token) and sub-clients (registered devices), and changes a browser from one to the other (`BecomeSubClientDialog`, `BecomeManagementDialog`; the UI token is checked with the hub before the device token is given up)
- A browser whose key becomes a `read` one deletes everything it kept that is not listed in `frontend/src/lib/conversationStorage.ts` (a new `localStorage` / `sessionStorage` key has to be listed there as kept, rewritten or forgotten; its test scans every `setItem`). The mark in `lib/browserScope.ts` says which key the hub's answer was for (`ui` / `task` / `client:<id>`, never the secret; any token put in place drops it). Writers of drafts, history and the outbox check `conversationWritesClosed()` (true only when the key in use is known to be `read`), so an old tab cannot write them back. A device token whose scope was never learnt draws nothing of the app until `/api/auth/me` answers (retried 1, 2, 5, then 10 s; a 404 opens as before)
- A device token's 60 days are the browser's only (`frontend/src/api/token.ts`); a sub-client may choose no expiry (stored as `NEVER_EXPIRES`, a number so that earlier versions read it as valid), at pairing or in Settings → Devices. The UI token always keeps the 60 days
- A push subscription records the client that registered it (migration 099, `push_subscriptions.client_id`); revoke and re-issue delete them (`ClientService` `ClientRegistrations`)
- The screen's ticket request is aborted after 10 s (or when the caller gives up) and counts as a dropped connection

### SSH (Tailscale)
- Persistent shell pool with `\x02AGENTMGR_B/E` markers for command execution
- `none` auth support (Tailscale SSH)
- `user@host:port` format supported

## Frontend

### Unified Workspace
- Single `/workspace/:id` route serves as the primary UI
- Global pages (Projects, Tasks, Units, Settings) are tabs within the workspace
- `TaskDetail.tsx` removed — task details shown inline in workspace TaskPanel

### Tab Groups (Chrome-style)
- Tabs are grouped by project with colored headers
- `useTabGroups` hook manages group state (collapse/expand, auto-expand on tab select)
- Group headers stay visible via sticky overlay when scrolled out of view
- Tab dropdown menu (▾) always visible for quick navigation
- Active tab auto-scrolls into visible area (100ms delay for group expand)
- Drag & drop reordering within and between groups

### Global Search
- `components/search/GlobalSearch.tsx` (palette) + `lib/globalSearch/` (index); data comes from `useWorkspaceCatalog`, opening goes through `useCrossProjectNavigation` (both mounted in `Layout`). The only user-configurable key is `search.open` (`lib/hotkeys/bindingsStorage.ts`, Settings → Keyboard). See `docs/{ja,en}/workspace.md`

### Terminal Mode (xterm.js)
- Dynamic import of @xterm/xterm
- FitAddon, WebLinksAddon
- WebSocket to `/ws?server=X&target=Y&cols=C&rows=R` (legacy). Terminal mode also accepts `windowId=<id>&pane=<ordinal>` (registered window) and `ref=<formatMuxRef>&pane=<ordinal>` (by MuxRef); `target=` is a compatibility fallback
- **Pane numbers**: a terminal ref, `:ordinal` and `pane=` are the **ordinal** (1-based position). tmux's `pane_index` (from 0 by default) appears only in tmux target strings and is typed `MuxPaneIndex` in the frontend, so it cannot be passed as an ordinal; turn one into the other through a listing. AZITO sets `pane-base-index 1` on the windows it makes.
- Touch swipe scrolling via `useTmuxTouchScroll` hook (converts touch gestures to synthetic WheelEvents for xterm.js viewport)
- Mobile quick action buttons (Enter/Tab/Esc/Ctrl+C/Arrow Up/Arrow Down) shown when viewport <= 768px

### File Preview
- `StorageFilePreview`: image preview on file selection in FileExplorer
- PDF preview support via embedded viewer
- Mobile: clicking image preview closes sidebar

### Pane Session Recovery
- `TmuxClient.checkPaneExists`: lightweight pane alive check via `list-panes`
- `GET /api/tasks/:id` includes dynamic `paneAlive` flag (true/false/null)
- `POST /api/tasks/:id/recover-session`: resumes agent via `claude --resume <session-id>`
- TaskPanel polls pane status every 30s; shows recovery button when pane is lost
- Session ID validated as UUID to prevent command injection

### Task UI Enhancements
- `TaskRefBadges`: displays task ID, Issue number, and PR number as badges in task list/kanban
- Task summary: extracted as JSON after task completion, stored in `task_summary` column
- Agent session ID: saved on task creation (`agent_session_id` column) for session recovery
- `skipPr` toggle in task create/edit form: skips PR creation in pushing phase
- User-specified branch name field (when skipPr enabled): uses existing branch or creates from base
- Window Remove in ProjectSettings auto-closes associated terminal tabs
- Cross-project task lookup: TaskPanel falls back to `allTasks` when task not found in current project scope
- Per-task working directory override: `workingDirectory` field in task form overrides project server's default directory (migration 032)
- Unit default subagent config display: when subagent override is unchecked and a Unit is selected, shows the Unit's default Review/Implement subagent provider and model
- Pushing prompt template improved: `pushTaskDescription`, `pushRules`, `pushOutput` template variables replace `pushMode` for clearer skipPr support (migration 033)

### Mobile UX
- `useTmuxTouchScroll` hook: converts touch swipe gestures to synthetic WheelEvents with inertia/momentum scrolling, applied to Terminal and XTermView
- `useLongPress` hook: 500ms long-press detection for mobile context menus, exports `longPressStyle` to suppress text selection
- Long-press context menus in ServersSidebar: server, session, window, and pane rows support long-press to open context menus
- `useContextMenu` `showAt(x, y, items)` method: programmatic context menu positioning for touch coordinates
- TabBar `onTabLongPress` prop: enables long-press context menu on tabs
- Kanban board multi-line title wrapping with `-webkit-line-clamp: 2` for better mobile readability
- Mobile detection: `window.matchMedia('(max-width: 768px)')` with reactive MediaQueryList change listener

### Agent Reinstall
- ServerDetailPanel "Reinstall" button for `aztHarness` and `agent` dependencies (with confirmation dialog)
- ServersSidebar context menu "Reinstall agent" option for agent/SSH servers

### Task Status: `waiting_input`
- When an agent asks questions via `QUESTIONS_JSON`, task enters `waiting_input` status
- Questions displayed as structured UI (select/text inputs) in TaskPanel
- Submit answers via `POST /api/tasks/:id/answer`
- After submission, task resumes automatically (follow-up loop detects additional questions)

## API Patterns
- All routes return camelCase JSON
- Request bodies accept snake_case (for historical reasons in some endpoints)
- Session cache: 5s TTL for tmux session listings
- Who may call a route is its line in `packages/contract/src/access.ts` (one per route, contracted or not): `registerRoute` takes the task access from it and the `read` clients' list is derived from it. A new route needs a line (`contractRatchet.test.ts` compares the list with what the server registers; `app/compatOpenRoutes.txt` is what a task key still passes in compat mode)
- File APIs (path containment enforced via `assertDirectoryContained`/`assertPathContained`; write/create/delete/rename
  reject targets outside the project's `workingDirectory`, and delete additionally rejects `.git` and the root itself):
  - `GET /api/servers/:name/files?path=&showHidden=` (listing)
  - `GET /api/servers/:name/files/content?path=` (content, returns sha256 hash)
  - `GET /api/servers/:name/files/download?path=` (download)
  - `POST /api/servers/:name/files/upload` (multipart, streamed; `/upload/check`, `/upload/directory`; `modules/files/upload/`):
    the file is written in pieces (`IFileOps.writeUploadChunk` → `commitUpload`) to `.azito-upload-*.part` beside its destination,
    on local and agent hosts alike. Limit: `GET/PUT /api/files/upload-settings` (default 100 MB, 1–1024 MB). Each multipart route
    passes its own `fileSize` limit; the plugin default (50 MB) is not raised. Staging files are recorded in `upload_staging` and only recorded ones are
    ever swept. Upload state on screen lives above the panels (`FileUploadProvider`, in `Layout`); an upload keeps the server / root / destination it was started with.
    Storage uploads go through a temporary file (`storage/receiveStorageUpload.ts`), not memory; its limit is validated to 1–500 MB (`@azito/shared` `uploadLimits`)
  - `PUT /api/servers/:name/files/content` (save; requires `projectId`; optimistic-lock via `baseMtime`/`baseHash`
    unless `force: true`)
  - `POST /api/servers/:name/files` (create file/directory), `DELETE /api/servers/:name/files` (delete),
    `PATCH /api/servers/:name/files` (rename via `newName`)
  - `GET /api/servers/:name/files/search?q=&project_id=&root=&case=&whole_word=&regex=&include=&exclude=` (rg-preferred,
    grep-fallback content/name search)
  - `GET /api/servers/:name/git/diff?path=&base=&commit=&scope=&includeUncommitted=` (uncommitted / base-branch
    merge-base / commit diff scopes)
  - `GET /api/servers/:name/git/worktrees?project_id=` (worktree list for the root switcher, joined to tasks)
- Directory autocomplete: `/api/servers/:name/directories?path=`
- Agent routes: `/api/agent/*` (authenticated via `X-Agent-Token` header)
- Process list (#371): `transport.listProcesses()` is the one way to list a host's processes (pid / ppid / startMs / executable / commandLine / rssBytes; `shared/os/processList.ts`). Unix runs `ps` and Windows `Get-CimInstance Win32_Process` (PowerShell EncodedCommand, FILETIME start times), both as a `CommandSpec`; an agent serves it at `GET /api/processes` (an older agent without it is read through `/api/run`, or its shell route when its host is unrecorded)
- Task answer: `POST /api/tasks/:id/answer` (submit question responses)
- Task recovery: `POST /api/tasks/:id/recover-session` (resume agent session)
- Task deletion: `DELETE /api/tasks/:id` (cleans up tmux window, worktree, temp files)
- Usage: `GET /api/usage` (aggregated Claude/Codex token usage)
- Webhooks: `POST /api/webhooks/agent-done` (agent completion notifications, shared `AZITO_WEBHOOK_TOKEN`)
- Install status: `/api/servers/:name/install-status` (dependency install detection for ServerDetailPanel)
- Branch search: `GET /api/servers/:name/branches?working_directory=` (optional working directory override for branch listing)
- Units: `/api/units` CRUD + `execute`/`follow-up`/`stop`/`approve-plan`/`logs` (merged Operation+WorkerProfile — behavior + runtime; Issue #263 Refine B)
- Chat attachments: `POST /api/windows/:id/attachments` (multipart, one file; `preHandler: requireOperator('windows.attachment')`, so a task token is refused in compat mode too; `modules/windows/WindowAttachmentService`): the window is looked up before the body is read (404), then the file is written to `<host user's home>/.azito/attachments/w<windowId>/<time>_<random>_<name>` (whitespace in the name becomes `_`) through the window's server `files()`. The home is `TransportFactory.hostHomeDir(server)`, resolved at the service's entry: the hub's `HostEnv.homeDir` for a local server, `GET /api/host` `homeDir` for an agent (`AgentTransport.fetchHomeDir`; an agent that cannot report it, or has no owner-only `createOwnerOnly` file op, is 501 `{ error: 'agent_outdated' }`, never a guessed folder). `windowAttachmentFolder.ts` makes `attachments` and `w<id>` owner-only (`IFileOps.create(..., { ownerOnly })`: 0700 on POSIX, the profile's ACL on Windows; a separate `createOwnerOnly` wire op, like `writeOwnerOnly`) and, before anything is written or removed, refuses (409 `{ error: 'unsafe_folder', problem }` (`problem`: `link` / `not_directory` / `missing` / `open_permissions` / `outside` / `permission_denied` / `cannot_create`; the paths and the host's wording go to the log only)) a folder that is a link / junction (`stat` without following), not a directory, open to group/others (POSIX), or whose real path (`assertPathContained`) is not inside `attachments`; the real path of the window folder is what is written and cleaned. Answers `{ path, name, size }`; `path` is absolute in the form `<home>/.azito/attachments/<folder>/<stored name>` also where `~/.azito` is a link (that form is what tells an attachment apart in a message). 25 MiB limit (413 `{ error: 'too_large', maxBytes }`), empty file 400 `{ error: 'empty' }`; on each upload, files of that window's folder named like a stored attachment (`<time>_<8 hex>_<name>`) and older than 7 days by the host's own clock (the written file's mtime is the reference; failure is only logged) are removed, nothing else. Not removed when the window is deleted
- Window operations (5-A): `DELETE /api/windows/:id/kill`, `PUT /api/windows/:id/rename`, `POST /api/windows/:id/panes`,
  `GET /api/windows/:id/panes/:ordinal/capture`, `POST .../send-keys`, `POST .../zoom`, `POST .../unzoom`,
  `PUT .../rename`, `DELETE /api/windows/:id/panes/:ordinal` — windowId-based pane routes
- Ref-based window operations (5-A): `/api/servers/:name/mux/windows/:ref/{kill,rename,panes,...}` — same operations via MuxRef for unregistered windows
- `GET /api/windows/pane-loading-state` accepts `?windowId=` in addition to `?server_name=&tmux_target=`
- Operations: `GET /api/operations` (currently running execution runs — `{ unitId, taskId, target, windowId? }[]`; no operations table anymore)
- misao windows (a window whose `mux_ref.kind` is `misao`; a local server hosts tmux and misao windows side by side —
  `MuxDriverRegistry.resolve(server)` returns a `RoutingMuxClient` that routes each call by the ref's kind / the pane handle's
  shape and merges server-wide listings; `servers.default_mux` only decides where new windows are created and is separate from
  `servers.mux_runtime`, which only selects the tmux binary `system`/`managed` — migration 077; the API still reads the legacy
  `muxRuntime: 'misao'` as `defaultMux: 'misao'` for one release): no tui-supervisor (`shouldSupervise(..., windowKind)` is false for
  misao windows). `GET /api/servers/:name/sessions` stamps each session with `kind`; `?detail=1` returns `{ sessions, unavailable }`
  where `unavailable` lists the hosted muxes that could not be listed (their windows are kept, not treated as deleted). The daemon's `pane.state` events (`MisaoPaneStateEvents` → `MisaoActivityBridge`, first pane of a window only) drive
  `tier0_mux` through `recordMuxSignal()`; the Rust core does report `blocked` (from its agent profiles), and a `tier0_mux` working/idle row on a
  misao window is still confirmed against the window's first-pane screen (resolved from `mux_ref`, no title pre-check) and refined to
  blocked with `refinedBy: 'tier2_title'`. The three hooks send `misaoPaneId` (from `$MISAO_PANE_ID`) instead of tmux fields when
  `$TMUX_PANE` is absent; Diagnostics rows carry `mux: { status, decidedBy?, at }`.
  See `docs/{ja,en}/activity-detection.md` §13
- Activity diagnostics: `GET /api/debug/activity` (read-only Tier attribution per window — `decidedBy`
  (`tier0_supervisor`/`tier0_mux`/`tier1_hook`/`tier2_title`/`tier3_heuristic`/`tier4_probe`/`none`) plus the supervisor /
  hook / probe material and the last announced transition; rendered in Settings → System「稼働検知診断」).
  `refinedBy: 'tier2_title'` は「Tier 0 が idle と判定した行を Tier 2 の画面分類が blocked へ精緻化した」印
  （claude は AskUserQuestion 選択中もタイトルが idle グリフ `✳ ` のままで、タイトルしか見ない supervisor が
  idle を報告するため）。精緻化された行は稼働（blocked）のまま残り、完了遷移は発行されない。Tier 0 が沈黙して
  いるキー（supervisor 再接続直後など）では Tier 2 自身が同じ画面確認を行い、`decidedBy: 'tier2_title'` /
  `state: 'blocked'` として同じ結論に達する（idle → blocked の一方向のみ。working への昇格はしない）。
  画面確認は blocked / not_blocked / unknown の3値で、unknown（capture-pane 失敗・tmux スナップショット取得
  失敗）は「blocked でない」ではなく直前 tick の状態を最大30秒保持する。コスト面では、再描画のない
  （`window_activity` が進んでいない）ペインは再キャプチャせず、キャプチャはサーバー単位で最大4並列。
  Tier 判定・タイミング定数・reason・サーバータイプ別対応範囲の全仕様は `docs/ja/activity-detection.md`
  （正本）/ `docs/en/activity-detection.md` を参照
- Sidekick tags (Issue #263 Refine A): `tags: string[]` replaces the old single-value `phase:` frontmatter field. The five
  phase names are special-cased as "phase tags" (a Unit's `phaseConfig` can only assign a phase to a Sidekick carrying
  that tag; `isDefault` requires at least one phase tag); any other tag is free-form. `/azt-sidekick` accepts multiple
  names in one invocation and runs them in order

## Development Notes

### Running Tests
```bash
npx -w packages/server vitest run          # Unit tests (vitest 4.1.8)
npx -w packages/server tsc --noEmit        # Server type check
npx -w packages/frontend tsc --noEmit      # Frontend type check
npm run depcruise                          # Module dependency direction / circular dependency check
npm run e2e                                # Playwright E2E (activity detection suite; local only, not in CI)
```

From a shell that AZITO opened (a hub's pane), clear what it injects: `env -u MISAO_SOCKET -u AZITO_UI_TOKEN npx -w packages/server vitest run`.
A `*.tmuxIntegration.test.ts` file calls `useIsolatedTmux()` (`src/test/isolatedTmux.ts`): never drive the default tmux socket from a test.

`npm run e2e` builds the frontend + tui-supervisor, then runs `e2e/` against a throwaway hub instance:
temp `AZITO_DATA_DIR`, random free port, and an isolated tmux server via `TMUX_TMPDIR` (the host's tmux,
:3001 and :5173 are never touched). Agents are scripted fakes — no LLM is launched. First run needs
`npx playwright install chromium`. The server honours `AZITO_E2E_FAST_INTERVALS=1` to shorten the activity
monitor's *observation* periods only (probe refresh / cache TTL); judgment thresholds are unchanged and the
variable has no effect when unset.

`e2e/specs/chat.spec.ts` covers a chat from the screen (trust, streaming, question and permission cards, stop, a hub restart, Open in CLI and back) with a scripted `claude` (`fixtures/chatHub.ts`: `runner/testing/fakeClaude.js`, a home of its own for the windows' shells); `e2e/specs/devices.spec.ts` covers
registering devices with a pairing code, a `read` device and revoking, one browser context per device. A UTF-8 locale is needed by tmux (the chat spec sets it).

`e2e/specs/misao.spec.ts` covers the misao runtime (settings switch, window creation, terminal
attach, task execution with the scripted `fake-agent/task-agent`, activity detection via `pane.state`,
daemon-down notice). It starts its own `misao serve` from a temp dir (`e2e/fixtures/misaoDaemon.ts`, never the
resident `~/.misao` daemon) and a hub with `MISAO_SOCKET` pointing at it (without `misaoSocket` the harness points it at a non-existent temp socket, so a hub never reaches the resident daemon)
(`Harness.start({ misaoSocket })`, `fixtures/misaoTest.ts`). It needs the misao **binary**: `MISAO_CLI` names the executable (a v0.3.0 release
binary, or `target/release/misao` of a misao checkout, which is the default `~/workspace/misao/target/release/misao`); without it the spec is
skipped with a reason. The `*.misaoIntegration.test.ts` files read the same `MISAO_CLI` (`shared/misaoTestBinary.ts`); the CI job "misao integration tests" fetches the pinned linux-x64 binary (`scripts/fetch-misao-binary.ts`) and runs `vitest --project misao-integration` on it. The
existing tmux specs and `fixtures/test.ts` are unaffected. Docs: `docs/{ja,en}/misao.md`.

### Adding a Migration
1. Create `packages/server/src/shared/db/migrations/NNN_description.ts`
2. Import in `Database.ts` and add to `migrations` array
3. Export: `version`, `description`, `up(db)` function
4. 084〜088 は v0.13.0 の RC（開発ブランチ）を入れた DB に別の意味で適用済みのため使わない（089 は使用済み）。次の番号は 147。115〜129 で `migrations/` に無い番号は他のイシュー用で、空いている 097 も使わない。ファイルを見て確かめる

### E2E Test Task (State Machine Flow)
```bash
./scripts/create-test-task.sh <project_id> <unit_id> [PORT]   # default PORT=3001
```

### Adding a New Worker Type
1. Create `packages/server/src/domain/worker/XxxWorker.ts` implementing `IWorker`
2. Add to `WorkerFactory.ts`
3. Add to `WORKER_MODELS` in `packages/server/src/infrastructure/llm/LlmClient.ts`
4. Add to frontend `WORKER_COMMANDS` in Unit forms

## Environment
- Server: WSL2 Ubuntu 24.04, Node.js v24.14
- tmux 3.4
- Tailscale for multi-server SSH (none auth)
- Codex CLI (flat-rate plan)
- Claude Code CLI available
- vitest 4.1.8 (CVE-2026-47428/47429 patched)
