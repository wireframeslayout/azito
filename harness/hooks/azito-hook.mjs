#!/usr/bin/env node
// AZITO hook for Claude Code (Node version, used on Windows; POSIX keeps the bash hooks).
//
//   node azito-hook.mjs <activity start|activity stop|interaction|question|session|notify> [--prefix <name>]
//
// One entry point for the five bash hooks (azito-activity.sh / azito-interaction.sh / azito-question.sh /
// azito-session.sh / azito-notify.sh). It sends the same request bodies to the same webhooks: the rules (single destination
// profile, misaoPaneId, tmux identity, which events are dropped) are written the same way, and
// packages/server/src/modules/servers/agent-deploy/hookParity.test.ts runs both versions against one HTTP server and compares
// the bodies. Change a rule in both places.
//
// Differences from the bash hooks, on purpose:
//  - the profile prefix is an argument (`--prefix`), not an environment variable put in front of the command;
//  - the env file is read in the Windows form (see parseEnvFile), not the `printf %q` form of setup.sh;
//  - the request is sent by a detached copy of this script (`--deliver`), fed over stdin, so the hook returns at once
//    (the bash hooks background curl the same way) and the token is never in an argv.
//
// A hook must never disturb Claude Code: every failure ends quietly with exit 0 and nothing on stdout (a PreToolUse
// hook's stdout would steer the tool call).
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_URL = 'http://localhost:3001';
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MISAO_PANE_ID = /^p_[0-9A-Z]{26}$/;
const TMUX_FORMAT = '#{?session_grouped,#{session_group},#{session_name}}|#{window_index}|#{window_name}|#{pane_index}';
// A question larger than this is reported as `too_large` instead of being sent (the hub has its own, smaller limits per field).
const MAX_QUESTION_PAYLOAD_CHARS = 262144;
const DELIVER_TIMEOUT_MS = 3000;
const NOTIFY_TIMEOUT_MS = 5000;
const TMUX_TIMEOUT_MS = 3000;
// notification_type values that are not "waiting for an answer" (see azito-interaction.sh).
const IGNORED_NOTIFICATION_TYPES = new Set(['auth_success', 'agent_completed', 'elicitation_complete', 'elicitation_response']);

/** `--prefix <p>` / `--prefix=<p>` and the positional kind / event. Returns null for a command line that is not ours. */
export function parseArgs(argv) {
  const positional = [];
  let prefix = '';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--prefix') {
      prefix = argv[++i] ?? '';
    } else if (arg.startsWith('--prefix=')) {
      prefix = arg.slice('--prefix='.length);
    } else {
      positional.push(arg);
    }
  }
  const [kind, event] = positional;
  if (!['activity', 'interaction', 'question', 'session', 'subagent', 'notify'].includes(kind)) return null;
  return { kind, event: event ?? '', prefix };
}

/**
 * The Windows form of an azitoctl*.env file: one `KEY=VALUE` per line, the value a JSON string (`KEY="a b"`) written by
 * setup.mjs. A bare value (no quote, no backslash, no `$`) and a single-quoted one (no escapes) are read too. A value in any
 * other form (the `\ ` and `$'..'` of the bash `%q` form) is not guessed at: that key is left out, so the profile is incomplete
 * and nothing is sent.
 */
export function parseEnvFile(text) {
  const values = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(rawLine);
    if (!m) continue;
    const raw = m[2];
    if (raw.startsWith('"')) {
      try {
        const parsed = JSON.parse(raw);
        if (typeof parsed === 'string') values[m[1]] = parsed;
      } catch { /* not a JSON string: left out */ }
    } else if (/^'[^']*'$/.test(raw)) {
      values[m[1]] = raw.slice(1, -1);
    } else if (/^[^\s"'\\$`]*$/.test(raw)) {
      values[m[1]] = raw;
    }
  }
  return values;
}

function envFilePath(homeDir, prefix) {
  return path.join(homeDir, '.azito', `azitoctl${prefix ? `-${prefix}` : ''}.env`);
}

