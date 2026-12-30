# File Operations Guide

## File Explorer

Selecting **Files** mode in the workspace activity bar shows the file tree on the project's server.

### Basic Operations

- Click a directory to expand / collapse it.
- Click a file to open a preview tab in the main area.
- The breadcrumb shows the current path.

### File Tree Structure

The file tree is rooted at the project's `workingDirectory`. Directory expansion is requested from the server in real time, so the latest file state is reflected.

### Creating, Deleting, and Renaming

Right-clicking a node in the file tree (long-press on mobile) opens a context menu with the following actions:

| Action | Description |
|---|---|
| New File | Create a file under the selected directory |
| New Folder | Create a folder under the selected directory |
| Rename | Rename the file or folder |
| Copy Path | Copy the full path to the clipboard |
| Download | Download the file (folders are not supported) |
| Delete | Show a confirmation modal, then delete |

Create and rename use an inline input field in the tree; only delete goes through a confirmation modal. The server always verifies that every write operation — create, save, rename, and delete — stays inside the project's `workingDirectory`; paths outside that root are rejected. Delete additionally rejects the `.git` directory and the root directory itself.

### Switching Worktree Roots

The root switcher row at the top of the sidebar lets you switch which worktree (branch) is currently displayed. That row shows the currently selected worktree's changed-file count as a badge. Clicking it opens a picker with a filterable list of worktrees on the project server, showing each branch name and the status of any task tied to it. Worktrees created for a running task show that task's status; among worktrees whose path matches `.worktrees/task-<taskId>`, one with no matching task is marked as orphaned.

## Uploading

The File Explorer can send files into the working directory of the project's server (the worktree you have selected).

| Entry point | Destination |
|---|---|
| The **＋** button → **Upload files…** / **Upload a folder…** | The top folder. A phone opens a sheet, which also offers photos and videos (folders cannot be chosen there) |
| Right-click or long-press → **Upload here…** | A folder row: that folder. A file row: its parent. Empty space: the top |
| Drag files from your computer onto the tree | Over a folder row: that folder; over a row inside: its parent; empty space: the top. The target is highlighted, and a closed folder opens after a moment |

- Folders keep their structure. `.git` is never sent, and nothing is written inside `.git`
- When names are already taken you are asked once, before anything is sent: **Keep both** (default, `name (2).xlsx`), **Skip** or **Overwrite**. Closing the question sends nothing. A file that changed after it was checked is not overwritten. A file whose content cannot be checked (over 1 GB, no permission to read, …) cannot be overwritten: keep both or delete it first. An overwritten file keeps its permissions
- Files are sent one at a time, with progress below the tree and on each row. **Stop uploading** also cuts the file being sent. What was not sent stays listed with the reason and can be retried
- Switching the sidebar to search or another panel, or to another worktree or server, does not stop an upload, and its destination stays the one it was started with. Back in the file panel you see the progress, the stop button, the failures and any pending question (an upload going elsewhere names its server and path). If it ends or needs an answer while no file panel is shown, a notification says so. Closing or reloading the page stops it

### Size limit

One file may be **100 MB** by default. Change it (1–1024 MB, operator only) under **Settings › Storage → Uploads from the file explorer**.

### Safety

- Nothing is written outside the working directory or through a symbolic link. A Windows server refuses reserved names (`CON`, …) and characters it cannot use
- A file is written in pieces to a temporary file (`.azito-upload-*.part`) beside its destination and put in place when complete. A failed or stopped upload removes it; one left behind by a hub or network outage is removed by the next upload to that server once it is an hour old. Only files the hub recorded as its own are removed; a file of yours with such a name is left alone (and uploading under such a name is refused)
- On a Windows server an overwrite rewrites the file where it is to keep its ACL. The old content is first copied to `name.azito-backup-*` in the same folder and the room is reserved; a failure puts the old content back. If it cannot be put back, the backup and what was sent (`.azito-upload-*.part`) are kept and their paths reported. The backup also remains if the machine or agent dies while writing
- If the server never answers the final step, you are told it could not be confirmed; check the list
- A server whose agent is too old is refused with a request to update the agent

### API

All are operator only.

