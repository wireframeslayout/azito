import { spawn } from 'child_process';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { RUNNER_FILES, ensurePrivateSocketDir } from '../shared/sessionRunner/sessionFiles';
import { HEADLESS_SESSION_ENV, RUNNER_PROTOCOL, type RunnerProcessRecord, type RunnerSpec } from '../shared/sessionRunner/protocol';
import { ClaudeProcess } from './ClaudeProcess';
import { CommandLedger } from './CommandLedger';
import { DescendantTracker, windowsDescendantDeps } from './descendants';
import { Conversation, type CommandSteps } from './Conversation';
import { holdConversationLock } from './conversationLock';
import { HubConnections } from './HubConnection';
import { OutputLog } from './OutputLog';

export interface RunnerSteps extends CommandSteps {
  beforeReceipt?(): void;
  spawned?(): void;
}

const MIN_TICK_MS = 50;
const MAX_TICK_MS = 1000;
/** A runner that is ending, or a hub looking at the lock, lets go of it within this. */
const LOCK_WAIT_MS = 10_000;
/** How long a hub gets to read the last records before the runner goes. */
const LINGER_MS = 300;

function readSpec(file: string): RunnerSpec {
  const spec = JSON.parse(fs.readFileSync(file, 'utf8')) as RunnerSpec;
  if (spec.protocol !== RUNNER_PROTOCOL) throw new Error(`The runner speaks protocol ${RUNNER_PROTOCOL}, the spec ${spec.protocol}`);
  return spec;
}

function listen(server: net.Server, endpoint: string): Promise<void> {
  if (process.platform !== 'win32') {
    ensurePrivateSocketDir(path.dirname(endpoint), process.getuid!());
    fs.rmSync(endpoint, { force: true }); // each start has its own name: a file here is what an earlier crash of this one left
  }
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(endpoint, () => resolve());
  });
}

/**
 * One conversation: owns `claude`, numbers its output into a file and takes the hub's commands on a local endpoint. Only
 * one runs at a time (the conversation's lock). It ends when `claude` does, after `idleMs` with nothing to do, or, with no
 * hub for `hublessMs`, when the turn it is in has finished. It never ends while a turn or a request is open, and while a
 * hub is there, not while a background task runs either.
 */
export async function runSession(specFile: string, steps: RunnerSteps = {}): Promise<void> {
  const spec = readSpec(specFile);
  const dir = path.dirname(specFile);
  const key = fs.readFileSync(path.join(dir, RUNNER_FILES.key), 'utf8').trim();
  // The spec holds the environment, so it does not stay on disk. It goes only once the lock is held (or given up):
  // until then it is what tells the hub that a runner is starting.
  const lock = await holdConversationLock(path.join(dir, '..', RUNNER_FILES.lock), LOCK_WAIT_MS).finally(() => fs.rmSync(specFile, { force: true }));
  const isCurrent = (): boolean => fs.readFileSync(path.join(dir, RUNNER_FILES.instance), 'utf8').trim() === String(spec.instance);
  if (!isCurrent()) return; // a later start replaced this one before it began
  const output = new OutputLog(path.join(dir, RUNNER_FILES.output), spec.maxOutputBytes);
  const conversation = new Conversation(new CommandLedger(path.join(dir, RUNNER_FILES.ledger)), output, steps);
  let finished = (): void => {};
  const done = new Promise<void>((resolve) => { finished = resolve; });
  let claude: ClaudeProcess | null = null;
  const stop = (): void => { if (claude?.alive) claude.end(); else finished(); };
  const shutdown = (ifIdle: boolean): void => { if (!ifIdle || !conversation.busy) stop(); };
  const hubs = new HubConnections({ spec, key, conversation, output, isCurrent, shutdown, beforeReceipt: steps.beforeReceipt });
  let descendants: DescendantTracker | null = null;
  const server = net.createServer((socket) => hubs.accept(socket));
  await listen(server, spec.endpoint);
  claude = new ClaudeProcess(spec.command, spec.args, spec.cwd, { ...spec.env, [HEADLESS_SESSION_ENV]: '1' }, {
    onLine: (data) => conversation.onLine(data),
    onExit: (exit) => {
      conversation.onExit(exit);
      // What claude left running is ended before the runner goes (and lets go of the lock).
      void (descendants?.finish() ?? Promise.resolve()).catch(() => undefined).then(finished);
    },
  });
  // A runner that ends here leaves no record: the hub then finds claude by its conversation ID in the process list.
  steps.spawned?.();
  conversation.attach(claude);
  const record = writeProcessRecord(dir, spec.instance, claude);
  if (process.platform === 'win32' && claude.pid !== null) {
    descendants = new DescendantTracker(claude.pid, claude.startedAt, windowsDescendantDeps(spec.env.SystemRoot, record));
    descendants.start();
  }
  const timer = setInterval(() => tick(spec, conversation, hubs, stop), Math.max(MIN_TICK_MS, Math.min(MAX_TICK_MS, spec.idleMs / 4)));
  process.on('SIGTERM', stop);
  await done;
  clearInterval(timer);
  await new Promise((resolve) => setTimeout(resolve, LINGER_MS));
  hubs.close();
  server.close();
  deleteWindowsTask(spec);
  lock.close();
}

function tick(spec: RunnerSpec, conversation: Conversation, hubs: HubConnections, stop: () => void): void {
  const now = Date.now();
  const hubless = hubs.absentSince !== null && now - hubs.absentSince >= spec.hublessMs;
  if (hubless) conversation.drain(true);
  // With no hub, a background task that may never end does not keep the runner: the current turn does.
  if (hubless && !conversation.working) stop();
  else if (!conversation.busy && now - conversation.lastActivity >= spec.idleMs) stop();
}

/** Writes who the runner and claude are, and returns how to add what descends from claude later. */
function writeProcessRecord(dir: string, instance: number, claude: ClaudeProcess): (descendants: RunnerProcessRecord['descendants']) => void {
  const record: RunnerProcessRecord = {
    pid: process.pid,
    startMs: Math.round(Date.now() - process.uptime() * 1000),
    claudePid: claude.pid,
    claudeStartMs: claude.startedAt,
  };
  const file = path.join(dir, RUNNER_FILES.process(instance));
  const write = (value: RunnerProcessRecord): void => {
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  };
  write(record);
  return (descendants) => write({ ...record, descendants });
}

/** The one-shot task has no trigger, so a left one never starts again; deleting it only keeps the list clean. */
function deleteWindowsTask(spec: RunnerSpec): void {
  if (!spec.windowsTask) return;
  const { schtasks, name } = spec.windowsTask;
  spawn(schtasks, ['/Delete', '/TN', name, '/F'], { stdio: 'ignore', windowsHide: true, detached: true }).on('error', () => undefined).unref();
}
