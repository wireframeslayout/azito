import { spawn } from 'child_process';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { RUNNER_FILES, ensurePrivateSocketDir } from '../shared/sessionRunner/sessionFiles';
import { readBootClock } from '../shared/os/bootClock';
import { HEADLESS_SESSION_ENV, RUNNER_PROTOCOL, type RunnerProcessRecord, type RunnerSpec } from '../shared/sessionRunner/protocol';
import { ClaudeProcess } from './ClaudeProcess';
import { CommandLedger } from './CommandLedger';
import { DescendantTracker, windowsDescendantDeps } from './descendants';
import { Conversation, type CommandSteps } from './Conversation';
import { holdConversationLock } from './conversationLock';
import { HubConnections } from './HubConnection';
import { OutputLog } from './OutputLog';
import { ScheduleFile, type ConversationStart } from './scheduleFile';
import { replaceFile } from '../shared/fs/replaceFile';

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

/** Which conversation this start is of, as the hub asked `claude` for it. */
function conversationOf(args: string[]): ConversationStart {
  const valueOf = (flag: string): string | null => {
    const at = args.indexOf(flag);
    return at >= 0 ? args[at + 1] ?? null : null;
  };
  // A fork names both: it is a new conversation (`--session-id`) that only reads the one it resumes.
  const [created, resumed] = [valueOf('--session-id'), valueOf('--resume')];
  if (created !== null) return { conversationId: created, resumed: false, forkedFrom: args.includes('--fork-session') ? resumed : null };
  if (resumed !== null) return { conversationId: resumed, resumed: true, forkedFrom: null };
  throw new Error('The spec names no conversation');
}

/**
 * One conversation: owns `claude`, numbers its output into a file and takes the hub's commands on a local endpoint. Only
 * one runs at a time (the conversation's lock). It ends when `claude` does, or after `idleMs` with nothing to do. It never
 * ends by itself while a turn or a request is open, while a background task runs or while something is scheduled. With no
 * hub for `hublessMs` new requests are refused, and it ends when the turn it is in has finished and it has no such work,
 * or has had none of a hub for `hublessWorkMs`.
 */
