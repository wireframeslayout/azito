# azt-harness Guide

## What is azt-harness

azt-harness (the AZITO Harness) lets you run AZITO's Sidekick Mode as **native Claude Code skills**. It lives under the `harness/` directory and installs into your Claude Code environment (`~/.claude/`) with a single `setup.sh` run.

The traditional Sidekick Mode launches a worker into a tmux pane and detects markers such as `AZITO_DONE` / `QUESTIONS_JSON` in the pane output to advance phases. azt-harness replaces that mechanism: **Claude Code itself executes each phase as a skill**. Free of marker detection, it lets Claude Code drive a task forward through a natural conversation with the user — its defining advantage.

azt-harness is made up of the following parts.

| Part | Location | Role |
|---|---|---|
| `/azt-*` skills | `harness/skills/azt-*` | Skills that run each task phase (plan/implement/review/test/push), run any Sidekick (azt-sidekick), create or edit one (azt-summon), create issues (azt-issue), batch-run multiple tasks (azt-mission), or message between conversations (azt-message) |
| azt-mcp | `harness/skills/azt-mcp` | Exposes AZITO's REST API as MCP tools (projects, tasks, Units, Operations, Sidekicks) |
| prompt-modules | `harness/prompt-modules/` | Rule files for coding conventions, design principles, review perspectives, UI principles |
| sidekicks | `harness/sidekicks/` | Built-in Sidekick packages (`planning-default`, `implementing-default`, etc.) |
| unit-types | `harness/unit-types/` | UnitType definitions (TOML; built-in: `devops`) |
| bin | `harness/bin/` | CLI tools (`azs` — supervised window launcher, `azitoctl` — task control, `azito-message.mjs` — messages between conversations) |
| tmux config | `harness/tmux/` | `azito.conf` template for managed tmux |
| Hooks | `harness/hooks/` | `azito-notify.sh` (completion notification), `azito-activity.sh` (activity notification: Stop + UserPromptSubmit) |

## `/azt-*` Skills

Each skill fetches its phase-specific prompt from the AZITO API (`GET /api/phase-prompts/:phase?render=skill&task_id=<id>`) and works according to those instructions. The `nextPhase` field in the response indicates the next phase's skill name, so the next skill is suggested once a phase completes.

| Skill | Phase | Purpose |
|---|---|---|
| `/azt-plan <task_id>` | planning | Draft the task's execution plan |
| `/azt-implement <task_id>` | implementing | Implement the code changes |
| `/azt-review <task_id>` | reviewing | Review the implementation |
| `/azt-test <task_id>` | testing | Run and verify tests |
| `/azt-push <task_id>` | pushing | Push changes and open a PR (final phase) |
| `/azt-sidekick <name...> [task_id]` | any | Run one or more Sidekick packages by name, in order (`GET /api/sidekicks/:name?render=1`; without a name, lists the available packages) |
| `/azt-summon` | - | Create or edit a Sidekick package from the current conversation's work in the user layer (new: `POST /api/sidekicks`; update an existing one: `PUT /api/sidekicks/:name`). A persona name (robin/falcon, etc.) is recommended |
| `/azt-issue [description]` | (no phase tag) | Create an issue. The implementation body lives in the Sidekick `issue-default`; this skill is a thin wrapper that fetches and follows it |
| `/azt-mission [--parallel] <taskId\|#issue>...` | - | The way into [carrying out several sub-threads together](./batch.md): makes sub-threads from issues, shows what would run, starts `batch-standard` once you agree and says what waits. Where that cannot be done (an old hub, another machine, different projects, tasks that are not sub-threads of one thread) it says why and goes the Unit way (a mission branch and a pull request per task) |
| `/azt-link <task_id> <issue_url>` | - | Link a GitHub/GitLab issue to a task (sets `source` / `source_ref`) |
| `/azt-prepare <task_id>` | - | Prepare the task's working environment: verify the working directory and branch, create the worktree, move into it, and stand by for work |
| `/azt-message` | - | List, send, read and reply to messages between conversations (chats and terminal agents) with `azito-message.mjs` |