function readEnvFile(homeDir, prefix, readFile) {
  try {
    return parseEnvFile(readFile(envFilePath(homeDir, prefix)));
  } catch {
    return {};
  }
}

/**
 * URL / token / server name are one profile, never merged per variable (see azito-activity.sh): all three in the environment
 * are used as they are, otherwise the whole set comes from the env file the prefix selects.
 */
export function resolveProfile({ env, homeDir, prefix, readFile }) {
  let url = env.AZITO_URL ?? '';
  let token = env.AZITO_WEBHOOK_TOKEN ?? '';
  let serverName = env.AZITO_SERVER_NAME ?? '';
  if (!(url && token && serverName)) {
    const file = readEnvFile(homeDir, prefix, readFile);
    url = file.AZITO_URL ?? '';
    token = file.AZITO_WEBHOOK_TOKEN ?? '';
    serverName = file.AZITO_SERVER_NAME ?? '';
  }
  return { url: url || DEFAULT_URL, token, serverName };
}

/** The stop hook for agent-done (azito-notify.sh): the env file's values win over the environment, there is no all-or-nothing rule. */
export function resolveNotifyProfile({ env, homeDir, prefix, readFile }) {
  const file = readEnvFile(homeDir, prefix, readFile);
  const url = file.AZITO_URL ?? env.AZITO_URL ?? '';
  const token = file.AZITO_WEBHOOK_TOKEN ?? env.AZITO_WEBHOOK_TOKEN ?? '';
  return { url: url || DEFAULT_URL, token };
}

/** First `"field": "value"` in the raw text, like the `grep -o` of the bash hooks (no JSON parsing, so a malformed body still yields). */
export function extractStringField(stdinText, field) {
  const m = new RegExp(`"${field}"\\s*:\\s*"([^"]*)"`).exec(stdinText);
  return m ? m[1] : '';
}

const hasJsonSpecial = (value) => value.includes('"') || value.includes('\\');

/** Asks tmux who a pane is. Resolves to the raw `session|window|name|pane` line, or null. */
export function askTmux(tmuxPane) {
  return new Promise((resolve) => {
    execFile('tmux', ['display-message', '-p', '-t', tmuxPane, TMUX_FORMAT], { timeout: TMUX_TIMEOUT_MS, windowsHide: true }, (err, stdout) => {
      resolve(err ? null : stdout.replace(/\n+$/, ''));
    });
  });
}

// Claude Code itself, told as the hub tells it (`isClaudeProcess` in modules/sessions/host/commandLine.ts): the program is
// claude, or an interpreter whose script is claude's, behind options known here.
const PROGRAM_ITSELF = /(^|[\\/])claude(\.exe)?$|[\\/]claude[\\/]versions[\\/][^\\/]+$/i;
const INTERPRETER = /(^|[\\/])(node|bun)(\.exe)?$/i;
const CLAUDE_SCRIPT = /@anthropic-ai[\\/]claude-code[\\/][^\\/]+\.[cm]?js$|(^|[\\/])claude(\.[cm]?js)?$/i;
const TAKES_VALUE = new Set(['-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions']);
const STANDS_ALONE = /^(--(max-old-space-size|max-semi-space-size|stack-size)=\d+|--(enable-source-maps|no-warnings|no-deprecation|trace-warnings|trace-deprecation|expose-gc|preserve-symlinks|preserve-symlinks-main))$/;
const PROCESS_LIST_TIMEOUT_MS = 5000;

function listProcesses(platform) {
  const [file, args] = platform === 'win32'
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)`t$($_.ParentProcessId)`t$($_.CommandLine)" }']]
    : ['ps', ['-A', '-o', 'pid=,ppid=,command=']];
  return new Promise((resolve) => {
    // Linux cuts each line to `COLUMNS`, where the environment has it.
    execFile(file, args, { env: { ...process.env, COLUMNS: '' }, timeout: PROCESS_LIST_TIMEOUT_MS, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => resolve(err ? '' : stdout));
  });
}

