# Task Management Guide

## What Is a Task?

A task is a unit of work assigned to a Unit (the team that runs an operation). Each task holds information such as a title, description, and priority, and is executed autonomously according to the Unit's UnitType (phase definition) and execution runtime (worker type, model). Which Sidekick (tagged skill package) runs each phase is determined by the Unit's `phase_config`.

AZITO disables prompt suggestions when it starts a new Claude Code process. A window started outside AZITO or before this version may still show a suggestion. If the input cannot be distinguished from a draft, the task stops before sending; check the terminal and submit or clear the input before resuming.

## Thread API

`/api/threads` provides the new thread screen with thread and conversation lists/details, creation, renaming, archive/restore, subthread creation, and conversation creation. List filters are `projectId` and `parentId` (`none` selects an unset value), `archived`, `limit`, and `offset`. `POST /api/threads` with `conversation` (the body of adding a conversation) makes the thread and its first conversation (`conversationId` in the answer; null without one) at once; `title` may then be left out and follows the conversation's. At least one of `title` and `conversation` is required. With `projectId` null, `conversation.projectId` is required (`project_required`); otherwise it may only name the same project (`project_mismatch`). A refused request leaves nothing, and the same `conversation.requestId` sent again returns the same thread. Every route is operator-only; read-only clients and task or conversation keys cannot call it. Changes are announced as `thread:updated` on `/ws?mode=events`.

Threads created for chats and conversations are the same task rows, but stay out of task lists until a run exists. They remain visible in `GET /api/threads` throughout.

`GET /api/threads/:id/activity?limit=50&before=<cursor>` returns retained conversation, turn, run, step, action, reference, note, and wiki activity for one thread, newest first. `limit` is 1–200. Pass the response's `next` as `before` to read another page. Conversation text, permission request contents, and free text in action answers are omitted. Activity inside subthreads is not included; their creation is.

For a `read` device such a row without a run is 404 on `GET /api/tasks/:id` too. A title that follows a chat's (made from what was said) is given to it as `#<number>` (lists, detail and the titles in summaries, agent activity, the events WebSocket). A title the user gave is shown as it is. The notice of a waiting question or permission carries no chat name to it, and the window of a chat opened in the CLI is named `W-<number>`.

A run started on a thread whose title follows its chat does not summarise the title into the branch name: the branch is named by number alone (`task/g2-<number>-task`).

## Creating a Task

### From the Workspace

1. Select **Tasks** mode in the workspace activity bar.
2. Click the **+** button in the Tasks sidebar, or click the **+ New Task** button in the task list tab under All Tasks, to open a dedicated task creation form as a Workspace tab.
3. Fill in the following fields:

| Field | Description |
|---|---|
| Title | The task title |
| Description | A detailed description of the task |
| Project | The project to associate with |
| Assign to Unit | The Unit (workflow definition + execution runtime) that executes the task. Pre-selects the project's default Unit |
| Server Environment | Override the execution server (shown when the project is bound to multiple servers) |
| Priority | Priority (numeric, default: 0) |
| Plan Approval | Require plan approval (checkbox) |
| Self-Review Max | Maximum self-review attempts (0–3). Overrides the Unit's default |
| Base Branch | The branch the work branch forks from (defaults to the repository default). Read as the branch here, then on `origin`, then another remote’s (`upstream/name`), then a tag, then a commit ID (`origin/name` and `HEAD` are accepted too). A branch wins over a tag of the same name |
| Target Branch | The target branch for push / PR creation |
| Issue Link | Link a GitHub / GitLab issue directly from the form (optional) |
| Skip PR | Skip PR creation (commit + push only during pushing phase) |
| Branch | Working branch name (available when Skip PR is enabled; uses the branch of that name here, else the one on `origin`, else makes it. A tag of the same name is not used. `HEAD`, `origin/…`, another remote’s branch names and commit IDs are refused) |
| Working Directory | Override the project's default working directory for this task |
| tmux Window | Specify the tmux window name (optional) |
| Subagent Override | Override the Unit's default review/implementation subagent settings (provider/model) |

For subagent models (Subagent Override), select “Other (enter ID)” to enter a valid model ID that is not listed. Availability depends on the CLI version and account access.

4. Click the **Create** button.

