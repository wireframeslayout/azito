# Headless conversations

Chatting with Claude Code without a terminal. A process of its own per conversation (the runner) holds `claude -p --input-format stream-json --output-format stream-json`, so work goes on across a restart or an update of the hub. The hub's own machine only for now, and there is no screen yet (API only).

## Conditions

- A conversation starts only in a folder registered for the project, or one of its git worktrees, judged on the real path resolved on that machine. A project with no folder is refused.
- A folder is trusted once (send the path shown by the `trust_required` answer to `POST /api/sessions/trust`).
- Not available on an isolated server.
- No permission prompts by default (`bypassPermissions`). With `default`, Claude Code asks, but this version cannot show the question: questions and permission requests are refused with the reason and kept on the turn (`notices`).
- At most 8 run at once. The resource check is made before a start.

## API

Operator only (a task token is refused in compat mode too). Shapes: `packages/contract/openapi.json`.

| Route | |
|---|---|
| `GET /api/sessions` / `GET /api/sessions/:id` | List (`projectId`, `archived`), and one with its turns |
| `POST /api/sessions` | Create. The process starts with the first message |
| `POST /api/sessions/:id/turns` | Send. `id` is a UUID made by the sender; the same one is accepted once |
| `POST /api/sessions/:id/interrupt` | Stop the current work |
| `PATCH /api/sessions/:id` | Name, model, effort, permission mode (from the next start) |
| `POST /api/sessions/:id/archive` | Archive an idle conversation |
| `POST /api/sessions/:id/turns/:turnId/resolve` | `continue` or `end` a broken turn |
| `/ws?mode=session&sessionId=` | Text as it is being written (not stored) |

The text of a conversation is not copied into the database: read `GET /api/transcripts/claude/<harnessSessionId>`.

## Delivery

1. A message is written to `session_commands` before it is sent.
2. The runner writes down the ID before it hands the message to `claude`, then answers with a receipt. An ID is never handed over twice.
3. A message without a receipt is sent again only when it is certain `claude` never had it.
4. When that cannot be told it is not sent again: the turn is `broken`, and no further message is accepted until the user decides.

## The runner

- Files: `<data dir>/sessions/g2-<conversation>/<owner generation>/` (`output.jsonl`, the taken IDs `commands.log`, the key, `runner.log`). Removed on archive, and at start for conversations that are gone.
- Endpoint: `/tmp/azito-run-<uid>/` on Unix, a named pipe on Windows. Both sides prove the key; a hub of another database generation is refused.
- It ends after 5 idle minutes (not while working or waiting for an answer), or, with no hub for 10 minutes, when the current message is done.
- Start: a detached child on Linux and macOS; `systemd-run --scope` in a systemd service whose `KillMode` is not `process` / `none`; a one-shot task on Windows (`AzitoRunner-…`, which deletes itself).
- `claude` gets only the user's basic variables and `ANTHROPIC_*`: never `AZITO_*`, `CLAUDECODE` or `CLAUDE_CODE_*`. `AZITO_HEADLESS_SESSION` is set, so the harness hooks send no activity or question signals (only the completion notice).