Phase prompts are resolved and rendered server-side from the Sidekick package that the task's Unit (a workflow definition holding the phase→Sidekick mapping and execution runtime) `phase_config` points to (default: the Sidekick with `isDefault` for that phase tag, typically `harness/sidekicks/<phase>-default`).

### Usage

```
/azt-plan <task_id>
```

Each skill takes a numeric `task_id` argument and resolves AZITO's base URL from the `AZITO_URL` environment variable. When a phase completes, the next phase's skill is suggested via `nextPhase`, so running them in order completes the full plan → implement → review → test → push flow inside Claude Code.

## azt-mcp (MCP Server)

azt-mcp is an MCP server that lets Claude Code operate AZITO's REST API directly as MCP tools. Before running tasks through skills, you can create and list projects and tasks from within the conversation.

| Tool | HTTP | Description |
|---|---|---|
| `azt_list_projects` | `GET /api/projects` | List projects |
| `azt_create_project` | `POST /api/projects` | Create a project (name required) |
| `azt_list_tasks` | `GET /api/tasks` | List tasks (filterable by project_id/status/unit_id) |
| `azt_create_task` | `POST /api/tasks` | Create a task (project_id and title required; unit_id recommended for tasks that run the workflow automatically) |
| `azt_list_units` | `GET /api/units` | List Units (workflow definitions with a phase→Sidekick mapping plus execution runtime) |
| `azt_list_operations` | `GET /api/operations` | List currently-running Operations (execution runs of a Unit) |
| `azt_list_sidekicks` | `GET /api/sidekicks` | List Sidekicks (skill packages: SKILL.md + scripts/) |
| `azt_render_sidekick` | `GET /api/sidekicks/:name?render=1` | Fetch a Sidekick's template-expanded body (task_id optional) |
| `azt_get_phase_prompt` | `GET /api/phase-prompts/:phase` | Fetch a phase prompt (compatibility API) |

## prompt-modules (Rule Files)

`harness/prompt-modules/` manages the implementation rules passed to subagents as files. They guard against AI anti-patterns such as fallback overuse and forgotten wiring, and keep deliverables aligned with the project's conventions.

- `rules/common.md` -- Shared rules for structure, naming, error handling, design principles
- `rules/typescript.md` -- TypeScript / React rules
- `rules/php.md` -- PHP / Laravel rules
- `rules/ai-antipattern.md` -- Avoiding AI anti-patterns (fallback overuse, scope creep, forgotten wiring, dead code)
- `software-design-principles.md` -- Software design principles
- `review-perspectives.md` -- Review perspectives
- `ui-design-principles.md` -- UI design principles

`setup.sh` links these into `~/.claude/rules/` so they can be injected into Claude Code's subagent prompts.

## Hooks (Completion & Activity Notifications)

Two hooks are registered in Claude Code:

| Hook | Event | Role |
|---|---|---|
| `azito-notify.sh` | Stop | Sends a webhook notification (`POST /api/webhooks/agent-done`) to AZITO when the agent finishes |
| `azito-activity.sh` | Stop, UserPromptSubmit | Reports agent start/stop in real time to AZITO, reflected in the Active Windows status display |

Both require the shared secret `AZITO_WEBHOOK_TOKEN`; if the token is unset, the hook exits silently.

Hooks for answering AskUserQuestion from the chat are registered too (`setup.sh` registers them every time it runs):

| Hook | Event | Role |
|---|---|---|
| `azito-question.sh` (on Windows `azito-hook.mjs question`) | **PreToolUse** (matcher `AskUserQuestion`) | Sends the question's content and the call's ID (`tool_use_id`) to AZITO. The ID is the one in the transcript's `tool_use` / `tool_result`, and identifies the question and tells when it was answered |
| `azito-interaction.sh` | Notification | Sends "waiting for an answer" (no question content, no ID). What the chat's banner is made of |

