#!/usr/bin/env node
// azito-message — read and send messages between conversations from a terminal Claude Code window.
//
//   node azito-message.mjs peers
//   node azito-message.mjs inbox
//   node azito-message.mjs send  --to W-n (--stdin | <text>)
//   node azito-message.mjs read  <id>
//   node azito-message.mjs reply <id> (--stdin | <text>)
//
// The sender is whoever is at this pane (TMUX_PANE / MISAO_PANE_ID), resolved through GET /api/messages/whoami first.
// AZITO_URL and AZITO_UI_TOKEN come from the environment and are required (the token is never put in an argument list or
// in an error). The server name comes from AZITO_PANE_SERVER_NAME (set by the hub), AZITO_SERVER_NAME, or else from ~/.azito/azitoctl[-<AZITO_PREFIX>].env by
// the same rule the hooks use. With --stdin the text is read from stdin, never from an argument.
//
// Exit codes: 0 done, 1 refused / unavailable / missing configuration, 2 bad command line.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnvFile } from '../hooks/azito-hook.mjs';

const REQUEST_TIMEOUT_MS = 15_000;
const COMMANDS = new Set(['peers', 'inbox', 'send', 'read', 'reply']);
const NUMBER = /^W-[1-9][0-9]*$/;

const USAGE = `Usage:
  azito-message.mjs peers
  azito-message.mjs inbox
  azito-message.mjs send  --to <W-n> (--stdin | <text>)
  azito-message.mjs read  <id>
  azito-message.mjs reply <id> (--stdin | <text>)`;

export class CliError extends Error {
  constructor(message, exitCode) {
    super(message);
    this.exitCode = exitCode;
  }
}

const usageError = (message) => new CliError(message ? `azito-message: ${message}\n${USAGE}` : USAGE, 2);

/** Splits the command line into the command, its options and positional arguments. */
export function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!COMMANDS.has(command)) throw usageError();
  const options = { to: '', stdin: false };
  const positional = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--') {
      positional.push(...rest.slice(i + 1));
      break;
    }
    if (arg === '--stdin') {
      options.stdin = true;
    } else if (arg === '--to') {
      const value = rest[i + 1];
      if (value === undefined || value.startsWith('--')) throw usageError('option --to requires a value');
      options.to = value;
      i++;
    } else if (arg.startsWith('--to=')) {
      options.to = arg.slice('--to='.length);
    } else if (arg.startsWith('-')) {
      throw usageError('unknown option');
    } else {
      positional.push(arg);
    }
  }
  if (command === 'peers') {
    if (positional.length > 0 || options.stdin || options.to) throw usageError('peers takes no arguments');
    return { command, id: '', to: '', text: null, stdin: false };
  }
  if (command === 'inbox') {
    if (positional.length > 0 || options.stdin || options.to) throw usageError('inbox takes no arguments');
    return { command, id: '', to: '', text: null, stdin: false };
  }
  if (command === 'send') {
    if (!NUMBER.test(options.to)) throw usageError('send needs --to W-<number>');
    if (options.stdin && positional.length > 0) throw usageError('send takes text as arguments or --stdin, not both');
    if (!options.stdin && positional.join(' ').length === 0) throw usageError('send needs text or --stdin');
    return { command, id: '', to: options.to, text: options.stdin ? null : positional.join(' '), stdin: options.stdin };
  }
  if (command === 'read') {
    if (options.stdin || options.to || positional.length !== 1) throw usageError('read needs one message id');
    return { command, id: positional[0], to: '', text: null, stdin: false };
  }
  if (options.to || positional.length < 1) throw usageError('reply needs a message id and text or --stdin');
  const [id, ...words] = positional;
  if (options.stdin && words.length > 0) throw usageError('reply takes text as arguments or --stdin, not both');
  if (!options.stdin && words.join(' ').length === 0) throw usageError('reply needs text or --stdin');
  return { command, id, to: '', text: options.stdin ? null : words.join(' '), stdin: options.stdin };
}

/**
 * What a command needs from its environment. The URL and the UI token are required values from the environment (no file
 * fallback, no default); the server name also falls back to the env file the prefix selects (never the unprefixed one
 * when a prefix is set); the pane handle is TMUX_PANE or MISAO_PANE_ID.
 */