| Method | Path | |
|---|---|---|
| POST | `/api/servers/:name/files/upload/check` | `{ projectId, destination, paths }` → what is already there (mtime, size, sha256), refused names, the limit |
| POST | `/api/servers/:name/files/upload/directory` | `{ projectId, destination, path }` → makes an empty folder |
| POST | `/api/servers/:name/files/upload` | multipart: `projectId`, `destination`, `path`, `size`, `conflict` (`fail` / `keepBoth` / `overwrite`; `overwrite` needs `expectMtimeMs`, optionally `expectSha256`), then `file` |
| GET / PUT | `/api/files/upload-settings` | `{ maxFileSize }` in bytes |

## File Search

The search mode in the sidebar lets you search file names and file contents across the tree.

- Three inline toggles next to the search box — `Aa` (match case), `ab` (whole word), `.*` (regular expression) — narrow the search
- Expanding the details reveals "Files to Include" / "Files to Exclude" glob fields (default exclusions such as `node_modules`, `.git`, `dist`, `.worktrees`)
- File contents are searched with `rg` (ripgrep) when the server has it (it is fast, so installing it is recommended). On a Unix server without `rg`, `grep` is used; on a Windows server without `rg` (Windows has no `grep` either), AZITO's own search written in Node is used. A small label above the results (ripgrep / grep / built-in) shows which one searched
- The built-in search is not identical to `rg`. It does match `rg` on: the default excluded directories (`node_modules`, `.git`, `dist`, `.worktrees`); how the include / exclude globs are read (as `rg -g` reads them: `src/*.ts` means the files directly in the root's `src`, `src/private/**` leaves out everything below it); at most 5 lines per file; 1 MB for all the results together; and skipping binary files (those with a NUL byte; UTF-8 and UTF-16 files that start with a byte order mark are searched as text). It differs in these ways: only the built-in search skips files over 10 MB (`rg` has no size limit); it does not read `.gitignore`, so it also searches files `rg` would skip; it searches hidden files (`.env`, `.github/`, ...) as `grep` does; regular expressions use JavaScript syntax, and "whole word" counts only ASCII letters, digits and `_` as word characters. A Unix server that has neither `rg` nor `grep` switches to it too. An older agent without the new search operation is refused with `agent_outdated` (update the agent)
- Result paths are relative to the search root with `/` separators, whichever program searched
- The search scope is also confined to the project's `workingDirectory`

## File features on a Windows server

On a Windows agent server, and on the Windows hub's own (local) server, these file features work. They use the same screens and the same API as on Linux / macOS, and the host's own Node does the file work (not shell commands).

| Feature | On Windows |
|---|---|
| List, read, write, create, delete, rename | Works. Delete refuses the working directory itself and `.git` (a different case, or trailing dots or spaces, count as the same name) |
| File name search | Works (one walk of the tree on the host, matched there) |
| File content search | Works. `rg` when it is installed (it is fast, so installing it is recommended), otherwise the built-in search; see "File Search" above for how the built-in one differs from `rg`. Result paths are relative to the search root with `/` either way, and the UI turns them back into Windows paths to open the file |
| Directory completion | Works (the working directory field in project settings) |
| Working directory path | A Windows path can be set: a drive path (`C:\work\app`), a UNC path (`\\server\share\app`), or `~\work` from the home folder |
| Git (diff, log, worktrees, branch search, repository discovery) | Works. The host needs **Git for Windows** (`git.exe`; `winget install --id Git.Git -e`). The host itself looks for it (the agent for an agent server, the hub for its own local server). When there is no `git.exe`, the API answers `git_not_found` (501) with the reason, and the UI shows that reason (how to install it, and where it looked) as the error of each screen. How it is found: see [Prepare](./windows-agent.md#prepare) in "Windows agent servers" |

Confinement to the working directory (refusing anything that leaves it) follows Windows path rules: both sides are resolved to the real path on disk before they are compared, so a difference in the case of what was typed does not matter, and `\` and `/` both separate.

## File Preview

Clicking a file shows a preview in the main area.

### The file bar

Every opened file has the same bar. On the left: the icon of its type, its name (the path is in the tooltip) and the unsaved marker. On the right: the view switch (Source / Split / Preview for Markdown, Table / Text for CSV), the main operations (Save, Edit), Download and "…". On a phone, the view switch and Download are inside "…" too.

- **Save** appears only while there are changes (`Ctrl+S` / `⌘S` works as well)
- "…" holds Restore (when changed), Copy Path, Open in VS Code and Open in Zed (server files), Copy URL (storage), and Info (location, kind, size, modification time, and for text and tables the encoding and line count). The modification time is shown when the listing API returns it

### Syntax Highlighting

Multi-language code highlighting is supported via highlight.js.

| Language | Extensions |
|---|---|
| TypeScript | `.ts`, `.tsx` |
| JavaScript | `.js`, `.jsx` |
| JSON | `.json` |
| CSS | `.css` |
| XML / HTML | `.xml`, `.html`, `.svg` |
| Markdown | `.md` |
| Python | `.py` |
| Bash / Shell | `.sh`, `.bash` |
| YAML | `.yml`, `.yaml` |
| SQL | `.sql` |

These are the explicitly registered languages. Others are attempted via highlight.js auto-detection.

#### Markdown Display Modes

Markdown files support three display modes:

| Mode | Description |
|---|---|
| Source | Displayed as source code with syntax highlighting |
| Preview | Rendered Markdown view |
| Split | Side-by-side Source and Preview |

### Image Preview

Image files in the following formats are previewed inline.

| Format | Extensions |
|---|---|
| PNG | `.png` |
| JPEG | `.jpg`, `.jpeg` |
| GIF | `.gif` |
| WebP | `.webp` |
| SVG | `.svg` |
| BMP | `.bmp` |
| ICO | `.ico` |
| TIFF | `.tiff`, `.tif` |

Images are fetched through a server-side proxy endpoint and displayed Base64-encoded.

### PDF Preview

PDF files (`.pdf`) are previewed using an embedded viewer.

### Storage Image Preview

Selecting an image in the file storage (MinIO) list opens a preview tab with the same bar.

## In-Browser Editor

For text files other than Markdown, the preview area itself is a CodeMirror 6-based editor — files are editable directly, with no separate "edit mode" to switch into. Markdown files have three switchable view modes — Source / Preview / Split — defaulting to Preview. The default Preview mode is read-only; switch to Source or Split to edit.

- **Vim mode**: a toggle at the top-right of the editor enables vim keybindings (the setting is persisted per device and off by default at mobile widths). In vim mode, `:w` also triggers a save
- **Saving**: edits are sent to `PUT /api/servers/:name/files/content` on save
- **Conflict detection**: the request includes the file's mtime and sha256 hash captured at load time (`baseMtime`/`baseHash`); if they no longer match the server's current values, the save is rejected as a conflict. A banner then lets you reload the server's latest content or force-overwrite it with your own edits (`force`)

## Git Diff View

The workspace's Diff tab shows a worktree's changes across three switchable scopes:

| Scope | Description |
|---|---|
| Uncommitted | Uncommitted changes in the working tree (including untracked files) |
| Compare with base | Diff against the merge-base with the base branch. An "Include uncommitted" toggle controls whether working-tree changes are included |
| Commit | The diff for a single selected commit |

## Download

The download button of the file bar (inside "…" on a phone) downloads the file to your browser.

### Limitations

- Maximum file size: **50MB**.
- Binary files are supported (non-text files can also be downloaded).
- Downloads go through a proxy endpoint on the AZITO server.

### Endpoint

```
GET /api/servers/:name/files/download?path=<filepath>
```

## External Editor Integration

You can open files directly in an external editor from "…" in the file bar.

### Supported Editors

| Editor | Button | URI Scheme |
|---|---|---|
| VS Code | "Open in VS Code" | `vscode://` |
| Zed | "Open in Zed" | `zed://` |

In both cases, the **file's parent directory** is opened as the editor's workspace.

### Automatic Tailscale Hostname Detection

When opening a file on a remote server in an external editor, AZITO automatically detects the Tailscale hostname and generates a URI for an SSH remote connection.

- VS Code: `vscode://vscode-remote/ssh-remote+<host>/<parent-dir>`
- Zed: `zed://ssh/<host>/<parent-dir>`

## When the server's browser is closed

The browser that runs on a server is closed once it is no longer used. It counts as used while:

- someone watches it on a screen
- a screen has a tab of it (the screen says so every minute)
- the `holdSeconds` given to `open` has not run out
- an agent operates it over CDP (`http://127.0.0.1:9222`)

Over CDP, only **commands and the answers to them** count. An open connection by itself, events sent by the browser, and waiting on the client's side (`waitForTimeout` and the like) do not. A group of tabs is closed 5 minutes after it was last used. A browser nobody watches exits once no group has been left and no CDP command has gone through for 15 minutes.

A single command that takes more than 5 minutes with nothing else going through (an `evaluate` waiting on a long promise, for example) can have its tab closed under it. Open it with a longer `holdSeconds` (up to 3600) to avoid that.

When the CDP endpoint cannot be provided (another program holds port `9222`, for example), the browser still works from the screen. The answer of `open` then says why in `cdpUnavailable`, and it is tried again at the next open.

## Browser Runtime (Chromium)

To use AZITO's CDP browser features (tab snapshots, agent operations, etc.), Chromium must be installed on the server.

### Prerequisites

- **Linux or macOS** only (Windows is not supported)
- **Node.js v24+** must be installed on the host (required for `npx`)

### Installation

1. Go to Servers → target server → Setup tab
2. Click the **Install** button under "Browser runtime (Chromium)"
3. Wait for the installation to complete (timeout: 10 minutes)

Internally this runs `npx playwright install chromium`, pinned to the Playwright version installed on the Hub.

### Additional Steps on Linux

On Linux, the **Noto Sans CJK JP** font is automatically installed for Japanese text rendering (placed in `~/.local/share/fonts/`). Font installation failure does not block the Chromium install (non-fatal).

### API

```
POST /api/servers/:name/install-browser-runtime
```

Response: `{ ok, chromiumVersion, fontInstalled, warning }`

Text editing accepts UTF-8 files up to 500 KiB. When a save conflicts with another change, use the comparison to inspect the latest contents before reloading or explicitly overwriting. Changes made while a save is in progress remain unsaved in the editor.

A tab with unsaved changes asks before it closes, and before opening any other tab (a file, task, settings, terminal or any other kind) replaces it. Cancelling opens nothing and keeps the tab and its edits. Pinned tabs are never replaced.

On a phone, Markdown offers source and preview modes from "…" in the bar; the split view remains available on larger screens. The Markdown key row appears above the on-screen keyboard while editing.

### Office and media previews

CSV and TSV files open as a table or text. Edit cells in place; add or delete rows and columns from the cell's context menu (the menu key or `Shift+F10` from the keyboard) or from "…" in the bar, which also selects the delimiter. Tables longer than 100 rows are paged. UTF-8, the byte-order mark, and the original line ending are preserved. Save checks for changes made elsewhere; reload or explicitly overwrite when a conflict is reported.

XLSX opens for viewing, with only the grid and the sheet tabs. "Edit" shows the formatting toolbar and the formula bar; with changes the bar offers "Discard changes" and "Save", otherwise "Done editing". XLSX editing is unavailable on narrow screens.

**What saving would lose**: before editing, a confirmation names whichever of these the file actually has: shapes and images, charts, pivot tables, tables, defined names, conditional formatting, sheet or workbook protection, the autofilter, hyperlinks, comments and print settings. With none of them, editing starts directly. Hidden sheets, frozen panes and data validation are kept. Other formatting can still change.

**Formula values**: computed values in the file (an empty string included) are shown as they are. Only formulas without one (as in workbooks generated by a library) are computed on open, and only where the result is known to match Excel: arithmetic, powers, comparisons, `&`, `SUM`, `AVERAGE`, `MIN`, `MAX`, `COUNT`, `COUNTA`, `ROUND`, `ROUNDUP`, `ROUNDDOWN`, `INT`, `ABS`, `IF` and `IFERROR`, within limits on work and time. Otherwise the formula itself is shown, faded, and no value is written.

**Saving**: formulas and values you did not touch are written back as they were. A formula affected by an edit gets a value only if it can be verified the same way; otherwise it is saved without one, and the file asks the application to recalculate. While editing, the grid recalculates with its own engine, so a note lists the cells whose values cannot be verified.

Office previews are limited to 20 MiB. Tables are limited to 5,000 rows and 100 columns, and presentations to the first 50 slides. A truncated table cannot be saved. Office archives are also subject to decompression and entry-count limits. Audio and video use the browser's supported codecs; server files retain the 50 MiB download limit.
