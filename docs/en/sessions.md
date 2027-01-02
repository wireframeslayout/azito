# Headless conversations

> **Part of the experimental versions.** Available in the pre-releases v0.14 to v0.19. It is not in the general release (v0.13), and may change before v0.20.0 makes it public.

For how to use it, see [Chat](chat.md). This page is about how it works, and the API.

Chatting with Claude Code without a terminal. A process of its own per conversation (the runner) holds `claude -p --input-format stream-json --output-format stream-json`, so work goes on across a restart or an update of the hub. It runs on the hub's machine and on agent servers (Linux, macOS and Windows). Agents use the wiki over MCP ([wiki.md](wiki.md)). For a conversation on an agent server, the agent first checks that it reaches the hub (`AZITO_PUBLIC_URL`; never localhost). The key is in neither the environment nor the arguments: it is written in the `--mcp-config` file only its owner reads, and works only while the hub is connected to that runner (or is starting it). Otherwise the conversation starts without the tools, and the message's notice (`tools_unavailable`) says why.

## The screen

See [Chat](chat.md) for how to use it. It opens from **Chat** in the workspace sidebar.

## Conditions

- A conversation starts only in a folder registered for the project, or the same folder in one of its git worktrees (registering part of a repository does not open what is around it; naming the top of an added worktree starts in the same folder inside it), judged on the real path resolved on that machine. A project with no folder is refused.
- A folder is trusted once (send the path shown by the `trust_required` answer to `POST /api/sessions/trust`).
- Not available on an isolated server.
- Agent servers: the runner runs on the agent's machine, and the hub starts and reaches it through the agent. Its files are in `~/.azito/agent-sessions/<hub ID>/` there (the hub ID is `hub-id` in the data dir). A conversation survives a restart of the agent and an upgrade of it. An agent that is too old answers `agent_outdated`. On Linux, an agent running in the user's systemd needs lingering (`loginctl enable-linger`; without it a start is refused with that reason). On a Windows agent the runner is started as a one-shot task of that machine's Task Scheduler (`AzitoRunner-…`), so ending the agent's task (a restart, an update) leaves it; only while the user is signed in. Removing the agent is refused while a conversation of this hub has work there; idle processes, files and tasks are removed first (another hub's are not touched). Opening in the CLI is not available on a Windows agent yet. `ANTHROPIC_*` set only in the user's shell do not reach it.
- Agent servers, conditions and cleanup:
  - Nothing is started on a server whose harness hooks are older than chat conversations (`harness_outdated`: update the harness in the server's settings)
  - The hub names the conversation's harness in the requests that start a program or tell processes apart. A request without a name (an earlier hub) is Claude Code to the agent, and a Claude Code conversation runs on an earlier agent as before. For any other harness the hub first asks `harness-home` whether the agent can run it (`agent_outdated` for an earlier agent, `harness_unsupported` for one that lacks it; nothing is started). If the answer to a start names another harness, what was started is stopped and the start fails. For a name it does not have, the agent refuses to start or end anything and refuses `harness-home`, and where it only looks it takes any process with the conversation's ID on its command line as having it open (so after a hub is put back to an earlier version, a conversation whose runner has ended can still be archived). A conversation of a harness without a CLI is not opened in one (`terminal_unsupported`) and stays in the chat.
  - An agent may be put back to an earlier version after it was asked, and the answer to a start may be lost, so for a harness other than Claude Code the hub checks the name the runner says in `welcome` at every connection. A runner that says none or another is given nothing and ended (`agent_outdated` / `harness_unsupported`). When it cannot be ended, the refusal names the processes left (`harness_processes_left`) and that runner is not connected to again
  - An agent put back to a version without the harness ends none of its processes: a stop is refused with their numbers (`harness_processes_left`), and once they are ended by hand the conversation can be archived. While the runner is alive, only numbers whose start time and user still match what it recorded are named; when that cannot be confirmed, none is named and the refusal says so
  - A conversation a CLI has, of a harness the hub (put back to an earlier version) cannot handle, returns to the chat with "Back to chat" once the mux answers that its window is not there and no process has its ID (also the one the CLI moved to). Its record is not read, and its schedules are "unknown". A conversation the CLI had moved to is kept in the list of earlier ones (one another chat has stays that chat's). While the window is there, or cannot be looked for, it is refused (`cli_window_open`). Removing a server does the same where nothing else stops it. The screen leaves out "Open in CLI" when the conversation's `hasTerminal` is `false`
  - A runner keeps working while the server is out of reach, and the hub connects again by itself once it can. After 10 minutes with no hub, a runner refuses new questions and permission requests, and ends after the message it is on when it has no background or scheduled work (otherwise it goes on for up to 24 hours)
  - Removing a server, or changing it away from agent, is refused while a conversation there has work; idle processes and their files are removed first. A server that cannot be reached can be removed when the hub has no work of it on record (runners left there end by themselves). Declaring it isolated is refused while a conversation has a process. A change of the server's address or token makes its conversations connect again
  - Files of conversations the hub no longer has are removed from the agent at the next start
  - `azito rollback` looks at agent conversations too and refuses when a server this hub has started a conversation on cannot be reached (after checking it yourself: `--accept-unreachable <server>`)
  - A data folder moved to another machine gets a new hub ID: nothing is started while the earlier runner lives, and the same conversation is continued once it has ended. A message that had not ended when the data was moved is not sent again by itself: it is left as cut off, to be continued or ended
  - macOS agents have not been checked on a real machine (there is no arm64 agent yet)
- No permission prompts by default (`bypassPermissions`). With `default` (ask first), a permission request comes before changes and commands. Questions (AskUserQuestion) come in either mode.
- How many run at once is a limit set per server (`servers.max_chats`; 8 by default, unlimited can be chosen; it takes effect at the next start without restarting the hub) (those starting, and those with a process but no connection, count; after a start of the hub nothing is started before they are counted). Lowering the limit does not end conversations that are running. When no place is free, the process of the idle conversation (no background or scheduled work either) used longest ago is ended, and resumed by its next message; only when none can be ended is the request refused. The refusal (`too_many_conversations`) lists the conversations kept for their schedules (`scheduled`).
- **Right after an upgrade, chats still running from an earlier version (an rc without `schedules_unknown`) may not give up their place.** What they have scheduled is not known, so they are not ended to make room, and at the limit a start is refused with `too_many_conversations`. To free a place: archive the chat (it asks first, since that stops what is scheduled), or wait for its runner to end by itself (with no background work, about 5 minutes after it last did anything). Sending a message after changing the model replaces it with a runner of the current version, but "cannot be checked" is carried over and the place stays taken. Ask that chat to list its scheduled tasks: once `claude` has listed them they are known, and it can be ended to make room again.
- Until an upgrade is confirmed (`azito db confirm`), and during a rollback, nothing is started or sent. The resource check is made before a start.

## API

Operator only (a task token is refused in compat mode too). Shapes: `packages/contract/openapi.json`.

| Route | |
|---|---|
| `GET /api/sessions` / `GET /api/sessions/:id` | List (`projectId`, `archived`), and one with its turns |
| `GET /api/sessions/start-folders?projectId=&serverName=` | Folders a conversation may start in (the registered one, and the same place in each worktree) |
| `GET /api/sessions/:id/files?q=` | File names in a conversation's folder (checked as a start would, every time) |
| `POST /api/sessions/:id/attachments` | Attach a file (same limit as a window's; placed under `~/.azito/attachments/g<generation>-s<id>/`) |
| `POST /api/sessions` | Creates a conversation; the process starts with the first message. With the optional `requestId` (a UUID made by the sender), sending it again makes one conversation (`POST /api/threads/:id/conversations` too). The same ID with another project, server, folder or thread is 409 `id_reused`; if the conversation it made is archived, 409 `request_archived`. A conversation with no message yet takes the permission, model and effort of this request |
| `POST /api/sessions/:id/turns` | Send. `id` is a UUID made by the sender; the same one is accepted once |
| `POST /api/sessions/:id/interrupt` | Stop the current turn (also one the agent started). Background tasks may stop with it |
| `POST /api/sessions/:id/terminal` | Open in the CLI (`claude --resume` in a new window); the same `windowId` when it is open already |
| `POST /api/sessions/:id/chat` | Back to the chat, closing the CLI window. `end` with `endSeen` (the `running` of the `terminal_running` refusal), `conversation` (`terminal` / `chat`), `seen` |
| `POST /api/sessions/:id/confirm-stopped` | After a refusal with `unconfirmed_processes`, continue for the checked `launches` the refusal named (ends nothing) |
| `POST /api/sessions/:id/background/stop` | Stop one background task (`taskId`) |
| `PATCH /api/sessions/:id` | Name, model and effort (from the next start), permission mode (at once, or from the next start when it cannot) |
| `POST /api/sessions/:id/archive` | Archive an idle conversation |
| `POST /api/sessions/:id/turns/:turnId/resolve` | `continue` or `end` a broken turn |
| `/ws?mode=session&sessionId=` | Text as it is being written (not stored) |

`activity` is `waiting` (a question or permission request is for the user), `running` (in a turn, also one the agent started by itself), `background` (only background tasks run), `needs_resolution`, `unreachable` (an agent server cannot be reached and a runner there may be working; the hub connects again by itself once it can) or `idle`.

`number` is the running number a chat shares with windows (its `W-number`). It comes from the `windows` row of `sqlite_sequence`, the same one windows' AUTOINCREMENT ids use. It is given when the chat is created and never changes; archiving or deleting a chat does not give its number to another one. Migration 100 numbers existing chats in `id` order.

When the harness gives the conversation a new ID (`/clear`), `harnessSessionId` follows it. Earlier IDs are in `conversations` of the detail, and the turn where it changed carries a `conversation_reset` notice.

The text of a conversation is not copied into the database. `GET /api/sessions/:id/transcript` (`offset`: what follows, `before`: what came before, `conversation`: an earlier ID) reads the record on the conversation's server (the hub for `local`, through the agent for an agent server), in the conversation's configuration folder. The folder comes from the ledger, never from the screen. A conversation never known to have had a file reads as empty while there is none; one that had and has none is 404 `conversation_missing`. When it cannot be read: 503 `agent_unreachable`, 501 `agent_outdated` / `unsupported_server`, 502 `agent_bad_response` / `transcript_unreadable`.

A conversation whose record was read is noted in the ledger as having a file, so its loss is `conversation_missing` also when only a CLI wrote to it or its first turn was cut off. While it is missing, the screen reads again every 15 s and keeps the text shown.

On an agent server a conversation with a named configuration folder is read through the agent's `entries-in` / `exists-in`, and whether its CLI moved to another conversation unreported is looked at through `meta-in` / `sessions-in` (only `<folder>/projects/<folder>/<ID>.jsonl` can be read). The look for the file before a resume or "back to chat" uses the same. An older agent without them stops with `agent_outdated`; it is not taken for "no file".

## Threads

Every conversation is in one thread (`taskId`; a thread is the same row as a task).

- Creating one without `taskId` makes its thread too. A fork goes into its source's thread. On each start the hub gives every conversation without a thread (made by an earlier version, or left by a deleted task) a thread of its own; an archived conversation gets an archived thread. A workflow step's conversation is left out of this
- A thread with a project takes conversations of that project only (`task_of_another_project`); a thread with no project takes any. An archived thread takes none (409 `thread_archived`)
- The first conversation of a thread is the one opened first; a step's conversation never is
- Archiving a thread stops and archives its conversations (`sessions.archived_with_thread`). When the thread's mark comes off, those come back (a database trigger, migration 117). A message not delivered yet is not sent: its turn is `broken` (`archived`; `delivery_unknown` for one sent with no receipt that cannot be told)
- A thread made for a chat is archived with its last conversation by `POST /api/sessions/:id/archive` (not while it has a run or an active subthread). Archiving the conversation opened first makes the one that moved last take its place
- The title of a thread made for a conversation follows the title of the one opened first, until the user renames the thread

## Forks

`POST /api/sessions/:id/forks { requestId, entryUuid, title?, cwd? }` only makes the conversation's row and starts nothing (201; the same `requestId` makes one). `entryUuid` must be a reply that ended a turn in the record of the current conversation (`turnEnd`: `stop_reason` `end_turn` / `stop_sequence`). `cwd` is a folder of the same server where a conversation may start. `GET /api/sessions/:id/fork-preview` counts the uncommitted changes of the source's folder (`null` when they cannot be counted). `forkedFrom` (on the fork) and `forks` of `GET /api/sessions/:id` (on the source) link the two.

The first start is `--resume <source> --resume-session-at <uuid> --fork-session --session-id <new>`. A file under the new ID is always resumed, so nothing is forked twice. Without the source's file the start is refused (`fork_source_missing`). After the first turn the hub checks that the new file holds `entryUuid` and that no line the source has after the reply (`user`, `assistant`, `tool`, `command` with the same `uuid`) was copied between it and this conversation's first message or command (lines up to the reply that are written again do not count). The source's record is read, from its end back to the reply, only when other lines stand before that message or command (and all of it when none of them was found and there is more); lines that neither conversation is known to have written (the reply to a background task's notice, say) are passed over. When the source cannot be told (no file, unreadable, or the reply is not in it) nothing is stopped and the fork stays unchecked (opening it in the CLI answers `fork_unchecked`). Where a line of the source was copied, the hub stops the conversation (`problem: fork_point_missing`) and marks its turn failed. It does the same when `entryUuid` is not in the new file, with `fork_incomplete` instead when no turn went through. A turn of a command only (`/compact`) is checked by the command's record. One exception: when `entryUuid` is not in the new file and the first spoken line of the file is this conversation's own message or command, nothing was copied (an earlier version, which knows nothing of forks, started it as an empty conversation). It is not stopped: `forkedFrom.carried` is `false` and the screen says at the divider that the original conversation was not carried over. With any other line before it, the fork is stopped as above. What was typed in a CLI window of the earlier version is not on the hub's record and is not covered. A fork not checked yet is not opened in a CLI (`fork_not_started`). `--resume-session-at` is not listed by `claude --help` and may be gone in another version.

A conversation whose thread is archived (such as one of an archived task) cannot be forked (409 `thread_archived`); restore the thread first.

## Going back to an earlier version (`azito rollback`)

Refused while a conversation is in a turn or has background work. Idle runners are ended after the hub is stopped and before the version is switched; if one does not end, nothing is changed and the hub is started again. The check only reads the database, and works also when the upgraded hub has not started since (the chats an earlier version made have no number yet).

## Terminal windows

A feature that guesses a terminal window's conversation from its folder (window session resolution, the scan after a launch) never takes a headless conversation's ID, so a `claude` window in the same folder is not mixed up with a chat.

## Questions and permission requests

A request is written to `pending_requests` before it is shown, and a push notification is sent. They are listed in `requests` of `GET /api/sessions/:id` and in the `requests` messages of `/ws?mode=session`.

| State | |
|---|---|
| `open` | Waiting for the user. The process is not ended for being idle meanwhile |
| `answered` | The answer is written down, and sent until `claude` has it |
| `delivered` | `claude` has it |
| `expired` | It can no longer be delivered. `reason`: `cancelled` (the turn was stopped), `claude_exited`, `runner_lost`, `delivery_unknown`, `no_hub` (no hub for 10 minutes) |

Answer with `POST /api/sessions/:id/requests/:requestId/answer`. The first answer is taken; a later one gets 409 `already_answered`.

- Question: `{"action":"answer","answers":[{"selected":["..."],"text":"..."}]}` (one entry per question, in order; a single choice takes one selection or one text)
- Permission: `{"action":"allow","scope":"once"}` or `"session"` (for this conversation, when `canAllowForSession`)
- Either: `{"action":"deny","message":"..."}`

"For this conversation" adds only the allow rules and folders Claude Code proposes. When it proposes only a mode (a file edit), it turns on accept-edits (`acceptEdits`, which also lets basic file commands such as `touch` and `mkdir` run without asking). Nothing is written to a settings file: it is remembered in the database, and the same request from a later process is answered by itself.

What was asked and answered is text of the conversation, so it is removed from the database once the request is closed.

### Held answers (sent 5 seconds later)

An answer can be left with the hub for 5 seconds, during which it can be taken back. It covers the questions and permission requests of conversations (`session_request`), the confirmations and to-dos of threads (`action`), proposals to the wiki (`wiki_proposal`), approvals of task executions (`execution_approval`), the confirmations and questions of workflows (`run_step`), and the sub-threads of a batch that wait (`run_item`). `POST /api/sessions/:id/requests/:requestId/answer` is a separate route and still sends at once. Operator only (no task key, conversation key or read-only device).

- An answer of `run_item` (a sub-thread a batch waits about) is `{ action }`: `remerge` (only for one that stopped at its merge: merge again), `retry` (a new attempt), `skip`, `stop` (the whole batch), and where other sub-threads wait for it `skip_dependents` (skip them too) or `skip_unlink` (start them anyway) in place of `skip`. The detail names those sub-threads, and says whether a new attempt goes on in the worktree and how many files there are not committed. A skipped or retried sub-thread is kept, and no new attempt of it is made, until its run is seen to have stopped (the parent's progress says it waits for that).
- While a batch holds a sub-thread, starting a run of it, archiving it and deleting it are refused with 409 `owned_by_batch` (`parentThreadId`). Archiving or deleting the parent stops the batch first.

| API | What it does |
|---|---|
| `POST /api/held-answers` `{ id, source, itemId, rev, answer, openedDetail? }` | Hold. 201; the same `id` again is 200 (409 `id_reused` if the content differs) |
| `GET /api/held-answers` | The `held`, `sending` and `returned` ones; the time left is `remainingMs` |
| `POST /api/held-answers/:id/cancel` | Take back. 409 `already_sending` once it is being sent |
| `POST /api/held-answers/:id/dismiss` | Put a `returned` one away |

- `id` is a UUID the sender makes. `itemId` is `requests[].id` of `GET /api/sessions/:id` for `session_request`, the `id` of the confirmation or to-do for `action`, and the `id` of the proposal for `wiki_proposal`.
- The answer to a `run_step` is `{ action: 'approve', choice? }` or `{ action: 'reject', comment }` (the comment is required) for a confirmation, and `{ action: 'answer', text }` for a question. `comment` and `text` may not be blank and hold 4000 characters at most. `itemId` and `rev` come from `GET /api/waiting-items`.
- The answer to a `wiki_proposal` is `{ action: 'apply', acknowledgeSecrets?, confirmUnseen? }` or `{ action: 'reject' }`; its `rev` is the proposal's `revision`.
- `rev` stands for the content as it was read, and is compared both when holding and when sending. For `action` it is the `rev` of `GET /api/actions` as text. The `rev` of a `session_request` is returned by `GET /api/waiting-items`.
- What is answered only after it was opened (`openFirst` in the list: a permission request, a confirmation or to-do marked `irreversible`, a wiki proposal with something that looks like a secret, a conflict other than `none`, or automatic updates nobody has looked at) needs `openedDetail: true`, else 409 `open_detail_first`.
- `execution_approval` is an execution of a task with text from outside that waits for approval. `itemId` is the run's number. The answer is `{ action: 'approve', fingerprint }` (the `fingerprint` of the detail that was read) or `{ action: 'deny' }`. Each wait for approval has a number; when the answer is given, it is checked to belong to that wait and to be the request the person saw; if not, nothing runs and it is `returned` (`changed`). Approval and denial do what they do on the task's screen, and the audit log names the device that held the answer.
- One answer is held per item (409 `already_held`). An answer that does not fit is refused with 400 when it is held.
- An answer that could not be given becomes `returned`, and keeps why (`reasonCode`) and what was answered. It is not sent again by itself. `dismiss` it, or answer the same item again, to remove it.
- If the item is answered directly meanwhile, the direct answer goes and the held one is `returned` (`already_answered`). A confirmation or to-do gives `already_answered` when it was answered first and `withdrawn` when it was withdrawn.
- A held answer outlives the hub and is sent after the restart (after conversations are recovered). An answer of one `id` is taken once. Nothing is sent while an upgrade waits for confirmation or during a rollback.
- Once sent, cancelled or put away, the answer and the title are removed from the database.
- The notification is `held-answer:updated` (`id`, `source`, `itemId`, `state`).

### Handing the answer of a confirmation or to-do to its conversation

A confirmation or to-do made by a conversation (`actions.session_id` set) becomes `answered`; the hub then hands the answer to that conversation and makes it `done` (`delivered_at`) (`modules/actions/ActionDelivery.ts`). The text is made by `answerText.ts`, the message is of `kind: 'answer'`, and its ID is the ID of the held answer (`actions.answer_id`). What the screen does with it is in [chat.md](chat.md).

- **Once**: where a message of that ID is already written down, nothing is sent and that turn's outcome is read. A message that may or may not have arrived (`delivery_unknown`) is not sent again. A failed reply to a received message (a usage limit, say) counts as delivered
- **`deliveredAt` is when the runner took the message** (or when it was read with the tool). If it is then cut off before the answer's turn began, the action stays `done` and `deliveryReason` says why. **Continue** on the screen hands it over again with the answer's text first (what says it was cut off comes after), and the reason is removed once it arrives
- **Order**: one at a time for each conversation, in the order answered (`answered_at`, then `answer_seq` within a second). A conversation that has to wait holds back no other. An answer that cannot be put into words, or that failed for no known reason, at least 5 times over at least 5 minutes, with no message written down, is closed with the reason and those behind it go on (never while whether it was written down cannot be told)
- **When**: right after the answer, at once when the conversation changes, and every 30 seconds. A conversation that has to wait is tried again after 5 seconds, and the wait doubles while the reason stays the same (at most 5 minutes; 30 seconds for `too_many_conversations`, the limit of running conversations, and `open_elsewhere`). Nothing is done until an upgrade is confirmed, or during a rollback
- **Read with the tool**: when `ask_confirm` / `add_todo` returns an `answered` one whose message is not written down, it becomes `done` and is not sent. Until the turn of the answer's message has begun (or ended), the reply holds no answer, also when the action is already `done`: it says the answer is on its way. After the turn began or was cut off, the tool reads it. If the conversation is stopped before the tool's reply reaches it, a `done` answer may be missing from the conversation (`ask_confirm` reads it again)

`GET /api/actions?state=closed` answers the 100 answered (or withdrawn) last, newest first; with `threadId`, those of its sub-threads too.

`deliveryReason` of `GET /api/actions` is a fixed word only (never a title, an answer or an error's text).

| State | Usual `deliveryReason` |
|---|---|
| `answered` (waiting) | `waiting_input` (a permission request or question waits), `needs_resolution`, `server_unreachable`, `in_terminal`, `archived`, `not_delivered_yet`, `earlier_pending`, `settings_pending` |
| `done` without `deliveredAt` (never handed over) | `conversation_gone`, `delivery_unknown`, `archived` or `not_sent_after_break` (cut off after it was written down and before `claude` had it; not sent again by itself, `ask_confirm` reads it), `harness_unsupported`, `unwritable_answer`, `send_failed` |
| `done` with `deliveredAt` (cut off after it was received, before its turn began) | `claude_exited`, `runner_lost` |

### The list of what waits for you

Everything that waits for an answer in one list, wherever it is kept (the ledger, conversations, wiki proposals, task executions). Nothing is copied: each read asks every source. Operator only. Answers go through `POST /api/held-answers` above.

| API | What it does |
|---|---|
| `GET /api/waiting-items` | `{ items, held, unavailable, total }`. `items`: oldest first, 500 at most (`total` counts all). `held`: the held, being sent and returned answers. A source that could not be read is named in `unavailable` and the others are returned. What is in an archived thread or conversation is left out |
| `GET /api/waiting-items/:source/:itemId` | `{ item, detail }`: all that is needed to answer it. A closed one has `open: false`; 404 when there is none |

- An execution approval is always `irreversible` and `openFirst`, with no `choices`. Its detail is what `GET /api/tasks/:id/execution-approval` answers, plus the whole follow-up (`pendingFollowUpBody`); secrets by name only. When the content cannot be put together, or it is closed, it is `{ error, code }` (it cannot be approved; it can be denied). `code` is `pending_operation_window_missing` (the window to start again is gone), `server_unreachable` (the server could not be asked), `manifest_unavailable` (any other reason) or `not_pending`; what a connection said goes to the hub's log only. When the cleanup after a denied restore does not finish, the returned answer says `cleanup_pending` (the denial is written; archiving again finishes it). The list does not put the content together.
- An item carries the names of its thread (and parent) and project, `kind` (`confirm` / `todo`), `openFirst` and `choices`. `choices[].answer` can be sent as it is (the recommended one first); with none, open the item to answer it. A fixed choice carries `labelKey` (`apply` / `reject` / `done`), which the screen words in its language; with no key, or one it does not know, it shows `label`.
- The `apply` choice of a wiki proposal carries the confirmations it needs now (`acknowledgeSecrets` / `confirmUnseen`). A screen shows `secretFindings` and `unseenChanges` of the detail before letting `apply` be chosen.
- `waiting-items:updated` (no content) is sent only when the list (source, ID, `rev`) changes.

### Confirmations and questions of workflows (`run_step`)

A **confirmation** is the end of a step the definition marks `confirm = true`, or a place where a person has to decide, such as a failure. A **question** is what an agent asked with `step_report`. Both belong to `steps` runs; those of archived threads and of stopped or replaced runs are not listed.

- The confirmation of a step asked of several partners is one item, shown once all of them have ended. `partners` of the detail holds every result; `reasons` (such as why the run would go on past a failure) comes first.
- A confirmation has `titleKey: 'step'`, and `title` is the step's name. It has `openFirst: true`: open the detail before answering.
- A confirmation of an evaluation (`kind = "evaluate"`) needs `choice` where the row has no answer; `choices` of the detail lists them.
- A question has no `choices` and is answered with text. A **permission request** of a step's conversation is not listed here: it appears once, as a `session_request`.
- If what was shown differs from what is there when it is sent, the answer is `returned` (`changed`); if nothing waits any more, `already_answered`.
- The answer is `sent` once it is written; the next step is not waited for. If it cannot be started, a new confirmation says why.
- A run whose snapshot cannot be trusted shows one item with the reason (`snapshot_mismatch`) and takes no answer: stop the run and start again.

#### A step that does not write, and changed files

Before and after a step with `writes = false` (evaluations included), the worktree's HEAD, branch, changes to tracked files and new files are compared. If they differ, the step stops for a confirmation (reason `read_only_changed`). The run's progress and the confirmation show the names of the changed files (the first ten and how many more; up to 2,000 can be opened in the confirmation), where the branch and the commit went, and what to do (add an untracked file to `.gitignore` or delete it; commit what you keep).

**This does not prevent writing: it notices it and stops.** The Claude Code of such a step is not given the tools that write files (`Edit`, `Write`, `NotebookEdit`), but keeps `Bash`, which tests and builds need, so it can still write through it. It is there to find the changes ordinary work makes, not ones hidden on purpose (see "Not found" below). Writes outside the worktree and network use are not looked at.

##### What it is compared with

- **Approving** lets the run go on with the change, and the next read-only step takes the state anew (where the row that stopped is itself a failed step with `on_fail`, it goes forward, not back).
- Approving a change while other read-only steps are running makes the state at that moment the baseline (what those steps changed until then is included). While another row that found the change still waits, the baseline is kept.
- **Sending it back** runs the step again, compared with the state from before the change. If the change is left, it stops again; if it was taken back, it goes on. Nothing is reverted.
- Where the run goes on without asking a person, the same state is handed to the next read-only step, so what a process left behind writes later shows up there. Once a step that writes starts, the state is taken anew.
- Where a person is asked (`confirm = true`, a failure and so on), the state is taken anew, as the person looking may fix things.
- Read-only steps running beside each other are compared once, when the last of them ends. Which one made the change cannot be told; the confirmation is on the step that ended last.
- What a person changed in the same worktree shows up here too.
- An **untracked file** whose name a person was shown in a confirmation they approved does not stop the read-only steps that follow in that run when it changes (or is gone). The result says "Files you approved before changed again". One git tracks since, one that became a link or a folder, a renamed one and any other file stop the run as before. Only untracked files whose names stand in full in the confirmation's list are remembered (untracked files are listed first; the list holds 2,000; nothing is remembered where keeping them would take over 256 KB). Files of a submodule or a nested repository are not remembered (they stop every time). A path committed since the confirmation was made (from the HEAD of then, and the reflog of HEAD after it), or tracked now, is taken off the approved ones. Where that cannot be traced (no or expired reflog, rewritten history) the approval does not hold. A path that also has a tracked change (one taken out of the index included) stops the run.

##### What is looked at

- Ignored paths (`.gitignore` and the like) do not count. A repository that leaves output that is not ignored (test results, say) stops every time.
- A new file: its content and whether it is executable. A symlink: the text of the link. A file over 64 MB: its size, modification time and ctime instead of its content.
- Inside submodules and untracked nested repositories, the same rules as around them (HEAD, branch, `status`; ignored files do not count). A clean submodule at the recorded commit and on no branch counts as one that is not checked out, so `git submodule update --init` stops nothing.
- Files marked `assume-unchanged` or `skip-worktree`: the content of those that are in the worktree, and the list of marks (a mark alone stops nothing).
- No program of the repository's settings (filters, fsmonitor, hooks) is started by the comparison.
- When it cannot be read (git failed, more than 60 seconds in all, more than 10,000 changed or new files, more than 50 repositories inside or one that cannot be read), the step stops with "could not compare". When it cannot be read beforehand, the step is not started. Stopping the run calls off a comparison under way.
- The state taken beforehand is kept in the hub's database (names and fingerprints of content only), so it survives a restart of the hub.
- With `conversation = "run"`, a following step that writes gets the tools back in the same conversation (`claude` is started again). A person who later talks to a read-only step's conversation in the chat still has no writing tools ("Open in CLI" does not carry the restriction).

##### Not found

- What is hidden by `.git/info/exclude`, `core.excludesFile` or a newly placed `.gitignore` (`*`).
- What a change of settings such as `core.fileMode`, `core.trustctime` or `core.worktree` puts out of sight.
- What `git replace` replaces.
- What is in a submodule after its `.git` was removed (the removal itself shows up only if it was on a branch or had changes inside).
- Changes made while a person's decision is awaited.
- Changes inside `.git` (hooks, config). Their fingerprints are not compared: installing dependencies or `git push -u` changes them in ordinary work, and they are shared with other tasks of the same repository.
- What is inside a nested repository whose folder name is not UTF-8.

#### A step's conversation cannot answer

The `claude` of a step's conversation is not given the hub's operator key (`AZITO_UI_TOKEN` is empty). Inside a step the operator API cannot be used, and a skill procedure that calls the API with `AZITO_UI_TOKEN` (such as the task registration of `issue-default`) gets 401. The skills of the builtin workflows (planning, implementing, reviewing, testing, pushing) use no key; results and questions go back with `step_report`, under the conversation's own key.

- A person who opens the step's conversation by its W-number and talks in the chat is in the same conversation, so the key stays empty.
- "Open in CLI" gives no key either: it is empty in the window's environment and for the `claude` started there, also when the window is made again or `claude` is started again in it. The hub's tools (MCP), which use the conversation's own key, work as before.
- A step's conversation that an earlier version of the hub started with the key has its `claude` ended once it is doing nothing, and started again without it. A turn under way is not cut off. Ordinary chats are not restarted.
- A CLI window opened before the update and still running keeps its earlier environment (with the key) until it is closed or made again.
- A fork of a step's conversation is an ordinary conversation, and is given the key.
- This is not a complete boundary: a process of the same OS user can read the files that hold the hub's keys (`data/ui-token`, `~/.azito/operator.env`, the MCP token in the Claude Code settings). Guarding against that needs isolated execution.

## Starting and stopping a workflow

The execution profiles that steps use are added, edited and deleted in Settings → Execution profiles (operating devices only). Extra argument values may hold secrets, so the list shows only how many there are; the values are shown only in the editor.

The API that makes a `steps` run on a thread. Operator only (conversation keys, step keys, task keys and read-only devices are refused). The `claude` of an ordinary chat holds the UI token (current behaviour), so it can call this API too.

| Route | What it does |
|---|---|
| `POST /api/threads/:id/workflow-runs/preview` | What would run (steps, profiles, place, branches) and why it cannot be started. A `fingerprint` is given only when it can |
| `POST /api/threads/:id/workflow-runs` | Starts it, with the `fingerprint` that was shown and a `requestId` (UUID). If anything changed: 409 `workflow_changed` with the new preview. The same `requestId` again answers with the run it started |
| `POST /api/threads/:id/workflow-runs/withdraw` | Gives up a start that had no answer (`{ requestId }`). `{ run }` if it started, else `{ run: null }`, and the start is refused with 409 `start_withdrawn` when it arrives. Waits for a start under way. Remembered in memory for an hour (a hub that stops drops requests still on their way) |
| `GET /api/threads/:id/workflow-runs/:runId` | Where each step of the run stands (waiting, running, needs a person, done, failed, skipped, stopped, not run), its attempt, who was asked and in which conversation, and the item to decide. No extra arguments and no repository details |
| `POST /api/threads/:id/workflow-runs/:runId/stop` | Stops the run and the conversations of its steps. The process of a conversation seen to have stopped and at rest is ended (its record stays, and the next message starts one again). The worktree and branch stay. A run that has ended answers `ok` |

- A preview may leave out `request` and `workspace` (to show the steps, and the worktree of the run before as `previousWorktree`, before anything is written). A `fingerprint` is given only when both are there and there is no problem. A start needs both.
- Why a step failed or waits is kept with the hub’s words and what an agent (or the program it runs in) wrote apart, where it is written (`run_steps.reason_parts`), and returned apart (`reasonParts`). No screen tells the writer by what the words say. Where the parts are not kept or no longer make up `reason` (a row an earlier version wrote), all of it is an agent’s. The profile a run was started with is kept in `runs.default_profile` and returned as `defaultProfile`.
- A person starts what was shown, so starting is the approval (there is no approval wait). The request is the `request` of the body only; a thread's title or the text it points at never becomes the request.
- For a thread made from text someone outside wrote (`untrusted`), `externalText` of the preview holds all of the title and description, and the fingerprint covers it. A server whose input policy is `deny` refuses it.
- `workspace` is required. With `new` the run makes its own worktree. With `continue` it goes on in the worktree and branch of the run before (a Unit run's too); the preview shows the number of files not committed. Neither removes or remakes anything.
- Workflows run on the hub's own server only (isolated and agent servers are refused). A profile whose harness is not `claude`, one with extra arguments, and a skill with an unknown variable are refused before the start.
- A thread with a run of either kind at work or waiting, or one still being stopped, is refused.
- A hub that stops right after writing the run goes on with it after the start.
- Archiving a thread stops its run before closing its conversations.
- A branch name is checked by the rule of `git check-ref-format --branch` (`invalid_branch`).
- A `verify = "push"` step that reports done is not done until the hub has looked (see "Checking a push" below). When a run is over (`review` or `failed`), and such a step is done and `skipPr` is not set, the hub also asks for the open pull request whose head is the work branch and records it in `runs.pr_url` only where that branch is at the worktree's head (for a run a person let count as done)
- **The branch the pull request goes into** (the snapshot's `branches.target`) is what the thread names (`target_branch`), else the base branch chosen, where `origin` has it. For a branch `origin` does not have, a tag or a commit it is empty, which is the repository's default branch. The same for ordinary workflows, batches and automations; Unit runs are unchanged
- An open pull request that is there already is used as it is (its target is not changed, no second one is made). Where it goes into another branch than the run was shown (the default branch where empty), the push step's row keeps `pr_other_base: number actual shown`, which the screen words (`prOtherBase.ts` of `@azito/shared`). Where it cannot be opened because the target branch is not in the repository: `push_unverifiable: pr_base_missing: branch`. In a run without a batch whose request is from outside (an automation's issue too), neither the title nor the body of a PR the hub opens holds its words: they name the issue only
- Letting an item go clears `stop_pending` of its attempts, whose runs have been seen to stop. A mark left behind is looked at again when a run goes on from the batch, and passes where the run is seen to have stopped
- Where the definition has a step that pushes (`verify = "push"`), `notices` of the preview says what is to be known before the start. It refuses nothing, is not part of the fingerprint and asks nothing of the network: `push_no_remote` (there is no `origin`, so that step waits for a person), `pr_not_possible` (`origin` is a folder on this machine), `pr_uncertain` (`origin` cannot be told to be what the tool that opens the PR works with), `pr_by_hub` / `pr_by_agent` (who opens the PR: the hub where it has a key to the registered repository). With `skipPr` the four about the PR are left out, and nothing is said where `origin` cannot be read. A remote URL can hold a token, so it is neither answered nor logged.
- A run a person stopped keeps the status `failed` (`archived` once its thread is put away) and has `stoppedByPerson: true` (run progress, `run` of a thread, `run_ended` of the history; told by the reason the stop leaves on the step rows). The screens say "Stopped" and do not mark it as a failure.

Main reasons it cannot start: `thread_archived`, `project_required`, `run_active`, `trust_required`, `outside_project`, `no_base_branch`, `worktree_exists` (the place is taken, `new`), `branch_exists` / `branch_in_use`, `no_previous_worktree` / `worktree_missing` / `worktree_other_server` / `branch_changed` (`continue`), `server_unsupported`, `isolated_server`, `harness_unsupported`, `extra_args_unsupported`, `unknown_variables`, `input_policy_deny`.

#### Checking a push

When a `verify = "push"` step reports done, its row stays running (`pushCheck: "checking"` in the progress, "Checking the push" on screen) while the hub looks at the worktree. `origin` is only read (`ls-remote`).

1. The worktree is still where the run left it, on the run's branch
2. No tracked file has an uncommitted change (the number is shown). An untracked file is not a lack by itself: see "What a push takes" below (untracked files inside a submodule are not counted)
3. There is a commit the base branch does not have. With neither a commit nor a change, a person is asked ("no change"); a sub-thread of a batch is done as it is, and its row in the batch says it brought no change
4. The head `origin` has for the work branch is the local head
5. Without `skipPr`, a pull request. **First the registered repository itself is asked, through the service's API, whether its branch is at the local head** (the remote URL of `origin` is not compared). A push can take a moment to be seen, so a mismatch is read again after 2 s and 5 s. Where it still differs or the branch is not there, no PR is looked for or opened and a person is asked (where there is no branch and the repository itself cannot be read, the reason is the key and its permissions); the same when the registered URL, service, owner or name is not what it was at the start. An open one of the same repository is used (a fork's branch of the same name and a closed one do not count). Where there is none and the hub has a key to the registered repository, **the hub opens it** (by the rules of a Unit's automatic creation after a push: the thread's title, the first 500 characters of its description, the target branch as base or else the default branch)

What follows:

- Passed: the step is done (one with `confirm = true` then waits for approval) and the PR's URL is recorded
- No registered repository: done on 1–4, shown as "The pull request was not checked" (`pr_not_checked`). No key and no PR to be seen: the conversation is told once to open one, and after its next report the step is done the same way
- A commit or a push is missing: the same conversation is told once what is missing; after that a person is asked
- A PR found without a key in a public repository passes the same test of the head; where the branch cannot be read it is "not checked"
- It cannot be checked (`origin` cannot be read, the lookup or creation of the PR is refused or does not get through, the answer has no `http(s)` URL, the registration changed since the start): a person is asked. Lookups are tried three times on network failures, 5xx and 429, 15 seconds each. **A PR is asked to be opened once per check**: after a timeout or failure it is looked for again, and without one a person is asked. Only codes are kept: no error text of git or of the service, and no remote URL, reaches a row, a log, the screen or the API

##### What a push takes

The conversation of a workflow step is started with `AZITO_COMMIT_TRACKED_ONLY=1`. With it the builtin `push.sh` / `push.mjs` commit only the changes of tracked files (removals included) and what was `git add`ed: a new file is in only when the agent names it with `git add -- <path>`. What is left out is not deleted. Unit runs and conversations a user opens do not get the variable (`git add -A`, as before), and a copied Sidekick whose script does not read it behaves as before.

- Where there are untracked files, the hub tells the conversation their names once and has it decide (also when other things are missing: all is said that one time). After that nothing waits for them, and they are shown as "Files left out"
- With new files and no commit at all, a person is asked if it stays so after the agent was told (a sub-thread of a batch is not taken as "no change" either)
- In a batch, the files each sub-thread did not commit when it pushed are shown on its row in the parent and in the summary of the batch step, which the review and the approval get (with the folder where all of them can be seen). Where there are many, those of one folder are counted in one line. The review of the batch looks for needed sources among them. The pull request body says nothing of them
- What commits made after the step began changed is shown as "Changes added during this step". A merge of `origin` or a commit a person made is among them

##### When something goes wrong

- `AZITO_COMMIT_TRACKED_ONLY` reaches every process started from the step's conversation. A `push.sh` of another repository, or AZITO's own tests, run there commit tracked changes only too. Where you need the old behaviour, run that command with `env -u AZITO_COMMIT_TRACKED_ONLY`
- A conversation that was running before the hub was updated does not have the variable; the step's message tells it to set it

What the person can answer (`run_step`): have it done again (`reject`, with an instruction), look again after doing it themselves (`recheck`; the agent is not told), count it as done (`approve`; the progress and the activity keep "counted as done without a check"), or stop the run (`stop`).

The check runs outside the run's lock, so other answers of the run are taken meanwhile. A stop calls it off (the git running `ls-remote` and the requests to the service are ended, and a creation not yet sent is not sent) and nothing is written. After a hub restart a row that was being checked is checked again by the hub, without asking the conversation.

#### Carrying out several sub-threads

A step that carries out several sub-threads in order and merges them into one branch (`kind = "threads"`). It is started from “Start workflow” on the screen, or through the API.

What it takes for granted:

- The merges are made with git on the hub's machine, and only the hub's own server is worked on
- A step with `writes = true` needs a `confirm = true` step before it. A `threads` step counts as one only where the workflow the sub-threads are carried out with has a `confirm = true` step on **every route**; one that is missing, broken, or has it on some routes only does not count (checked when a definition is read and when a run's snapshot is read back)
- Where every sub-thread was skipped and nothing was taken in, nothing behind the `threads` step runs, whatever else it waits for
- No PR is made per sub-thread (their runs always have `skipPr`). There is one PR, at the parent's own push step
- The sub-threads' commits and the merges need a git identity, of the repository or of the hub (else `merge_check: identity_missing`)

Rules:

- Definition: `workflow` (the workflow each sub-thread is run with) is required, and a `target.many = true` workflow has exactly one such step. That workflow takes `input.kind = "request"` and has no `threads` step. `on_fail` cannot go back to a `threads` step or before it
- The preview and start bodies take `items` (`threadId`, `request`, `after`: what has to be done first, and `previous`) and `maxParallel` (1 to 3). The preview answers `batch` with each item's request and outside text, the workflows run for an item and for a conflict (with the layer each comes from), and `resume` and `previous` below. A problem of one sub-thread carries its `threadId`
- Not started: on a machine other than the hub's (`server_unsupported`), on an isolated server, with no sub-thread (`items_required`), a sub-thread of another project, one another batch holds, an archived one, one with a run at work, an order that goes in a circle, a batch inside a batch. Automations do not start one
- Merging (`merge --no-ff`) is one item at a time. Nothing is done and a person is asked (`merge_check: …`) when the sub-thread's folder has uncommitted changes (untracked files a push left out or a person approved are not counted: only commits are merged; where such a file stands in the way of a conflict fix, the fix request and the confirmation name it: `fix_blocked_by_untracked`. Choosing to have the AI redo it, once you have moved the file, runs the conflict fix again, not the sub-thread's whole work) or is on another branch, when the parent has a change in a tracked file, its head is at a commit the batch does not know, or git is in the middle of an operation there, when there is a file git could lose without saying so (untracked or ignored), or when a file marked `assume-unchanged` / `skip-worktree` is edited. No hook, signature, editor, autostash or rerere of the repository takes part. Directory renames are not followed: a file added to a renamed folder stays under the old name. While the git of a merge is not known to have ended, the item stays held and is looked at again every 60 seconds
- A conflicting merge is taken back (`merge --abort`) and the built-in `merge-fix` (`standalone = false`: it cannot be started by itself) is run once per item; the second conflict is `merge_conflict`. Such a confirmation offers `remerge` (merge again, no new run); where the parent's head had moved, this accepts the commit that was shown. When `merge --abort` itself fails and the merge is left, the reason is `merge_left_in_progress`
- In the run's progress (`GET …/workflow-runs/:runId`) the `threads` step has `items`: each one's state (`waiting`, `running`, `merging`, `confirm`, `done`, `skipped`, `carried`, `deleted`), what it waits for, its attempt, the sub-thread's run, the merged commit, the confirmation that waits (the batch's, or one of the sub-thread's run), the step the run is at (`current`), whether it is archived, and whether it is not known to have stopped (`unstopped`). The parent thread's activity keeps what was taken in, gone on without and conflicted (`batch_item`)

How to use the screens is in [Carrying out several sub-threads together](./batch.md). `POST /api/threads/:id/subthreads/from-issue { url, title, body }` returns the child **made from** the same issue (host, repository, number) where there is one (`archived: true` if it is put away; a child holding the short form `owner/repo#12` counts, one that only refers to the issue does not). A new child is `untrusted`, with the issue's body as its description, and is not returned to a read-only device before it has a run. The candidates are `GET /api/threads/:id/batch-candidates` (git is not read, so the preview decides whether a run can start). The mark of a sub-thread a batch holds is `batch` of `GET /api/threads`.

##### Going on from the batch before

Starting the parent with `workspace: "continue"` looks at the batches that worked in that worktree and decides what is made of each sub-thread. `batch.previous` of the preview lists those of before (state, request, what each waited for); `batch.items[].resume.verdict` says what happens, and `resume.choices` the values of `previous` that make something else of it. `batch.pushes` says whether the parent's workflow has a step that pushes, which is what makes the one PR. To **leave one out**, do not list it in `items`.

| How it was | `verdict` | `previous` it takes |
|---|---|---|
| Done, same request, workflow and settings; its merged commit is in the parent's branch | `carry` (not run) | none, `redo` |
| Done, but the request or the like changed | `carry` (`changed: ["fingerprint"]`) | none, `redo` |
| Done, but the sub-thread has had another run since (`ran_since`), or its branch has commits that were not taken in (`committed_since`) | `choose` | `carry`, `redo` (required) |
| Done, but the merged commit is not in the parent's branch | `merge` when merging is enough, else `continue` | none, `redo` |
| Skipped, waiting for a person, failed, stopped, or not yet started | `continue` (`new` without a worktree) | none, `continue` |
| Not in the batch before, with a worktree of a run of its own | `choose` | `continue` (required) |
| Not in the batch before, with nothing | `new` | none |

- `resume.worktree` gives the sub-thread's branch, the branch it started from, how many commits would come into the parent's, and `otherBase` when it started from another branch than the parent's. It is not refused for that
- `resume.laterCommits` is how many commits (merges left out) were made on the parent's branch after a carried item was taken in. **It is carried over also when a `git revert` has undone it**, so look at them when there are any
- What is made of each, and the heads of the sub-threads and the parent, are in the snapshot and its fingerprint: a change after the preview answers 409 `workflow_changed`
- As the batch step begins, each carried sub-thread's merged commit is looked for in the history of the parent's head. When it is not there (`merge_check: carried_missing`) or that cannot be read (`merge_check: carried_unreadable`), a person is asked, and can `remerge`, `retry` or `skip`
- Commits the steps before the batch made on the parent's branch are accepted: the head at the start and the end of each step is recorded and followed. A commit a person added or removed while a confirmation waited is not, and is asked about (`parent_moved`) before a merge. A commit a person makes while a step is at work cannot be told from that step's
- When a sub-thread's worktree (place, branch, head, number of uncommitted files) has changed while its item waited for its turn, nothing is done and a person is asked: `merge_check: sub_changed` for one that was only to be merged (`remerge` takes the head as it is now), `resume_changed` for one that was to go on. `retry` goes on with it as it is
- While a sub-thread or a git of the batch before is not known to have ended: `previous_batch_unsettled`
- An earlier version cannot read the progress of a run that went on from a batch (lists and threads still open)

#### What a workflow run leaves

- The worktree a `steps` run made (or went on in) is **not removed or made again while it holds changes that are not committed (untracked files included), or while that cannot be told**. It is also kept when it is on no branch. A branch is never removed automatically.
  - It is kept too when it has an ignored (`.gitignore`) file of its own, such as `.env`, or a file marked `assume-unchanged` / `skip-worktree` (sparse checkouts included). Folders ignored as a whole (`node_modules/`, `dist/`) are taken to be what can be made again, and are removed with it. The worktree is kept when one of them holds another worktree (at any depth) or another git repository (the ignored folder itself or directly in it; deeper repositories are not looked for). Deleting a task first ends the idle processes of its step conversations (the conversations stay). On Windows a folder some process has open is waited for a few seconds, then kept with the reason. When the hub went away before it wrote down that a worktree was made, the worktree counts as the thread's if git lists it on the branch that was planned.
  - A branch left by an earlier run that holds no commit is moved up to where the base branch is now and used (a work branch you name is used as it is). One with commits is reported before the start (choose another work branch name to start).
  - A task whose server is no longer registered, so that its worktree cannot be checked, is answered 409 `worktree_unverifiable` and can then be deleted after confirming (`?forgetWorktree=true`; whatever is there is not touched).
  - A server with a `steps` run at work cannot be removed. While a project is being deleted nothing is started in it (409 `project_closing`).
  - Archiving a thread (subthreads too): a clean worktree alone is removed. What is kept is listed with its reason in `keptWorktrees` of the answer; after restoring the thread, go on in it with `continue`.
  - Deleting a task: with changes it answers 409 `worktree_has_changes` and the task stays.
  - A Unit execution (execute, approval, follow-up, retry, restore): 409 `steps_worktree_kept` while the worktree is there. After it is gone, a Unit run takes over neither the place nor the branch, and does not make a workflow branch again.
- A conversation that is not seen to have stopped counts as at work. `stop` answers 409 `steps_still_running` with what is left, and another `stop` asks again. Meanwhile new runs of either kind, deleting the task or project and archiving are refused, also after a restart of the hub.
- Before anything is said to a step's conversation, the worktree's place, repository and branch are checked to be those of the start. If not, nothing is said and the reason waits for a person. **The same holds when a step of the run itself changed the branch**: the next step stops for a person.
- One branch is never given to two runs (`git worktree add --force` is not used). The later one shows `branch_in_use` at its first step.

## Background work

A `run_in_background` command and the like keeps running after its turn is completed, and when it ends `claude` starts a turn of its own. While any runs, the process is not ended for being idle. One that never ends (a dev server) is not ended behind the user's back: it is listed in `background` with an operation to stop it. A conversation with background work cannot be archived, and after a settings change a message is refused until the work is stopped. The exception: with no hub for 24 hours the runner ends once the current turn is over, background tasks included, and the next hub puts a `background_ended` notice on the turn.

## Schedules

The runner copies what `claude` has scheduled (`CronCreate`, `ScheduleWakeup`) from the `tool_use_result` of its output (`claude` is the authority: a `CronList` result replaces the whole list; it also lists the wakeup, as a one-off of the same time under another ID, which is not counted twice). It is not mixed into `background`; a conversation shows it as `schedules`.

| Schedule | New start (`--resume`) | Stops counting |
|---|---|---|
| Recurring `CronCreate` | Kept | Deleted, or `maxAgeMs` after it was made |
| One-off `CronCreate` | Kept | Fired, or 10 minutes after its time |
| `ScheduleWakeup` | Lost | Fired, 10 minutes after its time, or `stop` |
| Made before `/clear` | Lost (when the conversation after `/clear` is resumed) | As above |

- A firing is told by the `command_lifecycle` line of the turn it begins (`state: started`, `wakeup_source`): `loop_wakeup` removes the wakeup, `schedule_wakeup` one one-off per line: the earliest of those due (from 2 minutes before), and none that is not yet due while a recurring one is. For an older `claude` without the line it is guessed from the `init` of a turn it started by itself.
- A runner with something scheduled is not ended for being idle or to make a place. `shutdown` with `ifIdle` does not refuse for schedules (a settings change and a rollback can end it).
- The list is written to `schedules.json` in the conversation's folder and read by a runner that resumes the same conversation ID. What a new start loses is noted as `schedules_lost`. A file that cannot be read is noted as `schedules_unreadable`, is not taken as "nothing", and keeps the runner for 24 hours from its last activity.
- The list also says which runner wrote it (`instance`). When another runner has run since (after going back to an earlier version, which writes no `schedules.json`, and using the chat there), it starts as unknown, even when empty: its entries are still shown, but until a `CronList` they do not keep the runner (a list without `instance` differs, below). Launches that started nothing do not count. A list without `instance` (written by v0.15.0-rc.1) is judged by whether a runner started after the file was last written (every runner writes the list as it starts, so otherwise the last one wrote it). A clock that was put back looks the same, so this only shows the list as unknown: its entries still keep the runner (a deleted one may go on holding a place until `claude` lists what it has).
- While there is a schedule that would be lost, changed settings do not start `claude` again: the message goes with the current ones (except for a stricter permission mode).
- A change of the permission mode is sent to the running `claude` (`set_permission_mode`) through the runner (`permission_mode` in `welcome.features`) and applies at once. When it cannot (an older runner, `error`, no answer in 10 seconds), a change to no prompts waits as above and any other starts `claude` again as soon as it is free.
- Before a process is ended for a new start, it is checked that a start is possible. A start that then fails puts a `schedules_stopped` notice.
- A subagent's `CronCreate` / `CronDelete` / `ScheduleWakeup` (its lines carry no `tool_use_result`), and a line with several results, make the list unknown until the main conversation's `CronList`.
- The first start after the turn of ownership changed (to the CLI and back) takes a list that was not empty as unknown. Its entries are still shown, but until a `CronList` only the 24 hours of an unknown list keep the runner for them.
- A fork's first start looks for the source conversation's `schedules.json` among the other conversations of the machine (the real `claude` copies the source's jobs under the same IDs). With schedules in it, the fork starts unknown and gets a `schedules_copied` notice. When the source's list is unknown, cannot be read or is not found (archived or cleared since, say), it starts unknown without the notice. Only a source known to have none makes it start with none.
- A `schedules.json` that cannot be written does not stop the conversation: it is tried again, noted once as `schedules_unsaved`, and the old file is removed.
- Archiving and **Open in CLI** are refused with `schedules_active` while something is scheduled (or it is not known), and pass with `endSchedules: true`. The refusal for background work (`background_running`) comes first.
- When a CLI window cannot be made because of the mux, the answer is `app_control_blocked` (Windows application control refuses misao; for the hub's local server Windows is asked at the time of the failure) or `mux_unavailable` (anything else, also when it cannot be told).
- Handing over to the CLI, the hub notes where the conversation's record ends (`sessions.cli_record_offset`). Taking it back, `sessions.schedules_unknown` is set when there is a `CronCreate` after that point (in the whole record, when it is another conversation now) or the record cannot be read (`scheduledInRecord.ts`). The next runner is told, and starts its list as unknown. The same mark is set when a conversation is handed over with something scheduled, so that it shows as unknown between the way back and the next start. The record is also looked at when the chat gets it back because its window could not be made a second time. Writing another conversation ID or configuration folder sets `cli_record_offset` to 0 in the same write. An earlier version changes the conversation without knowing that column, so the conversation the place is of is kept in `cli_record_conversation`: for another one, it counts as 0. A chat upgraded from v0.15.0-rc.1 while open in the CLI may be shown as unknown even if a schedule was only deleted there (no schedule is lost, and a list from `claude` clears it).
- The mark is taken off on connecting to a runner that can be told of it (`schedules_unknown` in `welcome.features`). With a runner without that (an agent not updated yet) it stays, and a `schedules_uncounted` notice says so.
- The schedules of a runner without `schedules_unknown` (one still running from an earlier version) are never taken to be none, whatever it lists: they are shown as "cannot be checked" (what it lists stays shown). Beyond the screen, such a conversation is not ended to make room, opening it in the CLI or archiving it asks first, and a fork takes the doubt over. Stopping runners to go back a version still reads what the runner itself says.
- A runner or a `claude` that ends with something scheduled (or unknown) without the hub having asked sets the same mark. When the chat gets the conversation back because no CLI window could be opened, a `schedules_stopped` notice is added too.
- From 10 minutes without a hub, questions and permission requests of a scheduled turn are refused, and the next hub puts a `request_refused` notice on the latest turn.

## Delivery

1. A message is written to `session_commands` before it is sent.
2. The runner writes down the ID before it hands the message to `claude`, then answers with a receipt. An ID is never handed over twice.
3. A message without a receipt is sent again only when it is certain `claude` never had it.
4. Messages and interrupts go in the order they were accepted; no new message is sent until the earlier ones are decided. An interrupt is bound to its message and runner: it is delivered or expires, and never stops a later one.
5. When that cannot be told it is not sent again: the turn is `broken`, and no further message is accepted until the user decides.

## Messages between conversations

The agents of headless conversations, and terminal agent windows (Claude Code, Codex, and harnesses such as `generic` with no automatic notice path), send each other messages by conversation number (`W-n`). A message is written by another conversation's agent, not by the user, and is not an instruction or an approval. `message_read` and the terminal command's `read` return a fixed `notice` saying so, and so does the delivered notice. A terminal agent is never sent the body in its notice and is never typed into: what was already in its input box is kept.

The ledger is `conversation_messages`. A message has an `id`, a `threadId` (the first message of the exchange), a `replyTo`, the canonical numbers of sender and receiver (`fromNumber` / `toNumber`), the sender's name when it was sent (`fromName`, or `W-n` when it had none), its body, the command ID of its notice (`noticeId`), its state, a reason, timestamps, and how it was delivered (`notifiedVia`: `chat` or `terminal`; `null` for rows from before this column). Messaging is configured separately for conversations (`sessions.messaging_enabled`) and terminal windows (`windows.messaging_enabled`); both are off by default. A message can be sent only when both sides have it on.

A terminal agent uses the harness command `azito-message.mjs` (skill `/azt-message`; see `docs/{ja,en}/harness.md`) to list peers, check its unread inbox (`inbox`), send, read and reply instead of MCP.

### Numbers

- A number is `W-<positive integer>` (`^W-[1-9][0-9]*$`). `sessions.number` is looked up first, then `windows.id` (numbers share the `windows` AUTOINCREMENT with `sessions`)
- A window with `sessions.window_id = windows.id` (a conversation opened in the CLI) maps to that conversation's canonical number (`sessions.number`); any other window is a terminal target
- An archived conversation is `conversation_not_found`
- After a terminal conversation is moved into a chat (`session_windows`), the old window's number names that chat. The ledger's `fromNumber` / `toNumber` are rewritten to the new number as it moves (`requestedToNumber` stays as written) and put back when the move is refused, and the messaging setting goes along. A window moved from twice names the first chat, also while the second move is under way (the ledger and the setting are the first chat's too). The window's `messaging_enabled` is set to 0 as it moves; `overview` of that number answers `available: false` with no peers, and `PUT /api/messages/enabled` answers 404 `conversation_moved`. `whoami` in a window that stayed answers 404 `conversation_moved`. Notices wait with `conversation_moving` while a move is under way
- The `number` returned by `message_peers`, `GET /api/messages/peers` and `azito-message.mjs peers` is `W-n` and can be passed directly as a destination. Sending and replying accept only the `^W-[1-9][0-9]*$` form

### Peers

Lists the other conversations that accept messages, with number, `kind`, name, project, activity, `harness` and `wakes`. `kind` is `chat` (headless, including a conversation opened in the CLI, listed once as a chat) or `terminal` (a terminal agent window). `harness` is `claude`, `codex` or `generic` (chats are `claude`). `wakes` says whether the hub can deliver a notice by itself (`true` for a headless chat; for a chat opened in the CLI or a terminal window, `true` when `wakePathOf` is non-null). Terminal windows appear only when `canMessage` holds (see below), with `activity: null`. Windows such as `generic` with no `wakePath` are listed with `wakes: false`. One's own number is not listed, and a conversation with messaging off gets an empty list. The MCP tool `message_peers` and the API `peers` return the same list.

### The four MCP tools

Who sends and who reads is fixed by the conversation of the key (`access.sessionId`), never by an argument. They are given to the `claude` of a chat and of a CLI window with the same MCP key as the hub's other tools (`wiki_*`). A terminal agent uses `azito-message.mjs` instead of these.

| Tool | Arguments | What it does |
|---|---|---|
| `message_peers` | none | Lists the other conversations that accept messages (both sides enabled, including terminal windows that satisfy `canMessage`), with `number`, `kind`, `name`, `project`, `activity`, `harness` and `wakes` |
| `message_send` | `to`, `text`, optional `id` (UUID) | Writes the message to the ledger as `pending`. The body is 1 to 64,000 characters. Sending to oneself is `to_self`. Answers `{ id, state, wakes }` |
| `message_read` | `id` | Reads a message sent to this conversation, answering `from`, `sentAt`, `replyTo`, the fixed `notice` and `text` |
| `message_reply` | `id`, `text`, optional `newId` (UUID) | Replies to a received message, to its sender, in the same exchange (`threadId`). Answers `{ id, state, wakes }` |

- The `id` of a send or reply is idempotent: the same `id` with the same content returns the existing `{ id, state, wakes }` (`wakes` says whether the current destination receives notices by itself); different content gets 409 `id_reused`
- A destination with `wakes: false` is not notified automatically: the message stays `pending` (`no_wake_path`) in the ledger until the destination checks its `inbox` and `read`s it (`wakes` changes when the terminal's harness or destination changes)
- Arguments with the wrong shape (`to` not `W-n`, a body outside 1 to 64,000 characters, an `id` that is not a UUID) are `invalid_input`
- A missing or archived receiver is `conversation_not_found`; either side having messaging off is 409 `messaging_off`; reusing an `id` with different content is 409 `id_reused`. Only the receiving conversation can read a message; anyone else gets `message_not_found`
- `message_read` moves a message to `read` the first time it is read, whether it is `pending`, `notified` or `failed`

### Starting a terminal agent and enabling messaging

A terminal window that can take part in messaging is decided by `canMessage`: a window on a `local` Linux server on the hub's own machine that is not a task window (`owner_type = 'task'`) and has an agent harness (`harnessOf(workerType)`: `claude`, `codex` or `generic`). A shell-only window (no `worker_type`), an unknown harness, Windows, macOS, agent / SSH server windows and task windows are not eligible (`terminal_not_supported`).

Whether a notice can be delivered automatically (`wakePathOf`) is the subset where the harness is `claude` (`claude_socket`) or `codex` (`codex_queue`). A `generic` window has `wakePath` `null` but `canMessage` `true`, so it stays in the ledger as `no_wake_path`. `peers` uses `canMessage`; delivery (`TerminalCarrier`) and the launch-argument check use `wakePathOf`.

A terminal window's Claude Code, when messaging is enabled before it launches, gets one extra launch argument: `--settings '{"crossSessionInbound":"accept"}'` (not added again when the launch already has that setting). This is added only where `wakePathOf` is `claude_socket`, never on Windows, macOS or an agent server, so opening a chat in the CLI and restoring a window keep working there. The same decision is used by `cliLaunch`, `buildRespawnLaunch` and `launch-agent`. Whether `--settings` is already present is checked directly on the argument elements when the launch is an array, and by splitting words the same way `splitCommandLine` does when it is a string: a quoted `'--settings'` is found, and a line that cannot be split is not given another one. A disabled window's launch arguments are unchanged. A running Claude Code only reads the setting when it starts, so `PUT /api/messages/enabled` answers `restartNeeded: true` only for a terminal window or a chat opened in the CLI with `wakePath === 'claude_socket'` when it changes from off to on (headless chats, Codex windows and already-enabled targets get `false`); disabling answers `restartNeeded: false` and stops delivery at once.

Before writing a notice the hub checks that the arguments of the receiving `claude` process (`/proc/<pid>/cmdline`) carry this setting (`crossSessionInbound: "accept"` in the JSON of `--settings`). Without it nothing is written and the message is `later` (`restart_needed`): a terminal opened before messaging was turned on would otherwise ask for an approval, and it receives once opened again. **A terminal that allows `crossSessionInbound` only in your own `settings.json`, or was started with `--settings <file>`, does not receive by itself.** The message stays in the ledger and can be read with `inbox` and `read` as before. Arguments that cannot be read give `claude_not_verified`. A terminal with `--settings` of its own that does not have it is `own_settings` instead: opening it again adds nothing, so the screen says to ask the agent there to read its messages.

No launch argument is added to a Codex window (`codex queue` can hand a notice to a running conversation from outside). Enabling answers `restartNeeded: false` and prompts delivery of what waits at once.

**Warning**: a Claude Code started with this setting accepts inbound messages from other Claude Code sessions of the same OS user without asking. Enable messaging only on windows whose host you trust to run that user's Claude Code sessions.

### Delivery

1. `message_send` / `message_reply` only write to the ledger as `pending`; the dispatcher delivers. `NoticeRouter` sends terminal windows and CLI-opened conversations to terminal delivery (`TerminalCarrier`, which chooses `ClaudeSocketWaker` or `CodexQueueWaker` by `wakePath`) and the other headless conversations to chat delivery (`ChatNoticeCarrier`)
2. Headless conversations: the dispatcher takes messages per receiving conversation, oldest first, and hands a fixed notice line (only the sender's `W-n` and the message `id`, never its body) to that conversation's `SessionService.send` with `kind: 'notice'` and `noticeId` as the command ID. It takes the same recording and receipt path as a user's message, so a hub that stops half way never hands the same notice over twice
3. It runs when a conversation changes (`SessionEvents`, only when that conversation has `pending` messages) and on a look every 30 seconds. A target that answered `later` is not tried again for at least 5 seconds; changes in between are merged into the next pass, not dropped. `terminal_not_supported` and `no_wake_path` are not put on the retry timer. A `pending` message with `reason === 'no_wake_path'` is tried again by `kick()` / `drainTarget()` only when its current target has a `wakePath` (the window's harness changed). There is no immediate retry at the moment the harness changes; the next `kick` (within 30 seconds) looks again. A `no_wake_path` `pending` message is not turned into `failed` or `read` by the 60-second unread watch, the message limit or the 30-second look, and it does not delay delivery to other conversations
4. A chat receiver in the middle of a turn accepts a message on the same path as a message. Reasons that will pass (`earlier_pending`, `open_elsewhere`, `trust_required`...) answer `later`; reasons that will not answer `failed`

#### Delivery to a terminal agent

How each harness is delivered to:

| Harness | `wakePath` | Delivery | Launch argument |
|---|---|---|---|
| Claude Code | `claude_socket` | Writes one JSON line to Claude Code's messaging socket | Adds `--settings '{"crossSessionInbound":"accept"}'` when messaging is enabled |
| Codex | `codex_queue` | Starts `codex queue --thread <conversation ID> --message <notice>` (an argv array, no shell) | None |

Common checks (`TerminalCarrier`):

- Targets are windows that satisfy `canMessage`. Among them, a window with `wakePath === null` (such as `generic`) stays `later` (`no_wake_path`) in the ledger and is not put on the retry timer (it is tried again once a `wakePath` exists). Terminal windows outside `canMessage` (shell-only windows, agent / SSH servers, Windows, macOS, task windows, unknown harnesses) stay `later` (`terminal_not_supported`) in the ledger
- When another window row has the same `agent_session_id`, nothing is handed over and the outcome is `later` (`session_ambiguous`). For a chat opened in the CLI this checks other rows against the window's `harness_session_id` and the conversation ID it uses
- A window without a conversation ID is `later` (`claude_not_running`) for `claude_socket`. For `codex_queue` the recipient is chosen after `codex queue --help` (see "Delivery to Codex" below); with no running conversation and no recorded ID it is `later` (`agent_not_running`)
- Before writing or starting, it checks whether chat delivery already handed the notice over (`commandState(noticeId)` is `received`, when the hub stopped after `claude` took it and before writing the ledger). If so it writes nothing to the socket and records `notified` with `notified_via = 'chat'` (if the ledger write fails: `later` with `ledger_error`)
- A conversation opened in the CLI uses its CLI-side ID (`cli_session_id`, else `harness_session_id`) and config folder (`cli_config_dir`, else `config_dir`, else `~/.claude`); its notice points at the MCP `message_read` (the CLI's Claude Code has MCP). A terminal Claude Code window uses `agent_session_id` and `claude_config_dir` (else `~/.claude`). For a terminal window its notice carries a runnable `node "<location>" read <id>` using the hub's own `azito-message.mjs` location (`local` means `harness/bin/azito-message.mjs` in the bundle or checkout), or names the `/azt-message` skill when the location is unknown or cannot be quoted safely
- A warning that a notice cannot be delivered now is logged only when the reason changes for that recipient (not on every retry), and is cleared once delivered

##### Delivery to Claude Code (messaging socket)

- It reads Claude Code's session records under `<config folder>/sessions/<pid>.json` and looks only at a candidate whose `sessionId` matches the conversation's ID. Broken or partial JSON, files over 64 KiB and symbolic links are skipped without being read. It never guesses from a folder name
- A candidate must be verified: its process is alive (`/proc/<pid>/stat` state is not `T` or `Z`) and the record's `procStart` equals field 22 (start time) of `/proc/<pid>/stat`. A candidate that cannot be verified (`procStart` or `/proc` unreadable) is not used; when no other valid candidate exists the result is `later` (`claude_not_verified`). Hubs on platforms other than Linux also stay `later` (`claude_not_verified`)
- `lstat` checks that the socket's parent folder is a directory (not a symbolic link) owned by this hub's user (the same uid), and that the socket is a socket (not a symbolic link) owned by the same uid. Only the absolute path in Claude Code's record is used
- With exactly one valid candidate it connects, and before writing records `notified` and `notified_via = 'terminal'` in the ledger. If that record cannot be written (an error or 0 rows changed), nothing is written to the socket and the result is `later` (`ledger_error`). Once recorded, one JSON line (`{"type":"user","msg_id":<noticeId>,"uuid":<noticeId>,"priority":"next","message":{"role":"user","content":<notice text>}}`) is written there. It does not contain the body. `CLAUDE_CODE_MESSAGING_TOKEN` is not used. Connecting through the end of the write is bounded by 5 seconds
- No candidate is `later` (`claude_not_running`); two or more are `later` (`session_ambiguous`). A failure before the write starts is `later` (the OS error code, or `socket_error` / `socket_closed` / `timeout`) and is tried again. Once the ledger is recorded, a failure, timeout or close counts as delivered whether or not the write had started and never goes back to `pending` (it gets `unread_in_terminal` after 60 seconds if unread). The same notice is never written twice
- A socket swapped between verification and connect cannot be told apart (Node has no `connectat`). The owner checks narrow that window, and a notice carrying no body means a swapped socket receives no message body. No other conversation's socket is written to

##### Delivery to Codex (`codex queue`)

- The recipient is chosen last: after `codex` is found and `codex queue --help` is answered. The window row, its messaging setting and duplicate records are read again then, before the ledger is committed and `codex` is started. A conversation change while `--help` is pending never sends the notice to the previous conversation
- A running Codex conversation is found only for the Linux hub's own windows: the first pane's process and its descendants are searched breadth-first for the **first `codex`**, which is the window's Codex (only on a local Linux server whose `/proc` can be read). It is told by the program a process runs, from its own arguments (`/proc/<pid>/cmdline`): `codex` itself, or `node …/bin/codex` (installed with npm). `codex` in the arguments of a shell, an editor or AZITO's supervisor does not count, and the search goes on below it. A subcommand that is not a conversation in a terminal (`exec`, `app-server`, …) is not the window's Codex; when nothing else is there the result is `later` (`agent_not_verified`). Nothing below it is traversed, so a `codex exec` started from a shell under the window's Codex and a `codex app-server` are not inspected. With npm, `node …/bin/codex` and the program it starts directly are treated as one process. The rollout files that process holds open are read. Codex holds the current conversation's rollout open while running, and `/new` followed by a message opens the new rollout too. Each open rollout is classified by `CodexTranscriptSource.classifyCodexRolloutFile` as main / subagent / unknown; subagent rollouts (`thread_source: 'subagent'`, `source` holding `subagent`, or a parent thread) are left out, and the **last written** main rollout is the current conversation
  - Codex is running but has no open rollout (none besides subagent rollouts) → `later` (`agent_not_running`)
  - If any candidate rollout is unknown (its first line cannot be read, is truncated or too large, is not JSON session metadata, an open rollout became `(deleted)` or vanished at `stat` after the listing) → do not commit the ledger; answer `later` (`agent_not_verified`) and never pick the previous conversation (the recorded `agent_session_id`)
  - Codex is not running (the pane or window is closed) → use the recorded `agent_session_id` (it arrives when the conversation is opened again). If that ID is not a UUID or its rollout file is not found, the result is `later` (`agent_not_running`) and the ledger is not committed (it stays `pending`). The rollout is looked up with the transcript reader's `CodexTranscriptSource.findSessionFile` under `<CODEX_HOME or ~/.codex>/sessions`. The hub's `CODEX_HOME` (else `~/.codex`) is the reference so it matches where the window's Codex looks; when they differ the message stays `agent_not_running`, so a `CODEX_HOME` set only in a shell profile has to reach the hub's environment too
  - Processes or open files cannot be inspected (a non-Linux hub; the window, server, pane, process list or `/proc` cannot be read) → `later` (`agent_not_verified`); nothing is guessed
  - When the found conversation differs from the record, deliver to it and correct `agent_session_id` on the window too (through `windowRepo.update`, which also aligns the saved pane layout's first pane, so reopening the window resumes the new conversation). If another window already holds that conversation, deliver nothing, answer `later` (`session_ambiguous`) and leave the record as it is
  - After `/new`, until the first message is sent, the open rollout is still the previous conversation, so the notice goes to that previous conversation; if it is unread after 60 seconds it gets `unread_in_terminal` ("端末で未読")
  - Codex 0.164.0 and later uses a resident `codex app-server` by default, and notices are not delivered to such a window (only the window's own Codex is inspected, so it has no recipient). A window started with `codex --no-daemon` receives them. Windows opened by AZITO are handled in #944
- The `codex` executable is looked up on the `PATH` of the same minimal environment a window is started with (only the allowlist keys of `buildCodexEnv`, shared with `CodexExecClient`; `CODEX_HOME` is decided by the hub's local setting, never `AZITO_*` or hub secrets). This is the hub's `PATH`, so it can be a different codex version from the one running in the window; align the shell's `PATH` with the hub's to keep them the same. It is started by the path found on `PATH` (`candidate`); the symbolic link's target (`realpath`) and modification time are used only as the cache key (version managers such as mise and Volta dispatch on the name it was started with). When only the link target changes (nvm, a package update) the key changes and it is checked again. When it is not found the result is `later` (the OS error code, e.g. `ENOENT`)
- `codex queue --help` is checked once, bounded by 5 seconds and 64 KiB of output, and the result (available / outdated) is remembered by the executable's `realpath` and modification time. Concurrent checks for the same pair share one check. Only an exit code 0 answer is remembered: stdout containing `--thread` means available, and stays remembered; exit code 0 without `--thread` means an old codex that does not know `queue` (`queue` is taken as a prompt and its general help is printed, still exiting 0), which makes it `later` (`agent_outdated`) and is remembered for 5 minutes, then checked again (with mise / Volta the dispatch file does not change when the inner Codex changes). A non-zero exit or a signal is not remembered and makes it `later` (`codex_error`); a transient failure (could not start, timeout) is not remembered either and makes it `later` (the OS error code or `timeout`). Anything not remembered is checked again on the next delivery. A `--help` check does not hold up delivery to other recipients (delivery to one window is still one at a time in order)
- When the ledger cannot be recorded as `notified` and `notified_via = 'terminal'` (an error or 0 rows changed), `codex` is not started and the result is `later` (`ledger_error`). Once recorded, `codex queue --thread <conversation ID> --message <notice>` is started by the path found on `PATH` (`candidate`), with an argv array, no shell and the minimal environment, bounded by 15 seconds and 64 KiB of output
- Exit code 0 is `delivered` (`terminal: true`). After the commit, a non-zero exit, a start failure, a timeout or a signal all count as `delivered` (`terminal: true`): never back to `pending`, never sent again (unread for 60 seconds gets `unread_in_terminal`). The hub log gets only the message id and exit code (or signal), never stderr, the notice or the body
- The notice text is the same as for a terminal window (sender's `W-n`, message id, the runnable `azito-message.mjs read <id>` hint and that it is not from the user). It contains no body. The notice text appears in the `codex` process's arguments (the same user can see it in a process listing; the body and hub secrets are never passed)
- When Codex runs in a sandbox without network such as `workspace-write`, running `read` (HTTP to the hub) after a notice needs the user's permission

#### Unread in the terminal (60 seconds)

A message with `notified_via = 'terminal'` that is still `notified` and unread after 60 seconds gets `reason: unread_in_terminal`. `unread_in_terminal` means the notice was handed over but has not been read yet (it may not have been handed over at all): a socket or `codex queue` failure or timeout after the ledger was recorded counts too. The watch looks only at the ledger's `notified_via` and `notified_at`, never at the current `windowId` or whether the window row still exists, so a chat that went back to headless from the CLI or a window whose row was removed still gets the reason when the time passes. Its state stays `notified`, and the notice is never sent again. Messages handed to a chat (`notified_via = 'chat'`) are not watched. The time is computed from the ledger's `notified_at` (the DB's time), so a hub restart continues from where it left off. When someone `read`s it, the reason is cleared. The timer is unref'd and cleared when the dispatcher stops. The screen APIs (list and overview) answer `unread_moved` ("not read yet", nothing more) instead once the receiver has left that terminal for a chat; the ledger keeps its reason.

| State | |
|---|---|
| `pending` | Written to the ledger and not handed to the receiver yet. `reason` holds the last `later` reason |
| `notified` | The notice was handed to the receiver (recorded as a notice turn for a headless conversation; for a terminal, recorded in the ledger before writing to the socket or starting `codex queue`). `notifiedVia` is `chat` or `terminal`. On a terminal, unread after 60 seconds has `reason: unread_in_terminal` (the notice was handed over but has not been read yet; it may not have been handed over at all) |
| `read` | Read by the receiver with `message_read` or `azito-message.mjs read` |
| `failed` | Cannot be delivered by trying again. `reason`: `archived`, `messaging_off`, `conversation_not_found`, or the reason the turn failed |

### Screen and record

- A notice turn appears in `turns` of `GET /api/sessions/:id` with `kind: 'notice'` (a message from the user is `typed`). Only a `typed` message names the conversation: a notice does not, and the first `typed` message after it does. Terminal delivery does not use `turns`
- On screen it is not drawn as a bubble of the user, and it is not counted as a message of the person in the chat's pending or waiting lists (`pendingMessages` / `waitingTurns`)
- In a transcript the hub looks only at entries with `type: 'user'` and a `uuid`: when that `uuid` is a message's `noticeId`, the entry becomes a system `peer_message` entry. On screen it is an expanded "Message from another session" row (`InsertedRow`)
- Message bodies and conversation names are not written to hub logs; only IDs and numbers are
- An API send or reply writes `message.sent` to the audit log only when a new message was written. It records the canonical sender and receiver numbers and the text length only, never the body

### API

All are operator only (`messages.manage`; a task token cannot call them). `from` and `as` are numbers the caller declares, not proof (anyone holding an operator token can claim another number). A terminal agent calls `whoami` with its pane and the `AZITO_URL` / `AZITO_UI_TOKEN` in its environment to learn its own number, then calls the rest.

- `GET /api/messages?number=W-41[&with=W-52][&ids=<UUID>,<UUID>]`: up to 100 messages sent or received by that numbered conversation, newest first. `with` narrows them to one peer (a CLI window number is read as its chat's), `ids` to those messages (up to 100; an ID this conversation neither sent nor received is left out). Each is `{ id, threadId, replyTo, from: { number, name }, to: { number, name }, direction, text, state, reason, createdAt, notifiedAt, readAt }`. `from.name` is the name it was sent under, `to.name` the name now, `direction` `in` / `out`. Times are UTC `YYYY-MM-DD HH:MM:SS`
- `GET /api/messages/overview?number=W-41&since=<ISO 8601>`: who the conversation has been writing with. `since` (required, an offset is accepted) is the start of the viewer's day. Answers `{ number, available, enabled, wakes, harness, asksPermission, countSince, peers }`. `available` says whether messaging can be turned on, `asksPermission` is `null` for a terminal window, `countSince` counts messages sent and received at or after `since`. `peers` has the one written with last first, as `{ number, name, harness, exists, count, last: { id, direction, excerpt, state, reason, createdAt } }`. `excerpt` is the first 120 characters (line breaks as spaces). A peer that is gone keeps its count and last message, with `exists: false` (also for an archived one)
- The list and the overview can be read for an archived conversation. Neither marks a message read
- `PUT /api/messages/enabled` with `{ number, enabled }`: turns messaging on or off, answering `{ number, enabled, restartNeeded }` (`restartNeeded: true` only when a terminal window with `wakePath === 'claude_socket'` or a chat opened in the CLI changes from off to on; `false` when disabling, for a headless chat or for a Codex window). Turning it on prompts delivery of what waits
- `GET /api/messages/whoami?server=<name>&pane=<pane handle>`: the conversation of the window at that pane as `{ number, kind, name, project, enabled }`. `server` goes through the alias table (`server_aliases`) as the hooks do. A pane handle is tmux's `%N` (`TMUX_PANE`) or misao's `p_<ULID>` (`MISAO_PANE_ID`); 404 when none. Only the first pane carries the window's number; a split pane is refused with 404 `pane_has_no_number` ("分けたペインからは使えません")
- `GET /api/messages/peers?as=W-41`: the peers of that numbered conversation (same shape as `message_peers`, including `harness` and `wakes`)
- `GET /api/messages/inbox?as=W-41`: up to 50 unread messages addressed to that numbered conversation (`read_at IS NULL`, including unread `failed` ones), newest first, as `{ id, from: { number, name }, sentAt }`. The body, `state` and `reason` are not included. An unknown or archived number answers 404
- `POST /api/messages` with `{ from, to, text, id? }`: sends a message, answering `{ id, state, wakes }`. `id` is idempotent
- `POST /api/messages/:id/read` with `{ as }`: reads a message sent to that conversation (first read marks it `read`), answering the same shape as `message_read`
- `POST /api/messages/:id/reply` with `{ from, text, id? }`: replies to a received message, answering `{ id, state, wakes }`

### Checking terminal delivery by hand

Automated tests use a fake socket and a fake `codex` in a temporary folder; they never touch the real Claude Code / Codex config folder or socket. The steps for checking with real agents are below; W-977 carries them out on a dedicated test hub (never touching the everyday hub, `~/.azito` or the default tmux socket) on the same Linux host.

1. Prepare two terminal Claude Code windows (one in `bypassPermissions`, one in the default `default` permission mode). Enable each with `PUT /api/messages/enabled` `{ number, enabled: true }`, confirm `restartNeeded: true`, then start Claude Code again (enabling before the launch adds `--settings '{"crossSessionInbound":"accept"}'` to its arguments). Also prepare a Codex window: enabling it with `{ number, enabled: true }` answers `restartNeeded: false` and delivers without a restart (keep the hub's `CODEX_HOME` and the rollout location in step)
2. Leave an unsent draft in the input box of every window
3. Use the skill's own real path (through the install link) and its `../../bin/azito-message.mjs`, e.g. `AZITO_MESSAGE="$(dirname "$(realpath ~/.claude/skills/azt-message/SKILL.md)")/../../bin/azito-message.mjs"` (under `.codex/skills` or `CODEX_HOME` when those are used). From one window, run `node "$AZITO_MESSAGE" send --to W-<the other> --stdin`. Check the pairs Claude Code ↔ Claude Code, Codex ↔ Claude Code, Claude Code ↔ Codex and Codex ↔ Codex while idle, while working and with a draft in the input box: the other receives a notice without anything typed into it, the notice contains no body, it carries the runnable `node "<location>/bin/azito-message.mjs" read <id>`, and the input draft is still there
4. Run `node "$AZITO_MESSAGE" read <id>` with the notice's id: the body is readable and `GET /api/messages?number=...` shows `read`. A `reply` reaches the other side as a notice too. With Codex running in a sandbox without network such as `workspace-write`, confirm `read` needs the user's permission
5. With the conversation closed, a sent message stays `pending` in the ledger with a reason (such as `claude_not_running`) for Claude Code. For Codex it is handed over (`notified`, `notified_via = 'terminal'`) and arrives when the conversation is opened again
6. Send another message and leave it unread for 60 seconds: its state stays `notified` with `reason: unread_in_terminal`, and the notice is not delivered a second time. Restarting the hub continues counting from the ledger's time
7. Confirm the window in the default permission mode also receives the notice and Claude Code acts on it without a click or typing from the user

Out of scope: a screen for the settings and status, automatic delivery to harnesses with no notice path (such as `generic`; they stay `no_wake_path` and read via `inbox` / `read`), delivery to Windows / macOS / agent server windows, shell-only windows or task windows (they stay `terminal_not_supported`), and messages between conversations of different hubs.

## The runner

- One per conversation: the runner holds `conversation.lock` exclusively from start to end (the OS releases it if it dies). While that lock, a starting runner, a recorded process or a claude with the conversation open is there, the hub starts no other one and deletes no file.

The rules for processes:

1. **What may be ended**: only a process whose PID and start time match what a runner recorded, and what lives below it (started after its parent). Nothing grows from a dead parent's ID. What hangs from a dead one is only reported (a `processes_maybe_left` notice or the hub log): never ended, and it blocks neither a start nor a rollback.
2. **A start is refused** for a process of this user whose arguments name the claude program or the `@anthropic-ai/claude-code` script and have one of the conversation's IDs after `--resume` / `--session-id` (a user's own terminal on that conversation too; it is never ended).
3. **An unreadable command line** (claude, node) refuses a start only while a launch of this conversation has no recorded result, answering `unconfirmed_processes` with the PID. After checking, send the answer's `launches` (generation and instance) to `POST /api/sessions/:id/confirm-stopped`; only those are closed, and it answers 409 while something is starting, running or known to be alive. A recorded PID that is listed but whose start time is unknown is treated the same way (not ended, not freed, closable here).
4. A runner whose last check failed records it as unverified. The conversation and its place are given up only once the hub could list processes and found nothing recorded left.

A limit on Windows: descendants of claude are recorded every 5 seconds. A process born, and orphaned, between two looks cannot be followed (no Job Object is used).
- If the harness gives a conversation an ID another one has, it is stopped and reports `problem: conversation_conflict`. A `claude` left by a runner that died can be ended with interrupt.
- Files: `<data dir>/sessions/g2-<conversation>/<owner generation>/` (`output.jsonl`, the taken IDs `commands.log`, the key, `runner.log`). Removed on archive, and at start for conversations that are gone.
- Endpoint: `/tmp/azito-run-<uid>/` on Unix, a named pipe on Windows. Both sides prove the key; a hub of another database generation is refused.
- It ends after 5 idle minutes (not in a turn, not while waiting for an answer, not while background or scheduled work remains). With no hub for 10 minutes it ends when the current message is done and no such work remains; with such work, 24 hours after the hub went away.
- Start: a detached child on Linux and macOS; `systemd-run --scope` in a systemd service whose `KillMode` is not `process` / `none`; surviving a restart comes first: when `KillMode=process` cannot be confirmed and no scope can be made (a system service without root), nothing is started and the answer says what to change (the user bus is looked for under `/run/user/<uid>` when `XDG_RUNTIME_DIR` is not set); a one-shot task on Windows (`AzitoRunner-…`, which deletes itself).
- `claude` gets only the user's basic variables and `ANTHROPIC_*`, plus the `AZITO_URL`, `AZITO_PREFIX` and `AZITO_UI_TOKEN` a window the user opens is given (there is no chat on an isolated server). Nothing else of the hub's own environment (webhook token, master key, agent or device tokens) and never `CLAUDECODE` or `CLAUDE_CODE_*`. The values are written only to the spec, which the runner removes once read (one left by a start that never read it goes at the next look at that conversation). `AZITO_HEADLESS_SESSION` is set, so the harness hooks send no activity or question signals (only the completion notice).

## Between the chat and the CLI

On screen: "Open in CLI" in the chat header. While the CLI has the conversation, "In use in the CLI. The chat is read-only." with "Show CLI" and "Back to chat" is shown above the input, and the list marks it. Going back asks before ending what runs in the CLI, and asks which conversation to continue when the CLI has moved to another one.

Only one of the chat and a CLI window may write to a conversation (`owner`); each switch starts a new generation. A conversation is its ID together with its configuration folder.

- **One way in**: waking, respawning, launch commands, adding a window and resuming a task are refused for anyone but the holding window (`conversation_held`). A launch command counts when a conversation ID of the ledger appears anywhere in it. Waking or respawning the holding CLI window starts it with the conversation's settings (model, effort, permission mode, configuration folder). A resume that names no ID (`claude --continue`) cannot be told apart here
- **Open in the CLI**: refused while a message waits to be delivered, a question or permission request waits, a turn runs or background tasks run (nothing is dropped). The chat's process is ended only while it is idle, and seen to be gone. The window's name (`g2-chat-<conversation>-<generation>`, workspace `g2-chat`) is written down before the window is made, so a hub that ends half way finds it again. If it cannot be opened the chat keeps the conversation. Where the CLI is started together with its window (Windows) and it cannot be told whether the window was made (only the answer was lost, say), the conversation stays in the CLI with the name on record, and the window is taken up again once it is found (**Back to chat** clears it)
- **While in the CLI**: the chat is read only (`owned_by_terminal`)
- **Back to the chat**: only the `claude` in that window that has this conversation is ended (`end`). The window is closed only when nothing else runs in it, and kept otherwise. When another claude took its place nothing is ended (`terminal_occupied`)
- **Which conversation goes on**: asked when the CLI did `/clear` or resumed another one (`conversation_changed`), and when it never said which it is in, as on a machine without the azito hooks (`conversation_unknown`). Answer with `conversation` and `seen` (the `seen` of the refusal, given back as it is); it is compared again after the CLI has been seen to end
- **What the CLI is in**: the conversation and configuration folder of the CLI are written only from a session start (the SessionStart hook) whose pane is known to be the window's first one (a second pane of a split, or a pane that cannot be found, writes nothing). Because notifications can arrive out of order, one older than what is written, by the clock of the machine that sent it, is dropped. Right after that clock is set back by more than the time between two starts, a newer one is dropped too and the earlier conversation stays (the hub log says so).
- **What the hub did not take in**: a hook is sent once and given up after seconds. While a received one has a pane not found yet, going back looks for it again and asks when it cannot be placed (as after 15 seconds of not placing it). A `/clear` done while the hub was stopped or out of reach leaves no notification, so it also asks when the same configuration and working folder hold a conversation azito does not know, begun after the recorded one was last written. It asks too when the recorded conversation, which had a file, is not found (unreadable, or an agent reading another configuration folder), and when the list is cut at its limit before everything newer was looked at. A conversation whose file was never seen is not protected this way.
- **When the configuration folder is not known** (including hosts whose hooks do not send it): the same ID is not assumed to be the same conversation. You are asked to go on with the chat's own, and the window is not respawned
- **When the conversation's file is gone**: one that was seen before is not made anew under the same ID; the reason is answered (`conversation_missing`)
- **The hub's tools (the wiki's MCP)** are given to the CLI window's claude too. Its command is typed into a shell, so the key is not an environment variable: it is written in the `--mcp-config` file (`cli-mcp.json` in the conversation's folder), readable only by its owner. The key is good only while that window has the conversation (it stops when the chat takes it back or the window is gone; a window made again is given a new one and the old one stops). While claude is still running in that window, a launch command is refused instead of typed (`cli_running`). The user's own MCP settings stay in use
- **A conversation on an agent server** opens in a window of that server (tmux or misao) the same way. What is ended there is checked by the agent: its pid and start time, and that it is a `claude` with this conversation. The CLI there is given the hub's tools too: the agent first checks that it reaches the hub and writes the file with the key on its own machine; otherwise the CLI opens without them and the hub log says why
- **Configuration folder**: when neither the conversation nor the agent's environment names one, the CLI is not given `CLAUDE_CONFIG_DIR` and what the shell has is taken away (naming the default folder is not the same as naming none). A machine that starts it without a shell (Windows) cannot take it away, so it is not opened (`config_dir_differs`) when the hub's environment has one, or when a Windows agent finds one among the user's or the machine's environment variables that the agent itself was not given (remove it and sign in again). Until then a running misao may still hold the removed value, which is not seen when opening (the folder the CLI's hook reports differs, so **Back to chat** asks which to continue)
- **Claude Code's trust prompt**: a conversation is opened only in a folder you have trusted in AZITO, and the hub records that in Claude Code's own file (`~/.claude.json`, or `.claude.json` in the conversation's `CLAUDE_CONFIG_DIR`) before it starts the CLI, on the hub's machine and on agent servers. When the file is not there or cannot be written, the CLI's claude asks in the window ("Trust this folder?"), and you answer it there
- **The process listing at each message**: while the chat's process is alive, each message first checks that the conversation is not open elsewhere. Measured: about 0.1 s on Linux (242 processes), 0.75 to 0.87 s on Windows 11 (254 processes)
- **Going back to an earlier version**: it has no conversations, so a CLI window is an ordinary claude window (the rollback is refused while claude runs in it)