export function resolveConfig({ env, homeDir, readFile }) {
  const url = (env.AZITO_URL ?? '').replace(/\/+$/, '');
  if (!url) throw new CliError('azito-message: AZITO_URL is not set', 1);
  const token = env.AZITO_UI_TOKEN ?? '';
  if (!token) throw new CliError('azito-message: AZITO_UI_TOKEN is not set', 1);
  const prefix = env.AZITO_PREFIX ?? '';
  const envFile = path.join(homeDir, '.azito', `azitoctl${prefix ? `-${prefix}` : ''}.env`);
  let serverName = env.AZITO_PANE_SERVER_NAME || env.AZITO_SERVER_NAME || '';
  if (!serverName) {
    try {
      serverName = parseEnvFile(readFile(envFile)).AZITO_SERVER_NAME ?? '';
    } catch (err) {
      if (err?.code !== 'ENOENT') throw new CliError(`azito-message: cannot read ${envFile} (${err?.code ?? 'error'})`, 1);
    }
  }
  if (!serverName) throw new CliError(`azito-message: AZITO_SERVER_NAME is not set (environment or ${envFile})`, 1);
  const pane = env.TMUX_PANE || env.MISAO_PANE_ID || '';
  if (!pane) throw new CliError('azito-message: no pane handle: TMUX_PANE and MISAO_PANE_ID are not set', 1);
  return { url, token, serverName, pane };
}

/** Sends one request and returns the parsed JSON answer. Response bodies are never put into an error (they may hold anything). */
async function requestJson(config, pathname, { method = 'GET', body } = {}, fetchImpl = fetch) {
  const headers = { Authorization: `Bearer ${config.token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetchImpl(`${config.url}${pathname}`, {
      method, headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    const reason = err?.name === 'TimeoutError' ? 'timeout' : (err?.cause?.code ?? err?.name ?? 'network_error');
    throw new CliError(`azito-message: the hub could not be reached (${reason})`, 1);
  }
  if (!res.ok) {
    let code = '';
    try {
      const body = await res.json();
      if (body !== null && typeof body === 'object' && typeof body.code === 'string' && /^[a-z_]+$/.test(body.code)) code = body.code;
    } catch {
      // A refusal body is optional and never shown (it may quote anything).
    }
    throw new CliError(`azito-message: the hub refused the request (HTTP ${res.status}${code ? `, ${code}` : ''})`, 1);
  }
  let data;
  try {
    data = await res.json();
  } catch {
    throw new CliError('azito-message: the hub answered with invalid JSON', 1);
  }
  if (typeof data !== 'object' || data === null) throw new CliError('azito-message: the hub answered with invalid JSON', 1);
  return data;
}

function readStdin() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', reject);
  });
}

/** Runs the command line; resolves to the JSON text to print on stdout. A failure is a {@link CliError}. */
export async function run(argv, {
  env = process.env, homeDir = os.homedir(), readFile = (file) => fs.readFileSync(file, 'utf8'),
  readInput = readStdin, fetchImpl = fetch,
} = {}) {
  const parsed = parseArgs(argv);
  const config = resolveConfig({ env, homeDir, readFile });
  const whoami = await requestJson(config, `/api/messages/whoami?${new URLSearchParams({ server: config.serverName, pane: config.pane })}`, {}, fetchImpl);
  if (typeof whoami.number !== 'string' || !NUMBER.test(whoami.number)) {
    throw new CliError('azito-message: whoami did not name a conversation number', 1);
  }
  const as = whoami.number;
  if (parsed.command === 'peers') {
    const peers = await requestJson(config, `/api/messages/peers?${new URLSearchParams({ as })}`, {}, fetchImpl);
    return JSON.stringify(peers, null, 2);
  }
  if (parsed.command === 'inbox') {
    const inbox = await requestJson(config, `/api/messages/inbox?${new URLSearchParams({ as })}`, {}, fetchImpl);
    return JSON.stringify(inbox, null, 2);
  }
  if (parsed.command === 'read') {
    const message = await requestJson(config, `/api/messages/${encodeURIComponent(parsed.id)}/read`, { method: 'POST', body: { as } }, fetchImpl);
    return JSON.stringify(message, null, 2);
  }
  let text = parsed.text;
  if (parsed.stdin) {
    try {
      text = await readInput();
    } catch {
      throw new CliError('azito-message: could not read the text from stdin', 1);
    }
  }
  if (parsed.command === 'send') {
    const sent = await requestJson(config, '/api/messages', { method: 'POST', body: { from: as, to: parsed.to, text } }, fetchImpl);
    return JSON.stringify(sent, null, 2);
  }
  const replied = await requestJson(config, `/api/messages/${encodeURIComponent(parsed.id)}/reply`, { method: 'POST', body: { from: as, text } }, fetchImpl);
  return JSON.stringify(replied, null, 2);
}

// Compared by real path: started through a link, the paths differ and a plain comparison would run nothing.
const isMain = process.argv[1] !== undefined && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
  run(process.argv.slice(2)).then(
    (output) => { process.stdout.write(`${output}\n`); },
    (err) => {
      if (err instanceof CliError) {
        process.stderr.write(`${err.message}\n`);
        process.exitCode = err.exitCode;
      } else {
        // Only a fixed label: an unexpected error may quote anything (never the token or the text on stderr).
        process.stderr.write('azito-message: failed\n');
        process.exitCode = 1;
      }
    },
  );
}
