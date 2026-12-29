import { spawn } from 'child_process';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { RUNNER_FILES, ensurePrivateSocketDir } from '../shared/sessionRunner/sessionFiles';
import { readBootClock } from '../shared/os/bootClock';
import type { ProcessId } from '../shared/sessionRunner/processTree';
import {
  HEADLESS_SESSION_ENV, RUNNER_FEATURE_PERMISSION_MODE, RUNNER_FEATURE_SCHEDULES_UNKNOWN, RUNNER_FEATURE_TITLE, RUNNER_PROTOCOL,
  type RunnerProcessRecord, type RunnerSpec,
} from '../shared/sessionRunner/protocol';
import type { HarnessDefinition, HarnessDriver, HarnessProcess, HarnessSchedules } from './harness/HarnessDriver';
import { CommandLedger } from './CommandLedger';
import { DescendantTracker, windowsDescendantDeps } from './descendants';
import { Conversation, type CommandSteps } from './Conversation';
import { holdConversationLock } from './conversationLock';
import { HubConnections } from './HubConnection';
import { OutputLog } from './OutputLog';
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

/**
 * One conversation: owns the program of its harness, numbers its output into a file and takes the hub's commands on a local endpoint. Only
 * one runs at a time (the conversation's lock). It ends when the harness does, or after `idleMs` with nothing to do. It never
 * ends by itself while a turn or a request is open, while a background task runs or while something is scheduled. With no
 * hub for `hublessMs` new requests are refused, and it ends when the turn it is in has finished and it has no such work,
 * or has had none of a hub for `hublessWorkMs`.
 */
