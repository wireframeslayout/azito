// Differences from the base that were meant. Each is a pattern over one line (a request as normalized, or a line of a
// screen) and why it is right. Looked at again whenever the base changes.
/** @type {{ side: 'gone' | 'new', pattern: RegExp, why: string }[]} */
export const allowed = [
  { side: 'new', pattern: /^GET \/api\/sessions /, why: 'v0.14.0: the search also lists headless conversations' },
  { side: 'new', pattern: /^GET \/api\/auth\/me /, why: 'v0.14.0: the screen asks what the registered client may do (devices and scopes)' },
  { side: 'new', pattern: /^GET \/api\/system\/db /, why: 'v0.14.0: the screen asks the state of the database generation (upgrade and rollback)' },
  // #784: a saved `<session>:<window>` was asked about with pane 1, which tmux numbering from 0 does not have; now the pane
  // that is there is asked about, and its terminal is connected to.
  { side: 'gone', pattern: /^GET \/api\/windows\/pane-loading-state\?server_name=local&tmux_target=parity(-chat)?:(worker|chat|shell)\.1 /, why: '#784: the pane number the window has' },
  { side: 'new', pattern: /^GET \/api\/windows\/pane-loading-state\?server_name=local&tmux_target=parity(-chat)?:(worker|chat|shell)\.0 /, why: '#784: the pane number the window has' },
  { side: 'new', pattern: /^WS \/ws\?cols=<n>&credential=<credential>&pane=1&rows=<n>&server=local&windowId=1$/, why: '#784: the terminal of the task window connects' },
];