export async function runSession(specFile: string, steps: RunnerSteps = {}): Promise<void> {
  const dir = path.dirname(specFile);
  // The spec holds the environment: it goes also when the start fails before the runner has its lock.
  const orRemoveSpec = <T>(read: () => T): T => {
    try {
      return read();
    } catch (err) {
      fs.rmSync(specFile, { force: true });
      throw err;
    }
  };
  const spec = orRemoveSpec(() => readSpec(specFile));
  const key = orRemoveSpec(() => fs.readFileSync(path.join(dir, RUNNER_FILES.key), 'utf8').trim());
  // The spec holds the environment, so it does not stay on disk. It goes only once the lock is held (or given up):
  // until then it is what tells the hub that a runner is starting.
  // Every way out writes what this start did; a launch without that is one the hub cannot account for.
  const startedNothing = (): void => { writeProcessRecord(dir, spec.instance, null); };
  const lock = await holdConversationLock(path.join(dir, '..', RUNNER_FILES.lock), LOCK_WAIT_MS)
    .catch((err: unknown) => {
      startedNothing();
      throw err;
    })
    .finally(() => fs.rmSync(specFile, { force: true }));
  const isCurrent = (): boolean => fs.readFileSync(path.join(dir, RUNNER_FILES.instance), 'utf8').trim() === String(spec.instance);
  if (!isCurrent()) return startedNothing(); // a later start replaced this one before it began
  const output = new OutputLog(path.join(dir, RUNNER_FILES.output), spec.maxOutputBytes, spec.outputFrom);
  const schedulePath = path.join(dir, '..', RUNNER_FILES.schedules);
  const scheduleFile = new ScheduleFile(schedulePath, spec.sessionGeneration, (reason) => {
    process.stderr.write(`The list of schedules could not be written (${schedulePath}): ${reason}\n`);
    conversation.note({ type: 'schedules_unsaved' });
  });
  const { tracker, lost, unreadable, copied } = scheduleFile.open(conversationOf(spec.args), Date.now(), spec.schedulesUnknown);
  const conversation: Conversation = new Conversation(
    new CommandLedger(path.join(dir, RUNNER_FILES.ledger)), output, tracker, (state) => scheduleFile.save(state), steps,
  );
  scheduleFile.save(tracker.state);
  if (lost.length > 0) conversation.note({ type: 'schedules_lost', descriptions: lost });
  if (copied) conversation.note({ type: 'schedules_copied' });
  if (unreadable !== null) {
    process.stderr.write(`The list of schedules could not be read (${schedulePath}): ${unreadable}\n`);
    conversation.note({ type: 'schedules_unreadable' });
  }
  let finished = (): void => {};
  const done = new Promise<void>((resolve) => { finished = resolve; });
  let claude: ClaudeProcess | null = null;
  let descendants: DescendantTracker | null = null;
  // What lives below claude is looked at once more while claude is still there to be followed from.
  const stop = (): void => {
    if (!claude?.alive) return finished();
    // At once: looking at what lives below takes a moment (seconds on Windows), and a message must not be taken meanwhile.
    claude.refuseInput();
    void (descendants?.look() ?? Promise.resolve()).catch(() => undefined).then(() => claude!.end());
  };
  const shutdown = (ifIdle: boolean, keepSchedules: boolean): void => {
    if ((ifIdle && conversation.busy) || (keepSchedules && conversation.hasSchedules)) return;
    stop();
  };
  const hubs = new HubConnections({ spec, key, conversation, output, isCurrent, shutdown, beforeReceipt: steps.beforeReceipt });
  const server = net.createServer((socket) => hubs.accept(socket));
  await listen(server, spec.endpoint);
  claude = new ClaudeProcess(spec.command, spec.args, spec.cwd, { ...spec.env, [HEADLESS_SESSION_ENV]: '1' }, {
    onLine: (data) => conversation.onLine(data),
    onExit: (exit) => {
      conversation.onExit({ ...exit, instance: spec.instance });
      // What claude left running is ended before the runner goes (and lets go of the lock).
      void (descendants?.finish() ?? Promise.resolve()).then(finished);
    },
  });
  // A runner that ends here leaves no record: the hub then finds claude by its conversation ID in the process list.
  steps.spawned?.();
  conversation.attach(claude);
  const update = writeProcessRecord(dir, spec.instance, claude);
  if (process.platform === 'win32' && claude.pid !== null) {
    descendants = new DescendantTracker(claude.pid, windowsDescendantDeps(spec.env.SystemRoot, {
      record: (seen) => update({ descendants: seen }),
      maybeLeft: (pids) => conversation.note({ type: 'processes_maybe_left', pids }),
      unverified: () => update({ unverified: true }),
    }));
    descendants.start();
  }
  const timer = setInterval(() => {
    scheduleFile.retry();
    tick(spec, conversation, hubs, stop);
  }, Math.max(MIN_TICK_MS, Math.min(MAX_TICK_MS, spec.idleMs / 4)));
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
  conversation.expireSchedules(Date.now());
  const now = performance.now();
  const absentFor = hubs.absentSince === null ? null : now - hubs.absentSince;
  const hubless = absentFor !== null && absentFor >= spec.hublessMs;
  if (hubless) conversation.drain(true);
  if (conversation.working) return;
  const hasWork = conversation.hasWork(now, spec.hublessWorkMs);
  // With no hub, work that may never end does not keep the runner for ever.
  if (hubless && (!hasWork || absentFor >= spec.hublessWorkMs)) stop();
  else if (!hasWork && now - conversation.lastActivity >= spec.idleMs) stop();
}

/** Writes who the runner and claude are (null: none was started), and returns how to add to it later. */
function writeProcessRecord(dir: string, instance: number, claude: ClaudeProcess | null): (more: Partial<RunnerProcessRecord>) => void {
  let record: RunnerProcessRecord = {
    pid: process.pid,
    startMs: Math.round(Date.now() - process.uptime() * 1000),
    claudePid: claude?.pid ?? null,
    claudeStartMs: claude?.startedAt ?? null,
    clock: readBootClock(process.platform),
  };
  const file = path.join(dir, RUNNER_FILES.process(instance));
  const write = (more: Partial<RunnerProcessRecord>): void => {
    record = { ...record, ...more };
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(record), { mode: 0o600 });
    replaceFile(`${file}.tmp`, file);
  };
  write({});
  return write;
}

/** The one-shot task has no trigger, so a left one never starts again; deleting it only keeps the list clean. */
function deleteWindowsTask(spec: RunnerSpec): void {
  if (!spec.windowsTask) return;
  const { schtasks, name } = spec.windowsTask;
  spawn(schtasks, ['/Delete', '/TN', name, '/F'], { stdio: 'ignore', windowsHide: true, detached: true }).on('error', () => undefined).unref();
}