> Task creation/editing happens in a dedicated form screen (tab), not a modal. Canceling returns you to the original task list / detail view.

### From a GitHub / GitLab Issue

You can also import a task from an issue. See the [GitHub/GitLab Integration Guide](github-integration.md) for details.

## Status List

A task can have one of the following statuses.

| Status | Description |
|---|---|
| `open` | Created, not yet started |
| `pending_approval` | Waiting for a person to approve the execution |
| `running` | A phase is actively executing |
| `phase_review` | Awaiting user approval of a phase result (e.g. plan approval) |
| `waiting_input` | Agent is asking questions, awaiting user response |
| `review` | All phases completed, awaiting final review |
| `in_progress` | Running (follow-up execution) |
| `done` | Completed |
| `failed` | Failed |
| `archived` | Archived (terminal state; resources such as the tmux window have been released) |

## Execution Flow

### UnitType-Driven Phase Loop

The phase sequence is defined by the Unit's UnitType (TOML). The default `devops` type
runs: planning → implementing → reviewing → testing → pushing.

```
open
  │
  ▼
running (phase N) ─────────────────────┐
  │                                    │
  ├─ planApproval → phase_review       │
  │                   │ approve        │
  │                   ▼                │
  │               running (phase N+1)  │
  │                                    │
  ├─ questions → waiting_input         │
  │                │ answer            │
  │                └───────────────────┘
  │
  ▼ (all phases complete)
review → done  (or failed — reachable from any phase)
```

### Claude Code's confirmation dialog (Bypass Permissions mode)

A Claude worker is started with `claude --dangerously-skip-permissions`. The first time that runs on a host, Claude Code shows a "Bypass Permissions mode" confirmation dialog, and the task would stop there. So before AZITO starts a Claude worker (on execute, follow-up, restore, respawn and session recovery alike) it writes the acceptance into the Claude Code settings of that server's host.

- It writes `skipDangerousModePermissionPrompt: true` to `~/.claude/settings.json` (and, for Claude Code 2.0.x, `bypassPermissionsModeAccepted: true` to an existing `~/.claude.json`). Other keys are kept; a file that is not valid JSON is left untouched and the reason is written to the execution log. This is the same on Linux, macOS and Windows.
- This is the host's Claude Code setting as a whole: **the warning also stops appearing when a person starts `claude --dangerously-skip-permissions` by hand on that host.** For a local server that is the settings of whoever runs the hub.
- If the dialog still appears, the task does not wait: it fails with `bypass_permissions_dialog`. A window added by hand (Add Window) is not covered by this automatic write, because a person is looking at its screen and can accept the dialog.

### Starting Codex without its shared background server

From Codex 0.164.0, `codex` starts one background server per `CODEX_HOME`, and every window's conversation runs in it with the environment of the window that started it. AZITO adds `--no-daemon` to the Codex it starts or resumes (adding and respawning windows; executing, following up and restoring tasks) only when `codex --no-daemon --help` succeeds (it takes the flag), so an alias or wrapper that already adds it before the arguments gets no second one (in a function, write it before `"$@"`). For an older codex, or when it cannot be told, the arguments stay as they were. The background server is not stopped and no configuration file is changed.

- Linux / macOS: the `$(codex --no-daemon --help …)` in the line typed into the pane asks that shell right before the launch, so the shell has to understand POSIX `$(…)` (sh, bash, zsh, fish 3.4 or later). This check has no time limit.
- Windows: the hub or agent asks the `codex` on its `PATH` and, when it supports the flag, starts it by its full path. A path containing `% ^ & | < > " ! ( )` is not asked and the launch is unchanged.
- Only a launch that starts or resumes a conversation gets it: not a subcommand such as `exec` or `login`, not a launch with `--remote`, not one that has `--no-daemon` already, and not a line that cannot be split into arguments (double quotes, `$`, `;` and other characters a shell interprets).
- Only a launch whose first word is `codex` gets it: not a line with an assignment before it (`CODEX_HOME=x codex`), nor a `codex` you type yourself.

## Runs

Every execution of a task leaves a run of its own. Status, phase, worktree, plan, PR and approval belong to the run; the task screen and `GET /api/tasks` show the newest one.

