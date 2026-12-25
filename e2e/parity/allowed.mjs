// Differences from the base that were meant. Each is a pattern over one line (a request as normalized, or a line of a
// screen) and why it is right. Looked at again whenever the base changes.
/** @type {{ side: 'gone' | 'new', pattern: RegExp, why: string }[]} */
export const allowed = [
  { side: 'new', pattern: /^GET \/api\/sessions /, why: 'v0.14.0: the search also lists headless conversations' },
  { side: 'new', pattern: /^POST \/api\/ws-ticket /, why: 'v0.14.0: a socket is opened with a one-time ticket asked for first, not with the token in its address' },
  { side: 'new', pattern: /^GET \/api\/auth\/me /, why: 'v0.14.0: the screen asks what the registered client may do (devices and scopes)' },
  { side: 'new', pattern: /^GET \/api\/system\/db /, why: 'v0.14.0: the screen asks the state of the database generation (upgrade and rollback)' },
];