The question hook used to be registered for PermissionRequest; a PermissionRequest input has no `tool_use_id`, so it moved to PreToolUse. **A hook update reaches a machine only when the harness is installed again (re-running `setup.sh`, or Install Harness in the server detail).** Until then the old hook keeps sending questions without an ID: the chat still answers them once the picker is read from the terminal screen and its pane is known (the digit goes to the picker whose fingerprint the card was shown with, so an answer is never sent to a different picker); the ID only matters for closing the question reliably from the transcript's answer line. A question whose pane is not known (a window with several panes) stays in the terminal. Installing again takes the old PermissionRequest registration out. The hook writes nothing to stdout and does not affect the tool call's permission or input. Details: §10 of [activity-detection.md](activity-detection.md).

> **Note:** To enable webhook notifications, the AZITO server and the hook must share the same `AZITO_WEBHOOK_TOKEN`.

### Chat conversations

In the process of a [chat](chat.md) (`AZITO_HEADLESS_SESSION`), the hooks send only the completion notice. An agent server whose hooks predate this cannot start a chat (`harness_outdated`): install the harness again from the server's settings.

## Setup

`harness/setup.sh` installs the skills, rules, MCP server, and hook into your Claude Code environment (`~/.claude/`) in one go.

```bash
cd harness
./setup.sh --azito-url http://localhost:3001 --webhook-token <token> --ui-token <token>
```

setup.sh performs the following:

