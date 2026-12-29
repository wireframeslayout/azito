# Security Configuration & Environment Setup Guide

## Scope of this document

After the security hardening work (Phases 0–3), AZITO automatically manages security settings. The UI token (`AZITO_UI_TOKEN`) is auto-generated when not set. Manual configuration is only required for MinIO credentials if you use file storage. This guide covers two paths:

- **[Migrating an existing environment](#migrating-an-existing-environment)** — bring a running AZITO installation up to date
- **[Setting up a new development environment](#setting-up-a-new-development-environment)** — start from a clean checkout

For installation from release bundles, see [Installation and Updates](install-and-update.md).

## Summary of changes

| Change | Impact | Action required |
|---|---|---|
| API / WebSocket now require authentication | Unauthenticated requests get 401; WS gets `close(1008)` | `AZITO_UI_TOKEN` is auto-generated. Use `azito token show` (release installs only) to view it, enter on first browser access. Set it in env to use a fixed token |
| Bind address defaults to `127.0.0.1` | Not reachable from LAN / Tailscale | Set `AZITO_BIND` if needed |
| CORS restricted to an allowlist | Browser access from unlisted origins fails | Set `AZITO_ALLOWED_ORIGINS` if needed |
| MinIO credentials are mandatory | `docker compose up` fails | Set credentials in the root `.env` |
| harness token delivery changed | `/azt-*` skill API calls return 401 | Re-run `setup.sh` on every server |
| DB secret columns are encrypted | `data/master.key` is generated automatically | Back up the key file |
| SSH host key TOFU verification | SSH connections are refused when the host key changes | Reset the fingerprint if the change was intended |
| agent token delivery changed | Existing agents keep working in the old form | Reinstall to migrate (optional) |
| Branch name / path boundary validation | Values containing special characters are rejected with 400 | Fix the offending task values |
| harness distribution split (Issue #28 Phase B) | `~/.azito/azitoctl*.env` no longer carries `AZITO_UI_TOKEN`; a new `~/.azito/operator.env` holds it instead | Re-run `setup.sh`; run `azito auth doctor` to check for drift |

## Environment variable reference

There are **two** env files with different roles. They are easy to confuse.

| File | Read by | Purpose |
|---|---|---|
| `packages/server/.env` | AZITO server (`tsx watch --env-file-if-exists=.env` / systemd `EnvironmentFile`) | Server behavior |
| `<repo root>/.env` | `docker compose` (its default env file) | MinIO credentials |

Both are git-ignored. Templates live in `.env.example`.

### `packages/server/.env`

| Variable | Required | Default | Description |
|---|---|---|---|
| `AZITO_UI_TOKEN` | No | auto-generates `$AZITO_DATA_DIR/ui-token` | Token for API / WebSocket auth (the operator's full-power credential). Resolution order: env -> file -> auto-generate. Use `azito token show` to view, `azito token rotate` to rotate. For source checkouts, check `packages/server/.env` or `data/ui-token` directly. `azito token rotate` auto-updates the local `~/.azito/operator.env` and the MCP token in `~/.claude/settings.json` (only if already present). **It does not touch `~/.azito/azitoctl*.env`** (Issue #28 Phase B — that file must never carry this token) |
| `AZITO_DATA_DIR` | No | repo root (`data.db`, `data/*`) | Persistent data directory. When set, `data.db`, `master.key`, `vapid-keys.json`, `ui-token`, `webhook-token`, `browser-profile/`, `sidekicks/` are consolidated under this directory (mode 700). Required for versioned directory deployments |
| `AZITO_BIND` | No | `127.0.0.1` | Listen address. `0.0.0.0` and `::` are explicitly rejected. Use a Tailscale IP for remote access |
| `AZITO_ALLOWED_ORIGINS` | No | `http://localhost:5173,http://localhost:3001` | Comma-separated origins allowed by CORS and the WebSocket Origin check |
| `AZITO_WEBHOOK_TOKEN` | No | auto-generates `$AZITO_DATA_DIR/webhook-token` | Shared token for hooks / agent-signal / supervisor. Resolution: env -> file -> auto-generate |
| `AZITO_MASTER_KEY` | No | auto-generates `$AZITO_DATA_DIR/master.key` | Encryption key for DB secret columns (64 hex chars). Takes precedence over the file |
| `AZITO_SIDEKICKS_DIR` | No | `$AZITO_DATA_DIR/sidekicks` | User-layer Sidekick package directory. Defaults to `sidekicks/` under `AZITO_DATA_DIR` |
| `AZITO_VAPID_SUBJECT` | No | `mailto:admin@example.com` | Contact that push notifications are sent with: a `mailto:` address or an `https:` URL (`mailto:` may be left out). With a malformed one, iPhones, iPads and Safari on a Mac get no notifications |
| `AZITO_PUBLIC_URL` | No | none | URL that supervisors and remote agents use to reach the hub. Set to `https://<MagicDNS>` when using `tailscale serve` |
| `AZITO_MUX_RUNTIME` | No | `system` | Server's tmux runtime (`system` / `managed`) |
| `AZITO_UNIT_TYPES_DIR` | No | `data/unit-types` | User-layer UnitType TOML definition directory (the built-in layer `harness/unit-types/` is always loaded) |
| `AZITO_HARNESS_PREFIX` | No | none | Identifier appended to the remote harness path when installed via the UI (`~/.azito/harness-<prefix>`). With a prefix, install the harness with that prefix on every POSIX agent / SSH server and every Windows agent; a host that has only the unprefixed `~/.azito/harness` stops the task with an error asking you to install the harness again from Setup |
| `AZITO_RELEASE_REPO` | No | `wireframeslayout/azito` | GitHub repository used for update checks and downloads |
| `AZITO_GITHUB_TOKEN` | No | none | GitHub PAT to avoid API rate limits during update checks |
| `PORT` | No | `3001` | Server port |

### Root `.env`

| Variable | Required | Description |
|---|---|---|
| `MINIO_ROOT_USER` | **Yes** when using MinIO | `docker compose up` fails if unset |
| `MINIO_ROOT_PASSWORD` | **Yes** when using MinIO | Same. Use a sufficiently long value |

---

## Principal separation (operator / task)

Issue #28 introduces a `principal` model that distinguishes *who* is calling the API: an
**operator** (a human, or a browser session / CLI acting with full authority) versus a **task**
(an autonomous agent running inside a worktree, scoped to its own resources). This section
explains the credentials each side gets and the harness distribution split (Phase B) that keeps
the operator's full-power token out of files that task-side processes read.

### Credentials by principal

| Principal | Credential | Where it lives |
|---|---|---|
| operator | `AZITO_UI_TOKEN` | Browser session storage, or `~/.azito/operator.env` (only if a human explicitly `source`s it) |
| task | `AZITO_TASK_TOKEN` | Injected only into the tmux pane env of the task's own worker window, by the hub, at window (re)creation time |

`azt-*` skills look for `AZITO_TASK_TOKEN` first and fall back to `AZITO_UI_TOKEN`, so the same
skill works whether it's invoked from inside a task pane or from a human's manually-started
terminal.

### What each principal can use

Who may call each API route is declared in one list, `packages/contract/src/access.ts` (CI fails on a route that is not in it).

| Kind of route | UI token | `operator` device | `read` device | Task key (`AZITO_SCOPED_AUTH` on) | Task key (compat mode) |
|---|---|---|---|---|---|
| Lists and state (`read: true`) | yes | yes | yes | no | yes (recorded) |
| Routes opened to tasks (below) | yes | yes | task detail only | its own task's | yes (another task's is recorded) |
| Registering and revoking devices (`/api/clients`) | yes | no | no | no | no |
| Operator only in compat mode too (`always: true`) | yes | yes | no | no | no |
| Everything else (operator) | yes | yes | no | no | yes (recorded) |

- Routes opened to tasks: a task's detail, creating a child task, a phase prompt, uploading to the project's storage, the Sidekick list and bodies, and the shared browser's open / close-group. The list and open / close-group limit a task to its own inside the route.
- Operator only in compat mode too: updating the hub (`POST /api/system/update`), installing / starting / updating misao, removing an agent, confirming the DB generation, changing the upload limit, headless conversations (`/api/sessions*`), chat attachments, the Wiki (`/api/wiki/*`), WebSocket tickets (`POST /api/ws-ticket`, refused by the route itself).
- Besides reading, a `read` device can ask who it is (`GET /api/auth/me`) and get a ticket for the notification WebSocket. Issuing and checking pairing codes (`/api/pairing-codes`) takes the UI token, like registering devices.
- The key of a conversation (see [Wiki](wiki.md)) opens `/api/mcp` only, and nothing else can use that route.
- "Recorded" means the call would be refused with the setting on. It is kept in the audit log as `route_auth.would_deny`, so you can check before turning it on.
- Routes that take no API token check something of their own: webhooks (the webhook token), agent-signals (the turn's nonce), media and the DevTools frontend files (short-lived signed URLs; 24 hours for DevTools), `/ws` (`ticket` or `token`; a `read` device gets notifications only), `/api/pairing/claim` (the pairing code), `/api/health` (nothing).

### Chats and the UI token

The `claude` of a chat the user opened is given the UI token (`AZITO_UI_TOKEN`) as a window is, on the hub's machine and on agent servers. For an agent server it is also written, briefly, to that server's start file (readable by its owner only, removed once read). A chat with **No prompts** can do approvals (a task's execution, a Wiki proposal, registering a device) without asking; choose **Ask first** if you do not want that. Task workers and isolated servers are not given it, as before. What the conversation key (`AZITO_SESSION_TOKEN`) can do is unchanged.

### MCP blocking scope

Agent processes launched in a task's worker window (`is_primary = 1`) receive flags that block
access to the `azt-mcp` MCP server (Claude: `--strict-mcp-config`, Codex:
`-c mcp_servers.azt-mcp.enabled=false -c mcp_servers.azt-mcp.command=azt-mcp-disabled`; the second keeps a host without a registered azt-mcp loadable, #522). This prevents a task agent from reaching the
full-authority API surface through the operator's `AZITO_UI_TOKEN`-carrying MCP server.

User-added windows (`is_primary = 0`) do **not** receive these blocking flags. These windows
are interactive development sessions that need MCP server access. However, non-primary windows
attached to a task with `inputTrust = 'untrusted'` are blocked until execution is approved
(`approve-execution` with a matching fingerprint). If the task or its settings cannot be
resolved, blocking is applied (fail-closed).

Note (Codex): on a host where `azt-mcp` was registered by hand with a `url` (streamable_http)
transport, the `command` override above conflicts with it and Codex fails to load its config with
`url is not supported for stdio`, so task workers do not start (`azt-mcp` stays unusable; the
failure is on the safe side). To fix it, remove the `url`-style `[mcp_servers.azt-mcp]` from
`~/.codex/config.toml` (under `CODEX_HOME` if set) and, if needed, register it again in the
harness's stdio form (what `harness/setup.sh` / `setup.mjs` add with `codex mcp add`).

### Per-device tokens

For how to use it, see [Registering devices](devices.md).

Besides the UI token, each device can be registered with a token of its own. Devices signed in with the UI token keep working.

```bash
azito client add <name> --scope <operator|read> --kind <browser|mobile|desktop|cli|other>   # the token is shown only once
azito client list
azito client revoke <id>                                                                 # immediate; open connections are cut
```

Run it on the hub's machine while the hub is running (from a source checkout: `npx tsx packages/server/src/main.ts client ...`).

| Scope | What it can do |
|---|---|
| `operator` | Everything the UI token can, except registering, revoking and re-issuing clients |
| `read` | Lists, status and notifications while the screen is open (no push notifications, terminal, files, conversations or execution logs) |

### Registering with a pairing code

Instead of copying a token to a new device, register it with a short code.

1. Get a code from Settings → Devices → Add device on a screen signed in with the UI token, or run `azito pair [--scope <operator|read>]` on the hub's machine. A screen signed in with a device token cannot issue one.
2. Open the hub on the new device and enter the code under "Pairing code". Opening the shown address (`https://<hub>/#pair=XXXX-XXXX`) fills it in. The code travels in the URL fragment, so it does not reach server logs.

A code is 8 characters (30 symbols without the easily confused ones, about 39 bits), lasts 5 minutes and works once. Issuing a new code voids the previous one. After 5 wrong entries a peer waits 5 minutes, and after 20 in total the code is voided. Only its hash is stored.

When the connection comes from loopback (behind `tailscale serve`, for instance), peers are told apart by `X-Forwarded-For`. **Limit:** a program on the hub's own machine can write that header, and so dodge the per-peer wait, make another peer wait 5 minutes, or use up a code so that a new one has to be issued. Guessing is still bounded by the 20 tries per code and its roughly 39 bits. Counting all of loopback as one peer would instead make it easy for anyone behind the proxy to void the code for everyone.

A screen signed in with the UI token is a "management client"; a registered device is a "sub-client". A management client becomes a sub-client with "Change to a sub-client" on the Devices screen, or by opening a pairing address and confirming. "Change to a management client" with the UI token changes it back ([Registering devices](devices.md#changing-the-role)). If you ever entered the UI token on another device, renew it once your devices are registered.

The same Devices screen (signed in with the UI token) lists, renames and revokes devices and re-issues their tokens.

### WebSocket tickets

The screen's WebSocket URLs carry a one-time ticket (`?ticket=`) that expires in 30 seconds (60 for DevTools), not a token. The older `?token=` is still accepted during v0.14.

Revoking and re-issuing also cut the client's open WebSockets and HTTP requests in progress (uploads included). One thing remains:

- signed media URLs already issued (for 10 minutes)

Push notification subscriptions registered from that device are deleted on revoke and re-issue (those registered on a screen signed in with the UI token stay).

**An in-app update** replaces the `azito` command once the new version is confirmed. A script you changed yourself is left as it is and may not know `client`; then call the bundled CLI directly:

```bash
~/.azito/hub/current/node ~/.azito/hub/current/azito-hub.cjs client list
```

```powershell
$hub = "$env:USERPROFILE\.azito\hub"; $v = Get-Content "$hub\current.txt"
& "$hub\$v\node.exe" "$hub\$v\azito-hub.cjs" client list
```

### When a token leaks

An `operator` device can read the UI token through the hub's terminal. Whoever holds the UI token can register further clients, whose tokens stay valid after the UI token is changed. Do the following in order (start at 2 if only the UI token leaked):

1. Revoke the leaked device: `azito client revoke <id>`. For a `read` device, you are done.
2. Change the UI token.
   - On an install made by `install.sh` / `install.ps1`, replace the `AZITO_UI_TOKEN=` line of `~/.azito/hub/.env` (`%USERPROFILE%\.azito\hub\.env` on Windows) with a new value (e.g. from `openssl rand -hex 32`). `azito token rotate` refuses to run here.
   - A source checkout with the token in `packages/server/.env`: replace that line.
   - Only when the token is set nowhere and `data/ui-token` is used: `azito token rotate`.
3. Restart the hub. **The old token works until then.** Linux: `systemctl --user restart azito`; macOS: `azito stop`, then `azito start`; Windows: `azito restart`.
4. Run `azito client list` and revoke every client you do not know. Do this after the restart (one could still be registered before it).
5. Enter the new token in your browsers, then reinstall AZITO Harness under each server's details → Setup (without the screen: `harness/setup.sh --ui-token <new value>`).

The leaked device or token could do anything on the hub and its servers, so change the other secrets (webhook token, agent tokens, Git tokens) as needed.

### `~/.azito/operator.env`

When you pass `--ui-token` to `setup.sh`, it writes `AZITO_URL` and `AZITO_UI_TOKEN` into
`~/.azito/operator.env` (mode 600) — **and nothing else reads or sources this file
automatically**, not `setup.sh`, not `azitoctl`, not any hook script. To use it:

```bash
source ~/.azito/operator.env
azito units list       # or any other azito CLI command that needs operator authority
```

**Do not `source` this file before `azito token rotate`.** `rotate` refuses to run whenever
`AZITO_UI_TOKEN` is already set in the environment — sourcing `operator.env` puts it there, so
"source, then rotate" in the same shell deterministically aborts (`resolveCurrentUiToken()` treats
env as authoritative over the token file it's about to rewrite; see `azito token rotate`'s own
abort message for why). Run `rotate` with that variable unset instead, either in a fresh shell that
never sourced `operator.env`, or explicitly:

```bash
env -u AZITO_UI_TOKEN azito token rotate
```

`~/.azito/azitoctl*.env` (used by `azitoctl` / `azs`, the scripts that task-execution processes
and hooks source) never carries `AZITO_UI_TOKEN`. If you find a `AZITO_UI_TOKEN=` line in one of
those files, that's a leftover from before this change — re-run `setup.sh` to strip it (it
rewrites the whole file), or run `azito auth doctor` to confirm it's gone.

### `azito auth doctor`

Run **on the hub** to check for drift between the intended state and reality:

```bash
azito auth doctor
```

Checks (a)-(d) and (f) only look at local files/env on the machine this process runs on. Check (e)
is the exception: it inspects **every server registered in the hub's DB** (local and agent alike)
through that server's own transport, so it only produces a meaningful result when run on the
machine holding the hub's DB (normally the hub itself). Run it on a non-hub host and (e) reports
that it can't check anything there, rather than a false "nothing to check" green.

- (a) no `AZITO_UI_TOKEN` line remains in any `~/.azito/azitoctl*.env`
- (b) `~/.azito/operator.env` (if present) is mode 600
- (c) the MCP token in `~/.claude/settings.json` (if present) matches the hub's current token, as
  far as it can be read locally
- (d) the Codex-side `azt-mcp` token matches the hub's current token (only when the `codex` CLI is
  present)
- (e) **only while `AZITO_SCOPED_AUTH` is still off**: whether any task-owned tmux pane is still
  alive on ANY server registered in the hub's DB (this is the drain check for Step 4 of the
  migration below — it's reported as a warning, `!!`, not `NG`, since a live pane is completely
  normal while the flag is off; it only matters as guidance ahead of flipping the flag). If it
  finds one, finish or re-create that task before enabling the flag — a pane created in
  compatibility mode keeps `AZITO_UI_TOKEN` in its env for its whole life, so it can still act as
  an operator-equivalent principal even after the flag flips. **A server this process cannot
  currently reach (down, stale token, network partition) is reported as unverifiable (`--`), never
  folded into a green result** — "couldn't check" stays visibly distinct from "checked and clean".
- (f) the current value of `AZITO_SCOPED_AUTH`

Each failing (`NG`) check prints a fix instruction.

### The same-Unix-user limitation

This separation is a **capability boundary between well-behaved code paths**, not a sandbox.
`chmod 600` only stops *other Unix users* from reading a file — it does nothing against another
process running as the same user that reads it directly, walks `/proc/<pid>/environ`, or ptraces
the process. If a task worker runs attacker-controlled code, that code can read
`~/.claude/settings.json`, environment variables of sibling processes, and anything else this
Unix user can read — including, in principle, `operator.env` if the task process's shell also
happens to inherit or read it (which is exactly why nothing auto-sources it). Isolating against
**malicious code**, as opposed to structuring **well-behaved code's** access, is out of scope
here and tracked separately (#29, OS-level isolation — see the
[Isolated Execution Profile](./isolated-execution.md) for setup steps, the isolation doctor, and
the allow policy). Likewise, the audit log this phase writes
is an operational record for debugging and review — it makes no tamper-resistance claim.

### Migration steps (staged activation)

The new hub ships in a **compatibility mode**: it still injects task tokens under the hood but
also accepts the legacy UI-token-only flow, so nothing breaks mid-rollout. Roll out in this order:

1. **Deploy the fixed CLI first.** Update the hub's `packages/server` code (or upgrade the release
   build) so `azito token rotate` and `azito auth doctor` are available, *before* touching any
   server's harness.
2. **Update the harness on each server.** Re-run `setup.sh` with the same flags as before — it
   will stop writing `AZITO_UI_TOKEN` into `azitoctl*.env` and, if `--ui-token` is given, start
   writing `operator.env` instead. `azt-*` skills already have the `AZITO_TASK_TOKEN` fallback
   from Phase A, so this step is safe to do server-by-server.
3. **Update the hub itself** (still in compatibility mode). Tasks that were already running when
   you restart the hub will either finish naturally or need to be re-created — they don't need to
   be killed, but their pane env was captured before the restart.
4. **Flip `AZITO_SCOPED_AUTH` on** once `azito auth doctor`, run on the hub, reports every server
   green (or not applicable). This is the point where task principals actually become restricted to
   the allowlisted APIs (design §4) instead of just being *issued* scoped tokens.

   **Drain first.** A task pane created in compatibility mode keeps `AZITO_UI_TOKEN` in its process
   environment for its whole life, so flipping the flag doesn't retroactively restrict a pane that
   was already running — it can still act as an operator-equivalent principal until it exits. If
   `azito auth doctor`'s task-owned-window check (item (e) above) warns that a pane is still alive,
   finish or re-create that task before enabling the flag. Running it **on the hub** covers every
   server in one pass; if any server is reported unreachable, check that server's own state (is it
   up, is its agent token current) and re-run.

   This also changes how supervisor registrations are treated (design §8). A `tui-supervisor`
   started by task execution registers with a hub-issued launchId/bootstrapToken — passed as
   `AZITO_SUPERVISOR_LAUNCH_ID`/`AZITO_SUPERVISOR_BOOTSTRAP` env vars prefixed onto the launch
   command (the older `--launch-id`/`--bootstrap-token` flag form, as emitted by a hub predating
   this change, is still accepted for backward compatibility) — and is marked **bound** — driving
   the dashboard activity display, a task turn's idle-timer refresh, and AgentActivityMonitor's
   Tier 0 signal — only once its claimed serverName/target/taskId/unitId match what the hub
   recorded for that launch. A manually started `azs` (bare `tui-supervisor`, e.g. for local
   debugging) carries no launchId, so registration is still accepted but marked **unbound**
   (display-only): it no longer refreshes a turn's idle timer or drives Tier 0 activity detection
   at all. This is a behavior change from before the flag — a manual `azs` used to count as real
   task activity, and no longer does. While the flag is off, no downgrade happens: every
   registration is treated as bound regardless of launchId, exactly as before this phase.
5. **Rotate the UI token last.** Run `azito token rotate`, then update the browser (re-enter the
   token), any MCP client config it didn't reach automatically, and `operator.env` on any other
   machine you use as an operator. **This last rotate also finishes invalidating any leftover pane
   that slipped through the Step 4 drain check** — rotate changes the actual token the hub accepts,
   so even a pane you missed can no longer authenticate with its old, now-stale token.

---

## Migrating an existing environment

Budget 15–30 minutes. Run the steps in order.

### Step 0. Back up

```bash
cd <azito>
cp data.db "data.db.bak-$(date +%Y%m%d-%H%M%S)"
cp packages/server/.env packages/server/.env.bak 2>/dev/null || true
```

### Step 1. Pull the code

```bash
git fetch origin
git checkout master && git pull --ff-only origin master
npm ci
```

Use `npm ci` so you land exactly on the updated `package-lock.json` (it contains the `@fastify/static` vulnerability fix).

### Step 2. Configure the server

> `AZITO_UI_TOKEN` is auto-generated on first start if not set (release: `azito token show`; source: `packages/server/.env` or `data/ui-token`). Only follow the steps below if you want a fixed token.

```bash
openssl rand -hex 32   # copy the output
```

Append to `packages/server/.env`:

```bash
AZITO_UI_TOKEN=<the 64 characters generated above>

# Only when accessing over Tailscale (find the IP with `tailscale ip -4`)
AZITO_BIND=100.x.y.z
AZITO_ALLOWED_ORIGINS=http://localhost:5173,http://localhost:3001,http://<tailscale-host>:3001
```

Tighten the permissions:

```bash
chmod 600 packages/server/.env
```

> Without `AZITO_BIND`, the server listens on `127.0.0.1` only, so it is reachable only from a browser on the same machine. Set it if you use AZITO remotely.

### Step 3. Set MinIO credentials and recreate the container

MinIO previously ran with the defaults (`minioadmin` / `minioadmin`) exposed on all network interfaces, so **rotating the credentials is strongly recommended**.

```bash
openssl rand -hex 24   # for the user name
openssl rand -hex 32   # for the password
```

Set them in the repository root `.env`:

```bash
MINIO_ROOT_USER=<generated value>
MINIO_ROOT_PASSWORD=<generated value>
```

```bash
chmod 600 .env
docker compose down
docker compose up -d
```

Ports are now bound to `127.0.0.1:9000` / `127.0.0.1:9001`. To reach the MinIO console remotely, use an SSH port forward or Tailscale.

Afterwards, re-enter the new credentials under Settings → Storage in AZITO.

### Step 4. Encrypt existing secrets

`data/master.key` is generated on first server start. Existing plaintext values are read transparently, but you should seal them in one pass.

```bash
npm run dev   # start once so data/master.key is created, then Ctrl+C
npx tsx scripts/seal-existing-secrets.ts
```

Example output:

```
Sealing existing secrets...
  llm_providers.api_key: 2
  servers.agent_token: 2
  project_repositories.token: 0
  project_secrets.value: 5
  storage_settings.access_key/secret_key: 1
Done.
```

**Back up `data/master.key`.** If you lose it, the encrypted secrets (LLM API keys, agent tokens, project secrets, repository tokens, MinIO credentials) become unrecoverable.

```bash
cp data/master.key ~/secure-backup/azito-master.key   # somewhere safe
```

### Step 5. Verify file permissions

The server enforces `600` at startup, but confirm:

```bash
stat -c '%a %n' data.db data.db-wal data/vapid-keys.json data/master.key 2>/dev/null
# all should be 600
```

### Step 6. Start and enter the token

```bash
npm run dev
```

Open `http://localhost:5173` (or `http://<tailscale-host>:3001`) and you will get a token prompt. Enter the `AZITO_UI_TOKEN` from Step 2.

> The token is kept in this browser (`localStorage`) for 60 days, extended on each use; closing the tab does not remove it. A [registered device](devices.md) can remove that expiry (the UI token keeps it). If the browser deletes the site's data, enter the token again.

### Step 7. Re-run harness setup (every server)

The harness token delivery path changed. Skip this and `/azt-*` skill API calls will return 401.

```bash
# local
./harness/setup.sh \
  --azito-url http://localhost:3001 \
  --webhook-token "$AZITO_WEBHOOK_TOKEN" \
  --ui-token "$AZITO_UI_TOKEN" \
  --server-name local
```

> **Pass all three options.** `~/.azito/azitoctl.env` (mode 600) is only written when both `--azito-url` and `--webhook-token` are given; `--ui-token` is appended to that file. `--ui-token` alone writes nothing.

On remote servers, run the same command there (`--azito-url` points at the hub, `--server-name` is the server's name in AZITO):

```bash
ssh <remote-host>
cd <azito>   # wherever the harness lives
./harness/setup.sh --azito-url http://<hub>:3001 --webhook-token <token> --ui-token <token> --server-name "The Mirano"
```

### Step 8. Reinstall agent servers (recommended, optional)

The agent token moved from a plaintext systemd unit entry to a mode-600 `EnvironmentFile`. Existing agents keep working in the old form, so this is not urgent, but migration is recommended.

Use Servers → target server → Setup → Agent Server → "Reinstall". Reinstalling also issues a fresh agent token.

### Step 9. Verify

```bash
# authentication is enforced
curl -s -o /dev/null -w 'no-auth: %{http_code}\n' http://127.0.0.1:3001/api/servers
# → 401

curl -s -o /dev/null -w 'with-auth: %{http_code}\n' \
  -H "Authorization: Bearer $AZITO_UI_TOKEN" http://127.0.0.1:3001/api/servers
# → 200

# CORS is not a wildcard
curl -s -D - -o /dev/null -H 'Origin: https://evil.example' http://127.0.0.1:3001/api/servers | grep -i access-control-allow-origin
# → no output (or only an allowed origin)
```

Then check the UI:

- [ ] The workspace renders after entering the token
- [ ] A terminal tab connects (verifies WebSocket auth)
- [ ] One task runs at least through planning (verifies harness token delivery)
- [ ] Files open in the file explorer
- [ ] Agent completion notifications arrive (verifies the webhook token)

---

## Setting up a new development environment

### Prerequisites

| Software | Version | Purpose |
|---|---|---|
| Node.js | v24+ | Backend and frontend runtime |
| tmux | 3.4+ | Terminal session management |
| Docker | latest recommended | MinIO (file storage, optional) |
| Tailscale | latest recommended | HTTPS / push notifications / SSH (optional) |
| OpenSSL | any | Token generation |

To use coding agents you also need the `claude` and/or `codex` commands.

### 1. Clone and install

```bash
git clone <repository-url> azito
cd azito
npm ci
```

### 2. Create the server env file

> `AZITO_UI_TOKEN` is auto-generated on first start if not set (release: `azito token show`; source: `packages/server/.env` or `data/ui-token`). Only set it here if you want a fixed token.

```bash
cat > packages/server/.env <<EOF
AZITO_UI_TOKEN=$(openssl rand -hex 32)
AZITO_WEBHOOK_TOKEN=$(openssl rand -hex 32)
EOF
chmod 600 packages/server/.env
cat packages/server/.env   # note the tokens — needed for the browser and harness
```

`AZITO_WEBHOOK_TOKEN` is optional. When unset, the hub reads from `$AZITO_DATA_DIR/webhook-token`; if that file does not exist, a token is auto-generated and persisted there (mode 600). To rotate, change the value or delete `$AZITO_DATA_DIR/webhook-token` and restart the hub.

### 3. MinIO (optional)

```bash
cat > .env <<EOF
MINIO_ROOT_USER=$(openssl rand -hex 24)
MINIO_ROOT_PASSWORD=$(openssl rand -hex 32)
EOF
chmod 600 .env
docker compose up -d
```

Skip this if you do not need file storage — AZITO runs fine without MinIO.

### 4. Start

```bash
npm run dev
```

- Backend: `http://127.0.0.1:3001`
- Frontend (Vite): `http://localhost:5173`

Open `http://localhost:5173` and enter `AZITO_UI_TOKEN`.

### 5. Install the harness

```bash
source packages/server/.env
./harness/setup.sh \
  --azito-url http://localhost:3001 \
  --webhook-token "$AZITO_WEBHOOK_TOKEN" \
  --ui-token "$AZITO_UI_TOKEN" \
  --server-name local
```

### 6. Initial setup

1. **Servers** — a `local` server is registered by default
2. **Create a project** — set its working directory under Projects
3. **Configure a Unit** — define the workflow and runtime
4. **Check dependencies** — Servers → target server → Setup shows tmux / Node.js / harness status

See the [user guide](./README.md) and the [azt-harness guide](./harness.md) for details.

---

## Accessing over Tailscale

**The required settings depend on your setup.** Check which one you have first:

```bash
tailscale serve status
```

### Setup A: HTTPS terminated by `tailscale serve` (recommended — output shows a proxy line)

```
https://<host>.ts.net (tailnet only)
|-- / proxy http://localhost:5173
```

Here every hop **terminates on localhost**: browser → Tailscale (HTTPS) → `localhost:5173` (Vite) → `localhost:3001` (AZITO). So **`AZITO_BIND` must stay at its `127.0.0.1` default — do not change it** (changing it breaks Vite's proxy target `localhost:3001`).

All you need is the allowed origin. In `packages/server/.env`:

```bash
AZITO_ALLOWED_ORIGINS=http://localhost:5173,http://localhost:3001,https://<host>.ts.net
AZITO_PUBLIC_URL=https://<host>.ts.net
```

`AZITO_PUBLIC_URL` is the URL that supervisors and remote agents use to reach the hub. When omitted, the Tailscale IP (`http://100.x.x.x:3001`) is used, but with a `127.0.0.1` bind that address is unreachable and **supervised monitoring will not work**. Always set this to the MagicDNS HTTPS URL in a `tailscale serve` setup.

The browser sends the Tailscale HTTPS domain as `Origin`; without this entry the API is rejected by CORS and WebSockets close with `1008 Forbidden origin`.

Vite needs no change — `.ts.net` is allowed by default in `allowedHosts`. For any other domain, add it via `AZITO_ALLOWED_HOSTS`:

```bash
AZITO_ALLOWED_HOSTS=my-host.example.com npm run dev
```

### Setup B: connecting straight to the Tailscale IP (no `tailscale serve`)

Make AZITO listen on the Tailscale IP. In `packages/server/.env`:

```bash
AZITO_BIND=100.101.102.103          # output of `tailscale ip -4`
AZITO_ALLOWED_ORIGINS=http://localhost:5173,http://localhost:3001,http://<host>.ts.net:3001
```

AZITO no longer listens on `localhost:3001`, so **the Vite dev server's proxy (which targets `localhost:3001`) stops working**. Use the production daemon instead — it serves the built frontend from the same origin on `:3001`.

```bash
npm run build && systemctl --user restart azito
```

### Verifying the setup

```bash
# Is the Tailscale origin allowed?
curl -s -D - -o /dev/null -H "Origin: https://<host>.ts.net" \
  http://127.0.0.1:3001/api/health | grep -i access-control-allow-origin
# → access-control-allow-origin: https://<host>.ts.net

# Is an unlisted origin rejected? (no output means correct)
curl -s -D - -o /dev/null -H "Origin: https://evil.example" \
  http://127.0.0.1:3001/api/health | grep -i access-control-allow-origin
```

After editing `.env`, `tsx watch` re-reads it on the next source reload — `touch packages/server/src/main.ts` applies it (for the daemon, `systemctl --user restart azito`).

---

## Production (daemon) operation

```bash
./deploy/daemon-install.sh          # build + register systemd user unit + start
systemctl --user status azito
journalctl --user -u azito -f
```

`deploy/azito.service` reads `EnvironmentFile=-<root>/packages/server/.env`, so `AZITO_UI_TOKEN` and `AZITO_BIND` placed in `packages/server/.env` reach the daemon as well.

After code changes:

```bash
npm run build && systemctl --user restart azito
```

The dev server and the daemon share port `:3001`, so stop the daemon before `npm run dev`:

```bash
systemctl --user stop azito
# when you are done
systemctl --user start azito
```

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Don't know the UI token | Need to find the auto-generated token | Release: `azito token show`. Source: `grep AZITO_UI_TOKEN packages/server/.env` or `cat data/ui-token` |
| Exits with `AZITO_BIND must not be 0.0.0.0 or ::` | Binding to all interfaces is explicitly refused | Use `127.0.0.1` or a Tailscale IP |
| Cannot reach the server (connection refused) | Listening on `127.0.0.1` only | Set `AZITO_BIND` to the Tailscale IP and restart |
| UI loops on API 401 | Entered token does not match the server value | Check `packages/server/.env`, clear this site's stored data and re-enter the token |
| Terminal tab disconnects immediately (`1008 Unauthorized`) | The WebSocket carries no token | Reload the browser; close stale tabs |
| Terminal disconnects with `1008 Forbidden origin` | The requesting origin is not allowlisted | Add it to `AZITO_ALLOWED_ORIGINS` and restart |
| Vite replies `Blocked request. This host is not allowed` | Host missing from `allowedHosts` | Add the hostname to `vite.config.ts`, or use `:3001` |
| `/azt-*` skills return 401 | harness token not distributed | Re-run `setup.sh` with all three of `--azito-url`, `--webhook-token`, `--ui-token` |
| `docker compose up` fails with `MINIO_ROOT_USER is required` | Root `.env` not set | Set the credentials in the root `.env` |
| MinIO console unreachable remotely | Ports are now bound to `127.0.0.1` | Use an SSH port forward (`ssh -L 9001:127.0.0.1:9001 <host>`) |
| Task execution fails with `Unsafe branchName` / `Invalid base_branch` | Branch name or path contains disallowed characters | Use only alphanumerics and `_ . / -` (paths may also use `@ : ~`) |
| File preview returns `Not a regular file` | A non-regular file (device, FIFO, …) was opened | Pick a regular file; this rejection is intentional |
| Saving a custom LLM provider returns 400 | `base_url` is not HTTPS, or points at private / loopback / Tailscale CGNAT (100.64.0.0/10) | Use a public HTTPS endpoint. For a tailnet endpoint you must relax `shared/validation/urlValidation.ts` |
| Provider update returns `api_key must be re-entered when base_url changes` | Guard against key exfiltration when the endpoint changes | Re-enter the API key and save |
| SSH fails with `Host key mismatch` | Stored fingerprint differs (host rebuilt, or a man-in-the-middle) | If intended, use Servers → target server → Danger Zone → "Reset SSH fingerprint" |
| An agent server returns 401 on every API | agent token mismatch | Servers → Setup → Agent Server → "Reinstall" |
| Opening a supervised pane always waits 10 seconds | `AZITO_PUBLIC_URL` not set; the auto-detected Tailscale IP is unreachable because bind is `127.0.0.1` | Add `AZITO_PUBLIC_URL=https://<MagicDNS>` to `.env` → restart the service → respawn supervised windows (existing shell panes keep the old `AZITO_URL`; check with `GET /api/supervisors` — `[]` confirms this issue) |
| `azito auth doctor` reports `AZITO_UI_TOKEN remains in azitoctl*.env` | Leftover line from an older `setup.sh` | Re-run `setup.sh` with the same `--azito-url` `--webhook-token` (the file is rewritten in full each run, so the line disappears automatically) |
| `azito auth doctor` reports an MCP token mismatch | `azito token rotate` ran but wasn't followed by an MCP settings update, or a different machine rotated the token | Re-run `harness/setup.sh --ui-token <latest token>`, or refresh `operator.env` and re-run `azito token rotate` |

## Recovery / rollback

### If `data/master.key` is lost

Encrypted secrets cannot be decrypted. Re-enter the following manually:

1. LLM API keys under Settings → Providers
2. MinIO credentials under Settings → Storage
3. Every project's Secrets
4. Every repository token
5. Reinstall agent servers (reissues their tokens)

Before doing that, check whether an old `master.key` survives elsewhere (backups, or next to `data.db.bak-*`).

### Tokens in existing logs

Before v0.11.1, the UI token included in browser terminal WebSocket connection URLs was recorded in plaintext in request logs. Tokens may be readable in old logs retained by journald or log files.

Remediation: change the UI token and revoke unknown clients as in [When a token leaks](#when-a-token-leaks). Tokens in old logs become invalid.

### Reverting to the previous version

```bash
systemctl --user stop azito        # if running as a daemon
git checkout <pre-change commit>
npm ci
cp data.db.bak-<timestamp> data.db  # the backup from Step 0
```

The added DB column (`servers.ssh_host_fingerprint`) is harmless to old code, so you can also run without restoring the DB. However, encrypted secret columns will not be decrypted by the old code, so restoring `data.db` from the backup is the reliable path.

### Windows agent removal and MCP credentials

Host removal deletes Claude and Codex `azt-mcp` registrations only when their command and single argument identify this hub's harness file on the host. A hub with a harness prefix never registers azt-mcp and leaves both registrations untouched. Registrations that cannot be verified are left for manual inspection. The default harness can be shared by other hubs, so removing a matching registration can affect them. `~/.azito/operator.env` is shared and remains; inspect it and remove credentials manually when no longer needed.

### Windows agent over SSH without elevation

For a Windows agent installation using a non-elevated SSH account, prepare the following. Arrange an inbound firewall rule in advance using an administrator account: allow the agent's `node.exe`, its Tailscale address and configured TCP port, from the Tailscale address range. The non-elevated firewall inspection cannot establish the effective policy in every configuration. When it is unknown, AZITO stops before installation or update and reports the reason. In a non-elevated session the local and Group Policy registry rules are inspected, but they do not establish the complete effective policy; installation and update therefore stop at this check even when a rule is configured. An elevated session uses ActiveStore. Rules created by AZITO use the same display name and a Windows-generated unique rule ID. The uninstall report leaves them in place for manual inspection; a non-elevated inspection reports an inconclusive result when no matching rule is visible. If process ownership or command lines cannot be read, removal may stop until the affected processes can be identified.

The non-elevated local Windows process and firewall API paths were checked on Windows build 26200. A non-administrator OpenSSH session and the complete install, update and uninstall sequence have not yet been verified on a real machine.
