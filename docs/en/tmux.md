# tmux Configuration Guide

Release builds work without tmux (panes run on the bundled [misao](./misao.md)). This guide is for **when you use tmux windows**.
When AZITO runs on top of tmux, a few tmux settings are prerequisites for correct operation.
This guide separates them into required settings, recommended settings, and things you do
NOT need to configure (AZITO sets them at runtime).

If the server's tmux runtime is **managed** (AZITO-managed tmux under `~/.azito/tmux/`),
an `azito.conf` containing all required and recommended settings is deployed automatically —
no manual work is needed. Managed mode is **Linux-only (x86_64 / aarch64)**: it downloads
a static tmux 3.6b binary from GitHub with SHA256 verification. On macOS, only system mode
is available.
For **system** tmux, the "Apply recommended config" button in the Server Detail Panel
places AZITO settings in `~/.azito/tmux/azito.conf` and appends a single `source-file` line
to `~/.tmux.conf` (existing lines are never modified).

Start a hub or an agent that uses tmux with a UTF-8 locale (`LANG=C.UTF-8` or similar). Without one, tmux replaces the separators in its output with `_` and panes cannot be found. The launch scripts of a release pick UTF-8, so this matters only when you start from source.

## Numbering

```tmux
set -g base-index 1
set -g pane-base-index 1
```

The recommended configuration sets both. **`pane-base-index 1` is not required**: AZITO sets it on the windows it makes, and windows you made yourself and import work with either value. The screen counts panes from 1 whatever `pane-base-index` is; only tmux's own target strings (`session:window.N`) carry tmux's number. AZITO keeps a window by `windows.mux_ref` (`{kind, workspace, window}`) and finds a pane at runtime by its pane ID (`%N`).

## Recommended

```tmux
set -s escape-time 10
set -g focus-events on
set -g history-limit 50000
set -g mouse on
```

- **`escape-time 10`**: shortens the Esc key wait (default 500ms); noticeably improves
  key responsiveness of TUI agents such as Claude Code.
- **`focus-events on`**: forwards terminal focus events to applications
  (used by Claude Code and vim).
- **`history-limit 50000`**: scrollback size. Keeps task output tracking and pane
  content retrieval from losing lines on long outputs (default 2000).
- **`mouse on`**: recommended so that wheel/touch scrolling in the browser terminal
  works as tmux scrolling.

## Not needed (AZITO configures these at runtime)

You do not need any of the following in `.tmux.conf`; AZITO sets them programmatically:

- **tmux hooks** (`set-hook -g` for window/session change detection)
- **`status off` on linked sessions** (per-browser-tab sessions for independent window selection)
- **`window-status-format`** (task window display format)
- **`pane-base-index 1`** (set on the windows AZITO makes; windows you made yourself and import work with either value. The screen counts panes from 1 whatever `pane-base-index` is)
- **pipe-pane** (task output streaming)

## Settings that can interfere

- **`allow-rename`**: keep the default (off). AZITO references windows by name
  (unique labels like `win--xxxx`); if programs rename windows via escape sequences,
  those references break.
- **`renumber-windows`**: safe to enable (windows are referenced by name, not index).
- **Prefix key, keybindings, status line styling, plugins (TPM etc.)**:
  no impact on AZITO; configure freely.

## How settings are applied per mode

| Mode | How to apply |
|---|---|
| managed | Nothing to do (`~/.azito/tmux/azito.conf` is deployed automatically and loaded via `-f`) |
| system | Server Detail Panel → Dependencies → tmux row → "Apply recommended config" (idempotently appends a source-file line to `~/.tmux.conf`), or add the snippets above manually |

After changing settings, restart the tmux server (`tmux kill-server`) or run
`tmux source-file ~/.tmux.conf` in an existing session. Note that `base-index` /
`pane-base-index` do **not** retroactively apply to existing windows/panes — a tmux
server restart is the reliable way to apply them.