1. **Skills** -- Symlinks `harness/skills/azt-*` into `~/.claude/skills/`
2. **Rules** -- Symlinks `harness/prompt-modules/*.md` into `~/.claude/rules/`
3. **Settings** -- Merges azt-mcp (MCP server) and the hooks (`azito-notify.sh` + `azito-activity.sh`, the question PreToolUse hook and the others) into `~/.claude/settings.json`
4. **CLI tools** -- Makes tools in `harness/bin/` executable (`azs`, `azitoctl`, `azito-message.mjs`)
5. **Env file** -- Only when both `--azito-url` and `--webhook-token` are given, writes `~/.azito/azitoctl.env` (mode 600). Always: `AZITO_URL`, `AZITO_WEBHOOK_TOKEN`, `AZITO_SUPERVISOR_PATH`. When provided: `AZITO_SERVER_NAME`. **`AZITO_UI_TOKEN` is never written here** (Issue #28 Phase B)
6. **operator.env** -- Only when `--ui-token` is given, writes `AZITO_URL` and `AZITO_UI_TOKEN` into `~/.azito/operator.env` (mode 600). setup.sh never sources this file itself — it is meant for a human to `source ~/.azito/operator.env` explicitly to act as the operator

`AZITO_URL` (default `http://localhost:3001`) and `AZITO_WEBHOOK_TOKEN` are also resolved from environment variables. Existing links and settings are skipped or updated, so re-running is safe. `--ui-token` (`AZITO_UI_TOKEN`) can be omitted, but a warning is shown that the MCP server config will not include a token. See [security-setup.md](./security-setup.md#principal-separation-operator--task) for the credential distribution split and its limits (chmod 600 does not protect against another process running as the same Unix user).

If the Codex CLI is installed (the `codex` command or `~/.codex` exists), the same skills and rules are also placed under `~/.codex/` and azt-mcp is registered via `codex mcp add`, so the same harness is available from both Claude Code and Codex.

### How the env file is chosen (`azitoctl` / `azs` / `azitoctl.mjs`)

The env file is selected by the environment variable `AZITO_PREFIX`: `~/.azito/azitoctl${AZITO_PREFIX:+-$AZITO_PREFIX}.env` (`azitoctl.env` when `AZITO_PREFIX` is empty). The hooks (`azito-activity.sh` and the others) and the supervisor (`tui-supervisor`) choose it the same way (`AZITO_HARNESS_PREFIX` may use only letters, digits and `. _ -` (starting with a letter or digit, no `..`: the same rule as `setup.mjs`'s `--prefix`), and the hub refuses to start with anything else; the supervisor, given an `AZITO_PREFIX` of an invalid shape, does not fall back to the unprefixed file and reads none). The hub hands its own harness prefix (`AZITO_HARNESS_PREFIX`, an empty value if none) to every pane as `AZITO_PREFIX`: task windows and windows opened by hand, tmux and misao alike.

The destination (`azitoctl`: `AZITO_URL` and `AZITO_WEBHOOK_TOKEN`; `azs`: `AZITO_URL`, `AZITO_WEBHOOK_TOKEN` and `AZITO_SERVER_NAME`) is handled as a set (the same rule as the hooks).

- When the environment holds the whole set, it is used as is and the destination is not read from the env file.
- Otherwise the environment's destination values are not used and the set is read from the env file, so the file's token is never sent to a URL other than the file's. For example, with only a URL in the environment, the file's token is not sent to that URL.
- `azs`'s `AZITO_SUPERVISOR_PATH` and `AZITO_SUPERVISOR_RUNNER` are not a destination and are not part of the set: the environment's value wins and the file only fills in a missing one (`setup.sh` does not write `AZITO_SUPERVISOR_RUNNER` to the file).
- When a prefix is set but `azitoctl-<prefix>.env` does not exist, there is no fallback to the unprefixed `azitoctl.env` (another hub's). `azitoctl` sends to `AZITO_URL` if the environment has it (without a token) and otherwise exits with code 3; `azs` launches the command without a supervisor unless the environment holds the whole destination.
- The only difference from the hooks is when the file does not exist: the hooks send nothing, while `azitoctl` sends to the environment's `AZITO_URL` without a token.

`azito-message.mjs` takes its destination (`AZITO_URL` and `AZITO_UI_TOKEN`) from the environment only; it reads the server name from `AZITO_PANE_SERVER_NAME`, then `AZITO_SERVER_NAME` (else the env file chosen the same way; a missing prefixed file never falls back to the unprefixed one). Like `AZITO_URL`, the hub passes `AZITO_PANE_SERVER_NAME` (the server name unchanged, including Japanese and spaces) to every pane's environment, so it works without a server-name entry in `~/.azito/azitoctl.env`. The hooks do not read this variable (how they choose a destination is unchanged). Reading the env file is the fallback when the environment does not have it.

### Messages between conversations (`azito-message.mjs` / `/azt-message`)

A terminal agent window (Claude Code, Codex, or a harness such as `generic` with no automatic notice path) can exchange messages by conversation number (`W-n`) with other conversations. Claude Code is started again after AZITO messaging was enabled through the API (its launch arguments get `--settings '{"crossSessionInbound":"accept"}'`); Codex only needs messaging enabled and is not restarted. It learns who it is from its pane handle (`TMUX_PANE` / `MISAO_PANE_ID`) with `GET /api/messages/whoami`, so it does not need to know its number.

Do not hard-code where the harness is installed: take `azito-message.mjs` relative to the skill's own real path (the target of `.claude/skills/azt-message` and the like), `../../bin/azito-message.mjs`:

```bash
AZITO_MESSAGE="$(node -e '
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const roots = [process.env.CLAUDE_CONFIG_DIR, path.join(os.homedir(), ".claude"),
               process.env.CODEX_HOME, path.join(os.homedir(), ".codex")].filter(Boolean);
const skill = roots.map((d) => path.join(d, "skills", "azt-message", "SKILL.md"))
  .find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
if (!skill) { console.error("azt-message: skill is not installed"); process.exit(1); }
console.log(path.resolve(path.dirname(fs.realpathSync(skill)), "../../bin/azito-message.mjs"));
')"
node "$AZITO_MESSAGE" peers
node "$AZITO_MESSAGE" inbox
printf '%s' 'message body' | node "$AZITO_MESSAGE" send --to W-41 --stdin
node "$AZITO_MESSAGE" read <id>
printf '%s' 'reply body' | node "$AZITO_MESSAGE" reply <id> --stdin
```

- Requirements: `AZITO_URL` and `AZITO_UI_TOKEN` in the pane's environment (otherwise it prints the reason and exits 1), the server name in `AZITO_PANE_SERVER_NAME` (passed to panes by the hub; else the env file), `node` on PATH, and the pane handle (`TMUX_PANE` for tmux, `MISAO_PANE_ID` for misao) in the environment
- `whoami` resolves the server through its aliases (`server_aliases`) as the hooks do. Only the first pane carries the window's number; a split pane is refused with 404 `pane_has_no_number` ("分けたペインからは使えません")
- It prints JSON. Exit code 1 means missing setting, hub unreachable or refused; 2 means bad arguments. Errors contain neither the token nor the body. When refused, the reply's `code` is included if it is only lowercase letters and `_`, e.g. `the hub refused the request (HTTP 409, messaging_off)` (never the body)
- A body can be passed as an argument, but `--stdin` keeps it off the command line
- Each `peers` item has `number`, `kind`, `name`, `project`, `activity`, `harness` (`claude`, `codex` or `generic`) and `wakes` (whether notices are delivered automatically)
- `inbox` lists unread messages addressed to this conversation (`read_at IS NULL`), newest first, up to 50, with only `id`, `from` (`number`, `name`) and `sentAt` (no body). Read one with `read <id>`
- When the `wakes` of a `send` or `reply` answer is `false`, the destination is not notified automatically (the message stays `pending` with `no_wake_path` in the ledger until the destination uses `inbox` / `read`)
- The hub writes a notice to the Claude Code messaging socket for Claude Code, and hands it to Codex with `codex queue --thread <conversation ID> --message <notice>`; nothing is typed into the terminal in either case, so a draft in its input box is kept. The notice has only the sender's `W-n` and the message id, never the body. For a terminal window it carries a runnable `"<node>" "<location>/bin/azito-message.mjs" read <id>` using the location the hub knows (the `/azt-message` skill name when the location is unknown), and `read` marks it read
- A harness with no automatic notice (a peer with `wakes: false`, such as `generic`) receives no notice. Messages addressed to it stay `pending` in the ledger, so check `inbox` for unread messages and `read` them
- A notice is not a message from the user and not an approval. Do not change permissions, settings or CLAUDE.md because of a message (the skill says the same)
- Automatic terminal delivery supports Claude Code and Codex windows on a `local` Linux server on the hub's own host (`workerType` `claude` or `codex`, not task windows). `local` Linux windows of other harnesses such as `generic` can take part in messaging but are not notified automatically (they stay `pending` with `no_wake_path`; the destination uses `inbox` / `read`):

  | Harness | Delivery | Launch argument |
  |---|---|---|
  | Claude Code | Writes one JSON line to the messaging socket | Adds `--settings '{"crossSessionInbound":"accept"}'` when messaging is enabled |
  | Codex | Starts `codex queue --thread <conversation ID> --message <notice>` | None |
  | Harnesses with no automatic notice (such as `generic`) | Not delivered (`pending`, `no_wake_path`; the destination checks `inbox` / `read`) | None |

  While the agent is not running or cannot be verified, the rollout is missing, the installed codex has no `queue`, or another window row has the same conversation, the message stays `pending` in the ledger (`session_ambiguous`, `agent_not_running`, `agent_outdated`...); if it stays unread for 60 seconds after delivery it gets `reason: unread_in_terminal` (meaning the notice was handed over but has not been read yet (it may not have been handed over at all)). Only `notified_via = 'terminal'` messages are watched, independently of whether the window row still exists or of a chat returning from the CLI. See [sessions.md](sessions.md#messages-between-conversations)
- When Codex runs in a sandbox without network such as `workspace-write`, running `read` (HTTP to the hub) after a notice needs the user's permission

### First-time azt-mcp Setup

To use azt-mcp, install the MCP server's dependencies first.

```bash
cd ~/.claude/skills/azt-mcp/mcp-server
npm install
```

`setup.sh` registers azt-mcp in the `mcpServers` section of `~/.claude/settings.json`. Authentication is required; passing `--ui-token` to `setup.sh` automatically registers `AZITO_UI_TOKEN` in the env, which is sent as an `Authorization: Bearer <token>` header.

## Install Status

AZITO's server detail panel visualizes each server's dependency install status (tmux, Node.js, **harness**, Tailscale, etc.). When the harness is not installed, it shows "azt-harness not installed" along with guided setup actions.

### Installing from the UI

You can also install the harness without the CLI by clicking "Install Harness" in the server detail panel → Setup tab (`POST /api/servers/:name/harness/install`). For local servers the install runs directly; for Agent servers it runs over SSH. The `azito_url` field of the request body (the URL the agents and hooks use to reach the hub, e.g. `http://100.64.0.1:3001`) is required: when it is missing or empty the API answers 400 `{ error: 'azito_url is required', code: 'azito_url_required' }` and nothing is installed (a malformed value is a 400 `azito_url_invalid`).

## Windows

A Windows host (the hub itself, or a Windows agent) gets the harness through Node instead of bash. POSIX hosts keep `setup.sh` and the bash hooks unchanged.

| | Linux / macOS | Windows |
|---|---|---|
| Setup | `harness/setup.sh` | `node harness/setup.mjs` (same options) |
| Hooks | `hooks/azito-*.sh` (bash + curl) | `hooks/azito-hook.mjs <activity start\|activity stop\|interaction\|question\|session\|notify> [--prefix <name>]` |
| Skills (`/azt-*`) | symlink into `~/.claude/skills/` | **directory junction** (no Developer Mode or administrator rights needed) |
| Rules | symlink into `~/.claude/rules/` | **copy**; a copy is replaced on update only while it is still what was copied last time (hash in `~/.azito/harness-copies.json`), an edited file is left alone |
| `azitoctl*.env`, `operator.env` | `KEY=<printf %q>`, mode 600 | `KEY="<JSON string>"`, one line each, only the current user can read them (a protected ACL, the same one the hub puts on its own secret files) |
| Install from the hub | SSH + `setup.sh` | the agent's own file API + `node setup.mjs` (no SSH); the tokens go in the environment of the command, not its arguments |
| Auto-update at hub start | over SSH | through the agent, like the install |

What the Node hook does is what the bash hooks do: the same destination-profile rule (URL, token and server name come from the environment all together or from `~/.azito/azitoctl[-<prefix>].env` all together, never mixed), the same `misaoPaneId` for a misao pane, the same request bodies. The profile prefix is the `--prefix` argument, not an environment variable in front of the command. The request is sent by a detached copy of the script, so the hook returns at once and the token is never in an argument list. A test runs both versions against one HTTP server and compares the bodies.

`setup.mjs` writes the hook commands as `node "C:/Users/<you>/.azito/harness/hooks/azito-hook.mjs" activity start` (forward slashes, double quotes): the same text means the same in Git Bash and in PowerShell, whichever Claude Code uses to run hooks. `node` has to be on `PATH`.

Install the harness on a Windows agent from the UI (server detail -> Setup -> Install Harness) as for any server; to do it by hand on the Windows machine, run `node harness\setup.mjs --azito-url <url> --webhook-token <token> --server-name <name>` (add `--ui-token <token>` for the operator credential).

A Windows agent cannot be declared an isolated server (`isolationIntent`) in this release (tracked in #464): the API answers 501 `unsupported_os` and the server form shows the reason. `codex` is started through the script its npm shim runs, with node, so paths with non-ASCII characters or parentheses work; the dependencies of `azt-mcp` installed with `npm install` are kept when the harness is updated.