- A new run starts when the task is executed again. A follow-up, an answer, a plan approval, a recovery, waking a window and restoring from the archive all go on with the current run.
- A new run starts from the previous one's plan, summary, PR and so on (the questions and the phase are empty). A run replaced while it was still working ends as `failed` (`superseded`).
- A run that only waited for an approval and never started, when the earlier run is gone on with instead, is kept closed as `withdrawn` if it holds an approval or any record (it is shown neither on the task nor in the list).
- A status that arrives later from an earlier run is not applied.
- Each run keeps a snapshot of what it was started with (instructions, settings, place). An approval is given to that snapshot; if the source changes while it waits, approval is asked again.
- `GET /api/tasks/:id/runs` lists the runs that have started (a task key reads its own task only). There is no screen for it yet.
- A task from v0.13 or earlier that shows a trace of having run becomes one run (`migrated`). Which attempt an old record belongs to is not known, so all of them go to that run.

## Worktree-Based Execution

A Git worktree is created automatically when a task runs, so work happens on an isolated branch.

### How It Works

1. When task execution starts, `git worktree add` runs against the project's repository.
2. Branch name: uses the user-specified branch name if given, otherwise `task/{id}-{slug}` (e.g. `task/42-add-login-page`).
3. The worktree is created at `<workingDir>/.worktrees/task-<id>` and the path is recorded in the task's `worktree_path` field (protected by a regex guard in `TaskCleanupService`).
4. The worker operates inside this worktree directory.

### Benefits

- **Accurate diffs** -- The diff against the main branch can be shown precisely.
- **Isolated execution** -- Other tasks and the main branch are unaffected.
- **Works well with parallelism** -- Each task runs in its own worktree, avoiding conflicts during parallel execution.

### Worktree Creation Failure

If worktree creation fails, the task is set to `failed` status and the tmux window is cleaned up. There is no fallback to continue in the original directory (fail-fast).

### Related Fields