export async function runSession(specFile: string, drivers: readonly HarnessDefinition[], steps: RunnerSteps = {}): Promise<void> {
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
  /** A way out before there is anything to end: the task that started this runner is not left either. */
  const giveUp = (): void => {
    startedNothing();
    deleteWindowsTask(spec);
  };
  // A hub from before it named none: Claude Code was the only one.
  const harness = spec.harness ?? 'claude';
  const definition = drivers.find((each) => each.name === harness);
  if (!definition) {
    giveUp();
    fs.rmSync(specFile, { force: true });
    throw new Error(`This runner cannot run the harness "${harness}"`);
  }
  const lock = await holdConversationLock(path.join(dir, '..', RUNNER_FILES.lock), LOCK_WAIT_MS)
    .catch((err: unknown) => {
      giveUp();
      throw err;
    })
    .finally(() => fs.rmSync(specFile, { force: true }));
  const isCurrent = (): boolean => fs.readFileSync(path.join(dir, RUNNER_FILES.instance), 'utf8').trim() === String(spec.instance);
  if (!isCurrent()) return giveUp(); // a later start replaced this one before it began
  const output = new OutputLog(path.join(dir, RUNNER_FILES.output), spec.maxOutputBytes, definition.reader, spec.outputFrom);
  const schedules: HarnessSchedules | null = definition.openSchedules?.(spec, dir, (reason) => {
    process.stderr.write(`The list of schedules could not be written (${schedules!.file}): ${reason}\n`);
    conversation.note({ type: 'schedules_unsaved' });
  }) ?? null;
  const conversation: Conversation = new Conversation(
    new CommandLedger(path.join(dir, RUNNER_FILES.ledger)), output, definition.reader, schedules, steps,
  );
  if (schedules) noteSchedules(conversation, schedules);
  let finished = (): void => {};
  const done = new Promise<void>((resolve) => { finished = resolve; });
  let driver: HarnessDriver | null = null;
  let descendants: DescendantTracker | null = null;
  // What lives below the harness is looked at once more while it is still there to be followed from.
  const stop = (): void => {
    if (!driver?.alive) return finished();
    // At once: looking at what lives below takes a moment (seconds on Windows), and a message must not be taken meanwhile.
    driver.refuseInput();
    void (descendants?.look() ?? Promise.resolve()).catch(() => undefined).then(() => driver!.end());
  };
  const shutdown = (ifIdle: boolean, keepSchedules: boolean): void => {
    if ((ifIdle && conversation.busy) || (keepSchedules && conversation.hasSchedules)) return;
    stop();
  };
  const features = (): string[] => [
    ...(driver?.title ? [RUNNER_FEATURE_TITLE] : []),
    ...(driver?.setPermissionMode ? [RUNNER_FEATURE_PERMISSION_MODE] : []),
    ...(schedules ? [RUNNER_FEATURE_SCHEDULES_UNKNOWN] : []),
  ];
  const hubs = new HubConnections({ spec, key, conversation, output, isCurrent, shutdown, features, beforeReceipt: steps.beforeReceipt });
  const server = net.createServer((socket) => hubs.accept(socket));
  await listen(server, spec.endpoint);
  // Set once the record is written; a process started before that is written with it.
  let update: ((more: Partial<RunnerProcessRecord>) => void) | null = null;
  let current: HarnessProcess | null = null;
  // What the record keeps beside the current process: the ones it took over from, and (Windows) what was seen below them.
  const replaced: ProcessId[] = [];
  let seen: ProcessId[] = [];
  const recorded = (): ProcessId[] => [...replaced, ...seen];
  const follow = (pid: number | null): void => {
    if (process.platform !== 'win32' || pid === null) return;
    if (descendants) return descendants.moveTo(pid);
    descendants = new DescendantTracker(pid, windowsDescendantDeps(spec.env.SystemRoot, {
      record: (list) => {
        seen = list;
        update!({ descendants: recorded() });
      },
      maybeLeft: (pids) => conversation.note({ type: 'processes_maybe_left', pids }),
      unverified: () => update!({ unverified: true }),
    }));
    descendants.start();
  };
  driver = definition.start(spec, { ...spec.env, [HEADLESS_SESSION_ENV]: '1' }, {
    onLine: (data) => conversation.onLine(data),
    onExit: (exit) => {
      conversation.onExit({ ...exit, instance: spec.instance });
      // What the harness left running is ended before the runner goes (and lets go of the lock).
      void (descendants?.finish() ?? Promise.resolve()).then(finished);
    },
    onProcess: (next) => {
      if (current && current.pid !== null) replaced.push({ pid: current.pid, startMs: current.startedAt });
      current = next;
      if (!update) return;
      update({ claudePid: next.pid, claudeStartMs: next.startedAt, ...(replaced.length > 0 ? { descendants: recorded() } : {}) });
      follow(next.pid);
    },
  });
  // A runner that ends here leaves no record: the hub then finds the process by its conversation ID in the process list.
  steps.spawned?.();
  conversation.attach(driver);
  const started = current as HarnessProcess | null;
  update = writeProcessRecord(dir, spec.instance, started);
  follow(started?.pid ?? null);
  const timer = setInterval(() => {
    schedules?.retry();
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

/** Keeps the list as it was opened, and records what of it could not be taken over. */
function noteSchedules(conversation: Conversation, { tracker, lost, unreadable, copied, file, save }: HarnessSchedules): void {
  save(tracker.state);
  if (lost.length > 0) conversation.note({ type: 'schedules_lost', descriptions: lost });
  if (copied) conversation.note({ type: 'schedules_copied' });
  if (unreadable !== null) {
    process.stderr.write(`The list of schedules could not be read (${file}): ${unreadable}\n`);
    conversation.note({ type: 'schedules_unreadable' });
  }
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

/** Writes who the runner and the harness process are (null: none was started), and returns how to add to it later. */
function writeProcessRecord(dir: string, instance: number, harness: HarnessProcess | null): (more: Partial<RunnerProcessRecord>) => void {
  let record: RunnerProcessRecord = {
    pid: process.pid,
    startMs: Math.round(Date.now() - process.uptime() * 1000),
    claudePid: harness?.pid ?? null,
    claudeStartMs: harness?.startedAt ?? null,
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