function isClaudeProcess(commandLine) {
  const argv = [...commandLine.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
  if (argv.length === 0) return false;
  if (PROGRAM_ITSELF.test(argv[0])) return true;
  if (!INTERPRETER.test(argv[0])) return false;
  for (let i = 1; i < argv.length; i++) {
    if (!argv[i].startsWith('-')) return CLAUDE_SCRIPT.test(argv[i]);
    if (TAKES_VALUE.has(argv[i])) i++;
    else if (!STANDS_ALONE.test(argv[i])) return false;
  }
  return false;
}

/**
 * The `claude` that runs this hook: the first one above it (`pid`, null when there is none). `nested`: it was started by
 * another one (`claude -p` from its Bash tool), that is, above it there is another, with some other program (a shell) in
 * between. A wrapper that starts the program itself as its child is one Claude Code. A list that cannot be read says nothing.
 */
export async function claudeAbove(platform = process.platform, parent = process.ppid, list = listProcesses) {
  const byPid = new Map();
  for (const line of (await list(platform)).split(/\r?\n/)) {
    const found = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (found) byPid.set(Number(found[1]), { ppid: Number(found[2]), commandLine: found[3] });
  }
  let first = null;
  let between = false;
  const seen = new Set();
  for (let pid = parent; byPid.has(pid) && !seen.has(pid); pid = byPid.get(pid).ppid) {
    seen.add(pid);
    if (!isClaudeProcess(byPid.get(pid).commandLine)) {
      between = first !== null;
    } else {
      if (between) return { pid: first, nested: true };
      first ??= pid;
    }
  }
  return { pid: first, nested: false };
}

/**
 * Who the pane is for the hub: `{ misaoPaneId }` for a misao pane (no $TMUX_PANE), or the tmux session / window / pane fields.
 * Null when the pane cannot be identified (the hook then sends nothing).
 */
export async function resolveIdentity({ env, serverName, tmux }) {
  const tmuxPane = env.TMUX_PANE ?? '';
  if (!tmuxPane && MISAO_PANE_ID.test(env.MISAO_PANE_ID ?? '')) {
    if (hasJsonSpecial(serverName)) return null;
    return { misaoPaneId: env.MISAO_PANE_ID };
  }
  if (!tmuxPane) return null;
  const ident = await tmux(tmuxPane);
  if (!ident) return null;
  const parts = ident.split('|');
  const [sessionName, windowIndex, windowName] = parts;
  const paneIndex = parts.slice(3).join('|');
  if (!/^[0-9]+$/.test(windowIndex ?? '') || !/^[0-9]+$/.test(paneIndex)) return null;
  for (const value of [serverName, sessionName, windowName]) {
    if (hasJsonSpecial(value ?? '')) return null;
  }
  return { sessionName, windowIndex: Number(windowIndex), windowName, paneIndex: Number(paneIndex), muxPaneRef: tmuxPane };
}

/** The request body for an identified pane. Key order is the one of the bash `printf` templates (the parity test compares the text). */
export function buildBody({ serverName, identity, event, occurredAtMs, sessionId, content, contentDropped, toolUseId, claudeConfigDir, claudeConfigDirExplicit, hookTimestamp }) {
  const head = 'misaoPaneId' in identity
    ? { serverName, misaoPaneId: identity.misaoPaneId, event }
    : {
        serverName,
        sessionName: identity.sessionName,
        windowIndex: identity.windowIndex,
        windowName: identity.windowName,
        paneIndex: identity.paneIndex,
        event,
        muxPaneRef: identity.muxPaneRef,
      };
  return JSON.stringify({ ...head, ...(occurredAtMs !== undefined ? { occurredAtMs } : {}), ...(sessionId ? { sessionId } : {}), ...(claudeConfigDir !== undefined ? { claudeConfigDir } : {}), ...(claudeConfigDirExplicit !== undefined ? { claudeConfigDirExplicit } : {}), ...(hookTimestamp !== undefined ? { hookTimestamp } : {}), ...(content !== undefined ? { content } : {}), ...(contentDropped !== undefined ? { contentDropped } : {}), ...(toolUseId !== undefined ? { toolUseId } : {}) });
}

const TOOL_USE_ID = /^[A-Za-z0-9_.:-]{1,200}$/;

/**
 * The question of an AskUserQuestion tool call (azito-question.sh, the PreToolUse hook): `{ content }`, or `{ contentDropped }` naming
 * why it cannot be sent, plus `toolUseId` (the call's ID, the question's identity) when the payload has one. Nothing is dropped
 * silently, and 1 to 4 questions, multi select and many options go through whole; the shape check and the limits are the hub's (its
 * webhook is the boundary).
 */
export function buildQuestionContent(stdinText) {
  try {
    const payload = JSON.parse(stdinText);
    const toolUseId = typeof payload?.tool_use_id === 'string' && TOOL_USE_ID.test(payload.tool_use_id) ? { toolUseId: payload.tool_use_id } : {};
    const questions = payload && payload.tool_input && payload.tool_input.questions;
    if (!Array.isArray(questions) || questions.length === 0) return { contentDropped: 'invalid_shape', ...toolUseId };
    const normalized = questions.map((q) => ({
      question: String((q && q.question) || ''),
      header: q && q.header != null ? String(q.header) : undefined,
      multiSelect: !!(q && q.multiSelect),
      options: (q && Array.isArray(q.options) ? q.options : []).map((o) => ({
        label: String((o && o.label) || ''),
        description: o && o.description != null ? String(o.description) : undefined,
        hasPreview: !!(o && o.preview != null && o.preview !== ''),
      })),
    }));
    return { content: { toolName: String(payload.tool_name), questions: normalized }, ...toolUseId };
  } catch {
    return { contentDropped: 'invalid_shape' };
  }
}

/**
 * The folder Claude Code keeps this session's conversation in, as an absolute path of the host. On Windows it is under the
 * user's profile (a shell's HOME is not Claude Code's home there) and written with Windows separators.
 */
function claudeConfigDir({ env, homeDir, platform, cwd }) {
  const given = env.CLAUDE_CONFIG_DIR;
  if (platform === 'win32') {
    if (!given) return path.win32.join(homeDir, '.claude');
    const expanded = given === '~' || /^~[\\/]/.test(given) ? path.win32.join(homeDir, given.slice(1)) : given;
    return path.win32.resolve(cwd(), expanded);
  }
  const home = env.HOME || homeDir;
  const dir = given || `${home}/.claude`;
  if (dir === '~') return home;
  if (dir.startsWith('~/')) return `${home}/${dir.slice(2)}`;
  return dir.startsWith('/') ? dir : `${cwd()}/${dir}`;
}

/**
 * Decides what one hook invocation sends. Returns `{ url, token, body, timeoutMs }`, or null when nothing is to be sent.
 * Everything the invocation depends on is a parameter so the rules can be tested without a process.
 */
export async function planHook({ args, env, homeDir, stdinText, readFile = (p) => fs.readFileSync(p, 'utf8'), tmux = askTmux, hostname = os.hostname, platform = process.platform, now = Date.now, cwd = process.cwd, above = claudeAbove }) {
  const { kind, event, prefix } = args;

  // A headless conversation of AZITO (its runner sets this) is reported by the runner itself; only the completion notice goes.
  if (env.AZITO_HEADLESS_SESSION && kind !== 'notify') return null;

  if (kind === 'notify') {
    const { url, token } = resolveNotifyProfile({ env, homeDir, prefix, readFile });
    if (!token) return null;
    const body = JSON.stringify({ server: hostname(), summary: 'Agent task completed' });
    return { url: `${url}/api/webhooks/agent-done`, token, body, timeoutMs: NOTIFY_TIMEOUT_MS };
  }

  if (kind === 'question' && extractStringField(stdinText, 'tool_name') !== 'AskUserQuestion') return null;
  if (kind === 'activity' && event !== 'start' && event !== 'stop') return null;

  const { url, token, serverName } = resolveProfile({ env, homeDir, prefix, readFile });
  if (!token || !serverName) return null;

  let sessionId = '';
  if (kind === 'activity' || kind === 'session' || kind === 'subagent') {
    const found = extractStringField(stdinText, 'session_id');
    sessionId = SESSION_ID.test(found) ? found : '';
    if ((kind === 'session' || kind === 'subagent') && !sessionId) return null;
  }
  if (kind === 'interaction' && IGNORED_NOTIFICATION_TYPES.has(extractStringField(stdinText, 'notification_type'))) return null;

  const identity = await resolveIdentity({ env, serverName, tmux });
  if (!identity) return null;

  const hookEvent = kind === 'activity' ? event : kind === 'session' ? 'session' : kind === 'subagent' ? 'subagent' : 'open';
  const configDir = claudeConfigDir({ env, homeDir, platform, cwd });
  // When the hook fired, on this host's clock: the hub tells a signal that happened before another from one that arrived after it.
  const occurredAtMs = kind === 'subagent' ? undefined : now();
  let body = buildBody({ serverName, identity, event: hookEvent, occurredAtMs, sessionId, claudeConfigDir: kind === 'session' ? configDir : undefined, claudeConfigDirExplicit: kind === 'session' ? Boolean(env.CLAUDE_CONFIG_DIR) : undefined, hookTimestamp: kind === 'session' ? `${now()}000000` : undefined });
  if (kind === 'question') {
    const { content, contentDropped, toolUseId } = buildQuestionContent(stdinText);
    const candidate = buildBody({ serverName, identity, event: hookEvent, occurredAtMs, content, contentDropped, toolUseId });
    // Too large a question is reported as such (the hub logs it and the chat banner says so) instead of being cut silently.
    body = Array.from(candidate).length <= MAX_QUESTION_PAYLOAD_CHARS
      ? candidate
      : buildBody({ serverName, identity, event: hookEvent, occurredAtMs, contentDropped: 'too_large', toolUseId });
  }
  if (kind === 'session') {
    const { pid, nested } = await above(platform);
    body = JSON.stringify({ ...JSON.parse(body), ...(pid !== null ? { claudePid: pid } : {}), ...(nested ? { claudeNested: true } : {}) });
  }
  const route = kind === 'subagent' ? 'agent-subagent' : kind === 'activity' || kind === 'session' ? 'agent-activity' : 'agent-interaction';
  return { url: `${url}/api/webhooks/${route}`, token, body, timeoutMs: DELIVER_TIMEOUT_MS };
}

/** POSTs a plan. Never throws: a hub that is down is not Claude Code's problem. */
export async function deliver({ url, token, body, timeoutMs }) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    await res.arrayBuffer();
  } catch { /* fire and forget */ }
}

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => resolve(''));
  });
}

/** Hands the plan to a detached copy of this script over stdin (the token never appears in an argv), and returns at once. */
function deliverInBackground(plan) {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--deliver'], {
    detached: true,
    stdio: ['pipe', 'ignore', 'ignore'],
    windowsHide: true,
  });
  child.on('error', () => {});
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify(plan));
  child.unref();
}

async function main() {
  if (process.argv[2] === '--deliver') {
    try {
      await deliver(JSON.parse(await readStdin()));
    } catch { /* nothing to report to */ }
    return;
  }
  const args = parseArgs(process.argv.slice(2));
  if (!args) return;
  // Every non-notify hook consumes its stdin (a hook that leaves the payload unread can make the caller's write block).
  const stdinText = args.kind === 'notify' ? '' : await readStdin();
  const plan = await planHook({ args, env: process.env, homeDir: os.homedir(), stdinText });
  if (plan) deliverInBackground(plan);
}

const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  // No process.exit: the pipe to the detached copy has to be flushed first; the exit code stays 0.
  main().catch(() => {});
}