| Field | Description |
|---|---|
| `worktree_path` | Filesystem path of the worktree |
| `worktree_branch` | Branch name of the worktree |
| `base_branch` | The branch it forks from (can be specified at task creation) |
| `target_branch` | The target branch for push / PR creation (can be specified at task creation) |
| `summary` | Execution summary on task completion (JSON format) |
| `agent_session_id` | Agent session ID (for session recovery) |
| `skip_pr` | Skip PR creation flag |
| `branch` | User-specified working branch name |
| `working_directory` | Per-task working directory (overrides the project server's default) |

## Plan Approval

When a phase with `planApproval: true` completes (e.g. planning in the devops UnitType), the task enters `phase_review` status.

### Approval Flow

1. The worker drafts an execution plan and writes it to the log.
2. The task transitions to `phase_review`.
3. Three buttons appear on the task detail view: "Reject", "Re-Plan", and "Approve".
4. **Approve** -- Approves the plan and proceeds to the next phase.
5. **Re-Plan** -- Sends it back with a comment and re-executes the same phase.
6. **Reject** -- Rejects the plan and sends the task back.

## Structured Questions (QUESTIONS_JSON)

When an agent needs confirmation during execution, it emits structured questions via the `QUESTIONS_JSON` marker.

### Question Format

```json
AZITO_QUESTIONS_<taskId>_<nonce>: [
  {"text": "What is the kanban column layout?", "type": "select", "options": ["5 columns", "all separate"]},
  {"text": "Any additional requests?", "type": "text"}
]
```

- `select`: Choose one from a set of options.
- `text`: Free-form input.

### Answer Flow

1. When the agent emits `QUESTIONS_JSON`, the task transitions to the `waiting_input` status.
2. A question UI appears on the task detail view (select boxes / text inputs).
3. The user enters answers and clicks "Submit Answers".
4. The answers are sent to the agent and task execution resumes.
5. If the agent emits additional questions, it transitions back to `waiting_input` (loop).

### Unique Markers

Markers generated dynamically per phase (`AZITO_DONE_<taskId>_<nonce>`, `AZITO_QUESTIONS_<taskId>_<nonce>`) reliably distinguish markers inside the prompt template from the agent's actual output.

## Follow-up Instructions

You can send additional instructions (follow-ups) to a running or paused task.

### How To Use

1. Type a message into the comment input area at the bottom of the task detail view.
2. Optionally select a **phase prompt chip** to attach a phase prompt.
3. Click the "Send" button.

Phase prompt chips let you attach a predefined phase prompt (e.g. "Run the tests", "Review it") with one click. Phase prompts are managed as Sidekick packages (`/api/sidekicks`).

## Session Resume and Automatic Recovery

If the server restarts or an error occurs while a task is running, the task can be resumed using the following methods.

### Worker `--resume`

The worker (Claude Code) session is resumed using the saved session ID (`agent_session_id`) via `claude --resume <session-id>`. This preserves the LLM's conversation context and continues from where execution was interrupted.

### Automatic Recovery at Startup (RecoverStuckTasksUseCase)

On server startup, `RecoverStuckTasksUseCase` automatically detects non-terminal tasks (`running` / `in_progress`) and attempts recovery:

1. Pane liveness check — confirms whether the tmux pane still exists
2. Done-marker check — examines signal files (`/tmp/azito-pipe-<taskId>-sig-*.log`) to determine if the phase completed
3. If completed, advances to the next phase; if not, re-executes the current phase (resume)

Concurrent resumes are capped at 3 and do not block server startup (fire-and-forget).

## Stall Detection and Retry

If a worker's output does not change during execution, stalling is detected in three stages.

### Detection Conditions (3 stages)

1. **30-second activity monitoring** — Worker output changes are monitored at 30-second intervals (`ACTIVITY_THRESHOLD_SEC = 30`)
2. **2-minute idle → LLM classification** — If output hasn't changed for 2 minutes, an LLM (PaneClassifier) performs fallback classification (`IDLE_TIMEOUT = 120_000`)
3. **5-minute max (extendable)** — If completely unresponsive for 5 minutes, judged as stalled (`MAX_IDLE = 300_000`). The overall max phase duration is 30 minutes (60 minutes with extension)

### Periodic Runtime Check

Every 5 minutes, the server checks whether each `running` / `in_progress` task is registered as an
execution run. An orphaned task (not registered, and more than 5 minutes past its `updatedAt`) is
automatically moved to `failed`. Recovery is done manually by a person via
`POST /api/units/:id/follow-up`.

### Recovering from "Request timed out"

When a Claude Code worker stops on an API error (such as `Request timed out`):

1. Activity detection catches the API-error stop and sends a "Stopped due to an API error" notification (the `api_error` reason in [Activity Detection](activity-detection.md))
2. If the task is running (managed by WorkerWaiter), it automatically moves `stopped` → `failed` within `MAX_IDLE` (5 minutes)
3. If the execution run is orphaned, the periodic runtime check moves it to `failed` on its 5-minute cycle
4. Resume with `follow-up`. If the API outage is still ongoing, wait before retrying

### UI Display

In the task log view (TaskLogView), a warning bar appears when the task log connection becomes stale (no updates for an extended period). It displays the elapsed time along with a **Retry** button that re-establishes the connection.

### Retry

Clicking the Retry button re-establishes the task log WebSocket connection and fetches the latest execution state.

## Archiving and Restoring Tasks

Finished tasks can be archived instead of deleted, and restored later with their working environment.

### Archive

Select **Archive** from the task detail menu. Running execution is stopped, the tmux window and window records are cleaned up, and the status becomes `archived`. Execution logs and task data are preserved.

The "⋯" of a [thread tab](workspace.md#thread-tabs-the-new-screen) on the new screen archives and restores too (restoring there only takes the mark off: no worktree or window is made again).

The conversations of the task (thread) are stopped and archived too, those of subthreads and workflow steps included (their keys stop working).

- While a conversation is responding, has background work or something scheduled, or is open in a terminal (CLI), the request is refused with 409 `conversations_active` (number, title and what is running; `in_terminal` for one in a terminal). The screen asks, then sends again with `endConversations: true`
- What a conversation in a terminal is doing is not seen, so it is always asked about: archiving ends Claude Code there (not asked where its window is known to be gone). What else runs in that window is left, and then so is the window. It is refused while another `claude` runs there
- If one cannot be stopped (an unreachable server, say), the thread is not archived. Those already stopped stay archived, and archiving again goes on from there (`POST /api/threads/:id/unarchive` gives up and brings them back)
- A task with a run is `archived` as soon as the run is stopped. If a conversation cannot be stopped after that, 409 `conversations_left` is answered: restore the task and archive it again to finish
- A task key cannot archive a task that has conversations (403)
- `PUT /api/tasks/:id` that only writes `archived` is refused with 409 `has_open_conversations` while there are conversations

### Restore

Select **Restore** on an archived task to recreate the worktree and tmux window and return the status to `open` (an existing work branch is checked out as-is; the operation rolls back on failure).

The conversations archived with the task come back (not those archived before). None starts until a message is sent.

A thread whose run belongs to the workflow execution system is restored by taking the archived mark off only: the run keeps its state and is not resumed (`POST /api/threads/:id/unarchive`, or a `PUT /api/tasks/:id` that writes the status alone).

- The global task list has a filter for archived tasks.
- The status dropdown is disabled for archived tasks.

## References (API)

A thread (a task row, including a thread without a project) can have references. For now there is only the API, no screen.

There are 8 kinds: issue, pull request, file, storage, wiki, another thread, window (the number in `W-12`, chats included) and URL. A reference has a target, a title, who added it and when, and an artifact mark (`artifact`).

| Operation | Route |
|---|---|
| List (in the order added) | `GET /api/threads/:id/references` |
| Add `{ kind, target, title?, artifact? }` | `POST /api/threads/:id/references` (201 when added, 200 with `created: false` when already there) |
| Change the title or the mark `{ title?, artifact? }` (one is required) | `PATCH /api/threads/:id/references/:referenceId` |
| Remove | `DELETE /api/threads/:id/references/:referenceId` |

- One reference per target. Issues and pull requests are the same when host, repository and number are (case ignored). The URL of an issue or a pull request added as `url` becomes that kind
- A GitLab `owner/repo#12` does not say its host, so it is a separate reference from the URL of the same issue
- URLs must be `http` or `https`, without a user name or password
- Another thread and a window must exist when added. A file, a storage object and a wiki page are not checked. A reference stays after its target is gone
- Titles hold up to 200 characters, a thread up to 500 references (automatic ones are added regardless)
- Adding with `artifact: true` marks the reference, one already there too. Adding again without it, or with `false`, keeps the mark; only `PATCH` takes it away
- An archived thread is read-only
- Only the UI token and `operator` devices can use this

### Added automatically

A task's issue and the pull requests of all its runs become references. When the source value changes, the reference changes in the same write. An automatic reference can be renamed but not removed (409 `automatic_reference`). If a target you added first also becomes an automatic one, it stays one reference; when the source changes, only the automatic mark is taken away. An automatic reference that goes away takes its artifact mark with it.

## Artifacts (API)

`GET /api/threads/:id/artifacts` returns what a thread made, newest first (references are what it used). The list is not stored: each call gathers it from the hub's records, without asking GitHub, storage or an agent server. It answers `{ artifacts, total }`: `artifacts` holds the latest 200, `total` counts all. Every entry has `kind`, `threadId` and `at` (ISO 8601, UTC).

| `kind` | What is gathered |
|---|---|
| `pull_request` | Pull request references (no mark needed). The same one in the parent and a sub-thread is one entry, the sub-thread's |
| `note` | Notes that are not only blanks |
| `wiki` | Wiki proposals made by the thread's conversations that wait or were applied. One per page, the last one submitted. They leave the list when the conversation is gone (the proposal stays in the wiki) |
| `reference` | Marked references other than pull requests |

- Calling it on a parent thread includes its sub-threads; calling it on a sub-thread covers that one only
- The state of a pull request is not returned
- An archived thread can be read
- Only the UI token and `operator` devices can use this

## Changed Files (API)

`GET /api/threads/:id/changes` answers how much was changed in a thread and its subthreads, as file and line counts per place. It returns no diff text and no file names. It is an API only, with no screen yet, for the UI token and `operator` devices.

The answer is `{ places, omitted }`. A place is the worktree of a run or the working folder of a conversation; the same path on the same server is one place. Up to 20 places are returned, the most recently active first, and `omitted` says how many were left out. A run that used no worktree is not a place.

| `counted` | How it is counted |
|---|---|
| `base` | The difference from the run's merge target, uncommitted changes included. With several runs in one worktree, the newest run's target |
| `uncommitted` | Only what is not committed: a folder used by conversations only, and a run with no recorded merge target. Changes other people or threads made in the same folder are in it too |
| `recorded` | A run whose worktree was cleaned up: only the number of files left on record, with `null` line counts |

- `files` includes the new files git does not track yet (`untracked`); they are not in the line counts. A binary file has 0 lines and a rename is one file
- A place that could not be counted has `null` numbers and a `problem`: `gone` (no such folder), `unreachable`, `not_git`, `base_missing` (the merge target branch is not there), `git_missing`, `timeout`, `failed` (also a repository with no commit yet)
- The answer comes within 15 seconds. What was counted for a place (a failure too) is reused for 10 seconds; `?fresh=1` counts again
- It only reads, and does not rewrite the index. It fetches nothing (a partial clone that lacks what is needed is `failed`)
- Of the filters the repository registers (`filter.*.clean` / `process`) only Git LFS in its standard form is run (and not even that when a Git LFS extension, `lfs.extension.*.clean`, is registered). A place with a filter whose name is not valid UTF-8 is `failed`. A file whose filter is stopped is counted with its content as it lies. Changes inside a submodule are not counted
- The merge target is the local branch of that place: an old branch gives higher numbers

## Task Detail Tabs

The task detail view has the following tabs:

| Tab | Content |
|---|---|
| Description | Task description and details |
| Unit | Configuration of the assigned Unit |
| Git | Git information (branch, worktree status) |
| Summary | Execution summary on task completion |
| Commits | Worktree commit history (diff from base branch) |
| Diff | Diff against the base branch |

### Commit History

The **Commits** tab shows the worktree's commit history.

- Lists commits diverging from the base branch (`base..HEAD`)
- Select a commit to view its individual diff

## Task Deletion and Resource Cleanup

Deleting a task automatically cleans up associated resources:

- **tmux window** -- The tmux window tied to the task is killed.
- **Git worktree** -- The task's worktree is removed.
- **Temporary files** -- pipe-pane output files and signal files are deleted (**local server only**).

## Session Recovery

If an agent's pane (tmux window) is lost while a task is running, the session recovery feature lets you resume work.

### How It Works

- The TaskPanel checks pane liveness every 30 seconds (`paneAlive` flag).
- When the pane is lost, the status display changes to "lost" and a recovery button appears.
- Clicking the recovery button restarts the agent using the saved session ID (`agent_session_id`) via `claude --resume <session-id>`.

### When the Claude Code daemon (background) holds the conversation (#639)

Claude Code (2.1.31x and later) sometimes moves a conversation under its daemon, e.g. when it restarts itself for an update. A conversation the daemon holds keeps running after its window is closed, and `claude --resume <id>` is refused with "That session is running in the background", leaving the window back at a shell. So a wake-up from sleep (respawn / legacy recovery) and the worker restart of a follow-up first ask `claude agents --json` whether the daemon holds that conversation.

- When it does (a `kind: "background"` entry names that session id), the wake-up opens it with `claude attach <id>` as the daemon's client (`--resume` is never typed). attach does not change the session id, so the recorded one stays valid.
- When it does not, the launch is `--resume`, as before.
- When the check cannot be asked (an old CLI without the `agents` subcommand, a failed one), the launch is also `--resume`, and the execution log records `daemon_check_unavailable` with the reason. Why falling back to `--resume` is right: the `agents` listing and the daemon (background) feature entered Claude Code together — `claude --help` offers `attach` / `agents` and `--bg, --background` on the same versions — so a CLI without the listing cannot hold a conversation under the daemon either.
- Sleeping does not stop a daemon-held conversation (`claude stop` is never typed). Attaching is expected to wake the conversation on the daemon side when it needs to, then open the client (unconfirmed on real versions).
- The attach line carries the usual `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false` of every AZITO claude launch, for the client this pane starts; whether the daemon side honours it is unconfirmed.
- After the launch line is typed, the pane's process tree is checked for the worker (single-pane windows only). When it did not come up (the CLI refused and left the shell), the execution log records `worker_launch_failed` (with the pane screen's tail) and a notification goes out through a notification-only `status_change` (the task's real status is not changed, the window is not destroyed). When the check itself cannot be answered (a process listing or pane pid that cannot be read), it records `worker_launch_unverified` instead.
- **MCP blocking (#471's `--strict-mcp-config`) does NOT apply through attach**: attach opens a client of a conversation the daemon is already running with its own settings — the launch-time flags of the client mean nothing. When AZITO itself started that conversation, the daemon inherited the launch flags of that start (blocking included; UNCONFIRMED); a conversation the user started elsewhere keeps theirs.
- On a Windows host the check is SKIPPED: an npm `claude` there is a `.cmd` shim the shell-less command runner cannot spawn, so the check would answer "unknown" on every recovery — the launch stays `--resume` and no `daemon_check_unavailable` is logged (a daemon-held conversation still refuses to resume there — not solved on Windows).
- Windows with a saved pane layout are outside the post-launch check (known limit).

## Task Summary

When a task completes, an execution summary is automatically extracted and saved in JSON format. The summary can be viewed on the task detail screen.

## Skip PR Creation

Enabling "Skip PR" when creating a task causes the pushing phase to skip PR creation, performing only commit and push.

- The pushing prompt changes to "commit + push only, update existing PR if found" (controlled via `pushTaskDescription`, `pushRules`, `pushOutput` template variables).
- Completion checking skips PR existence verification (SHA match only).
- A user-specified branch name can be used for the worktree (checks out existing branch if found).

## Working Directory Override

Specifying a "Working Directory" when creating a task overrides the project server's default working directory.

- The task's `workingDirectory` takes priority across the entire execution pipeline: worktree creation, prompt template variables, push completion verification, and git info collection.
- Branch search is also linked to the task's working directory (BranchInput sends the `working_directory` parameter to the API).
- Falls back to the project server's configured directory when not specified.

## Running tasks on a Windows agent (#371)

A task runs on a Windows agent the same way, with these differences:

- The worker is the **first pane of the task's window**, started by misao from its program and arguments (no shell line, no `cd`). So the worktree is made *before* the window (after the old window is closed): execute, follow-up (a sleeping or lost window is created again, the session resumed), restore (the window is created with the worker resuming the saved session) and respawn all work this way. The size starts at 120x40.
- The prompt's completion block has no shell syntax. The worker writes the output file as UTF-8 and signals with `"<node.exe>" "<home>/.azito/harness/bin/azitoctl.mjs" signal --file "<signal file>" --marker <marker>` (file-signal mode) or `... complete --turn <token> --output-file "<file>"` (http-signal mode); questions are a JSON file passed with `--json-file`. Paths are forward-slash paths in double quotes.
- The pushing phase runs `scripts/push.mjs` (the same contract and variables as `push.sh`).
- Claude Code's trust entry is written for the project directory and the worktree, under both spellings Claude Code uses (`C:/Users/me/repo` since 2.1.x, `C:\Users\me\repo` before). The node executable in the commands is the host's own (the agent reports it in `GET /api/host` `execPath`; the hub's local server uses the hub's node), so `node` need not be on the worker's PATH; in PowerShell a command that starts with a quoted path needs `& ` in front.
- Code distribution is not available on a Windows agent (#464).

## Thread Notes

Each thread can keep one Markdown note for decisions and working observations. A new note is empty at version 0. A write sends the version it read as `baseVersion`; a successful change advances the version by one. The latest 20 versions, including their bodies, are retained, and so is the last version a person wrote, however old.

When writes arrive from the same version, the first saved body remains. A different body sent from an old version receives 409 `note_changed` with the current note. Resending a body that already matches the current note succeeds without advancing the version. Empty bodies are allowed. Notes on archived threads remain readable, but writes are refused.

## Task Logs

Every event that occurs during task execution is recorded in the execution log.

### Log Types

| Type | Description |
|---|---|
| `llm_request` | LLM request to the orchestrator |
| `llm_response` | LLM response from the orchestrator |
| `command` | Command / prompt sent to the worker |
| `output` | Output from the worker |
| `status_change` | Task status change |
| `user_comment` | Follow-up comment from the user |

### Real-Time Streaming

On the task detail view, logs are streamed in real time over WebSocket (`task-logs` mode). The UI uses a chat-style layout where each log entry is styled according to its type.
