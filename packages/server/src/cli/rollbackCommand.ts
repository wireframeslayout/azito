import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { resolveDataDir, type DataPaths } from '../shared/dataDir';
import { CURRENT_GENERATION, generationDbPath } from '../shared/db/generation/generations';
import { LockHolder } from '../shared/db/generation/lockHolder';
import { acquireRunLock } from '../shared/db/generation/runLock';
import { generationOfInstalled, targetDatabaseProblem } from '../shared/db/generation/targetDatabase';
import { initSecretBox } from '../shared/crypto/SecretBox';
import { resolveHubHostProfile, HostProfileError } from '../shared/os/hostProfile';
import { TaskTempFiles } from '../shared/os/taskTempFiles';
import { openDoctorMux } from './doctorMuxRegistry';
import { connectionServers } from '../modules/servers/connectionServers';
import { SqliteWindowRepository } from '../modules/windows/SqliteWindowRepository';
import { agentProcessSource, databaseSources, findActiveWork, type ActiveWorkSource } from '../modules/system/generation/activeWork';
import { agentWindowsOf } from '../modules/system/generation/agentWindows';
import { processInspector } from '../modules/sessions/host/processInspect';
import { RunnerDirectory } from '../modules/sessions/host/RunnerDirectory';
import { conversationWork, stopRunners, type ConversationRunners } from '../modules/sessions/runningConversations';
import { runnersEverywhere } from '../modules/sessions/runnersEverywhere';
import { readHubId } from '../modules/sessions/host/hubId';
import { agentRecords } from '../modules/sessions/agentRecords';
import { TransportFactory } from '../modules/servers/transport/TransportFactory';
import { SqliteSessionRepository } from '../modules/sessions/SqliteSessionRepository';
import { listProcessesWith } from '../shared/os/processList';
import { runCommandSpec, runHostOf } from '../shared/exec/runCommandSpec';
import type { HostEnv } from '../shared/os/hostEnv';
import type { SecretFileGuard } from '../shared/os/secretFileGuard';
import { resolveHubInstallPaths } from '../modules/system/hubInstall';
import { isReleaseTag } from '../modules/system/hubVersion';
import { UpdateStateManager } from '../modules/system/UpdateStateManager';
import { createHubLock, underHubLock } from '../modules/system/hubLock';
import { readHubPointer, writeHubPointer } from '../modules/system/hubPointer';
import { createServiceManager } from '../modules/system/createServiceManager';
import { HUB_SERVICE, runCommand, type ServiceManager } from '../modules/system/serviceManager';
import { resolveWindowsHub, runOnWindows, type ServiceCommandContext } from '../modules/system/windowsHubOperations';
import { processesOf } from '../modules/sessions/harness/conversationHarnesses';
import { runRollback, unfinishedRollback, type RollbackHost } from '../modules/system/generation/rollback';
import { clearRollbackState, readRollbackState, writeRollbackState } from '../modules/system/generation/rollbackState';
import { rollbackDatabaseNote, undeliveredAnswerCount } from './rollbackExplanation';
import { ownershipMessage } from '../modules/system/serviceOwnership';
import { resolveInstallPrefix } from '../modules/system/misao/misaoPaths';

const USAGE = `Usage: azito rollback [--to <version>] [--accept-unreachable <server>]... [--yes]

Stops the hub and puts an earlier installed version back. What is visible after rollback depends on whether that version
uses the same database file. Without --yes nothing is done.
--accept-unreachable <server>: go on without checking a server that cannot be reached (repeat for each).`;

const STOP_WAIT_MS = 30_000;

/** For the explanation only: nothing is made, and nothing's permissions are changed, to find where the data is. */
function pendingAnswerCount(guard: SecretFileGuard): number | undefined {
  const untouched: SecretFileGuard = Object.create(guard, { ensureProtectedDir: { value: () => undefined } });
  return undeliveredAnswerCount(generationDbPath(resolveDataDir(untouched).db, CURRENT_GENERATION));
}

/**
 * The headless conversations of every machine as their files and processes show them; the database is only read (the
 * master key has to be set up: agent tokens are sealed).
 */
function runnersOf(paths: DataPaths, host: HostEnv, db: Database.Database, accepted: ReadonlySet<string>): ConversationRunners {
  const sessions = new SqliteSessionRepository(db);
  const local = new RunnerDirectory({
    root: path.join(paths.dir, 'sessions'),
    dbGeneration: CURRENT_GENERATION,
    platform: host.platform,
    uid: process.getuid?.() ?? 0,
    listProcesses: () => listProcessesWith(host.platform, (spec) => runCommandSpec(spec, runHostOf(host))),
    conversationIds: (id) => sessions.conversationIds(id),
    harnessesOf: (id) => processesOf(sessions.identity(id)?.harness),
    inspect: processInspector(host.platform, process.getuid?.() ?? 0, (spec) => runCommandSpec(spec, runHostOf(host))),
  });
  const hubHost = resolveHubHostProfile(host);
  const hubId = readHubId(paths.dir);
  return runnersEverywhere({
    local,
    accepted,
    sessions,
    serverRepo: connectionServers(db, hubHost instanceof HostProfileError ? null : hubHost),
    transportFactory: new TransportFactory('', host, TaskTempFiles.fromHostEnv(host), hubHost),
    hubId,
    records: agentRecords(paths.dir, hubId),
    log: (line) => console.log(line),
  });
}

export async function stopIdleRunners(paths: DataPaths, host: HostEnv, guard: SecretFileGuard, accepted: ReadonlySet<string>): Promise<void> {
  initSecretBox(paths.masterKey, guard);
  const file = generationDbPath(paths.db, CURRENT_GENERATION);
  if (!fs.existsSync(file)) return;
  const db = new Database(file, { readonly: true });
  try {
    await stopRunners(db, runnersOf(paths, host, db, accepted), (line) => console.log(line));
  } finally {
    db.close();
  }
}

/** What is still running or waiting, from the database and from the panes themselves. The database is only read. */
export async function activeWork(paths: DataPaths, host: HostEnv, guard: SecretFileGuard, accepted: ReadonlySet<string>): Promise<string[]> {
  const file = generationDbPath(paths.db, CURRENT_GENERATION);
  if (!fs.existsSync(file)) return [];
  initSecretBox(paths.masterKey, guard);
  const db = new Database(file, { readonly: true });
  const mux = await openDoctorMux(host, TaskTempFiles.fromHostEnv(host));
  try {
    const hubHost = resolveHubHostProfile(host);
    const servers = connectionServers(db, hubHost instanceof HostProfileError ? null : hubHost);
    const windows = new SqliteWindowRepository(db);
    const sources: ActiveWorkSource[] = [
      ...databaseSources(db),
      agentProcessSource(() => agentWindowsOf(windows, servers, mux), accepted, (line) => console.log(line)),
      conversationWork(db, runnersOf(paths, host, db, accepted)),
    ];
    return await findActiveWork(sources);
  } finally {
    mux.close();
    db.close();
  }
}

interface ServiceControl {
  stop(): Promise<void>;
  /** False where no service is installed to start. */
  start(): Promise<boolean>;
}

function serviceControl(host: HostEnv, context: ServiceCommandContext): ServiceControl {
  const created = createServiceManager(host, HUB_SERVICE, runCommand, resolveInstallPrefix(context.bundleRoot));
  if ('error' in created) throw created.error;
  const manager: ServiceManager = created.manager;
  // systemd / launchd. A service registered for another install is none of this one's: rolled back like an install without one.
  const ownership = manager.ownership?.();
  if (!manager.isInstalled() || ownership?.kind === 'different') {
    const none = ownership?.kind === 'different'
      ? `This install has no hub service (the registered one belongs to ${ownership.registered})`
      : 'No hub service is installed';
    return {
      stop: async () => console.log(`${none}: the hub has to be stopped by hand.`),
      start: async () => {
        console.log(`${none}: start the hub with \`azito start\`.`);
        return false;
      },
    };
  }
  if (manager.kind !== 'taskscheduler') {
    // Refused before anything is switched, not when the service is to be stopped.
    if (ownership?.kind !== 'same') throw new Error(ownershipMessage(ownership!, 'hub'));
    return { stop: () => manager.stop(), start: () => manager.start().then(() => true) };
  }
  const hub = resolveWindowsHub(host, context);
  return { stop: () => runOnWindows('stop', manager, hub, context), start: () => runOnWindows('start', manager, hub, context).then(() => true) };
}

interface VersionPointer extends Pick<RollbackHost, 'currentVersion' | 'switchTo'> {
  /** When `current` / `current.txt` was last written. */
  switchedAtMs(): number;
}

function versionPointer(host: HostEnv, hubDir: string): VersionPointer {
  if (host.platform === 'win32') {
    const pointer = path.join(hubDir, 'current.txt');
    return {
      currentVersion: () => readHubPointer(pointer),
      switchedAtMs: () => fs.lstatSync(pointer).mtimeMs,
      switchTo: async (version) => writeHubPointer(pointer, version),
    };
  }
  const link = path.join(hubDir, 'current');
  return {
    currentVersion: () => path.basename(fs.readlinkSync(link)),
    switchedAtMs: () => fs.lstatSync(link).mtimeMs,
    async switchTo(version) {
      fs.rmSync(`${link}.tmp`, { force: true });
      fs.symlinkSync(path.join(hubDir, version), `${link}.tmp`);
      fs.renameSync(`${link}.tmp`, link);
    },
  };
}

function createRollbackHost(host: HostEnv, guard: SecretFileGuard, context: ServiceCommandContext, hubDir: string, accepted: ReadonlySet<string>): RollbackHost {
  const paths = resolveDataDir(guard);
  const service = serviceControl(host, context);
  const { currentVersion, switchTo } = versionPointer(host, hubDir);
  const isInstalled = (version: string): boolean => fs.existsSync(path.join(hubDir, version, 'azito-hub.cjs'));
  return {
    currentVersion,
    switchTo,
    isInstalled,
    installedVersions: () => fs.readdirSync(hubDir).filter((name) => isReleaseTag(name) && isInstalled(name)).sort(),
    usesSameDatabase: (a, b) => generationOfInstalled(path.join(hubDir, a)) === generationOfInstalled(path.join(hubDir, b)),
    completionNote: (from, to) => {
      let same: boolean | undefined;
      try { same = generationOfInstalled(path.join(hubDir, from)) === generationOfInstalled(path.join(hubDir, to)); } catch { same = undefined; }
      return rollbackDatabaseNote(same, undeliveredAnswerCount(generationDbPath(paths.db, CURRENT_GENERATION)), to);
    },
    databaseProblem: (version, read) => targetDatabaseProblem(paths.db, path.join(hubDir, version), read),
    activeWork: () => activeWork(paths, host, guard, accepted),
    stopRunners: () => stopIdleRunners(paths, host, guard, accepted),
    readState: () => readRollbackState(paths.dir),
    writeState: (state) => writeRollbackState(paths.dir, state, guard),
    clearState: () => clearRollbackState(paths.dir),
    stopHub: () => service.stop(),
    startHub: () => service.start(),
    confirmStopped: async () => {
      const holder = new LockHolder();
      try {
        await acquireRunLock(holder, paths.db, guard, STOP_WAIT_MS);
      } catch (err) {
        await holder.stop();
        throw err;
      }
      return () => holder.stop();
    },
    log: (message) => console.log(message),
  };
}

/** The version the in-app update came from, when its record still says where this hub was before. */
function updatedFrom(host: HostEnv, guard: SecretFileGuard, hubDir: string): string | undefined {
  const paths = resolveDataDir(guard);
  const pointer = versionPointer(host, hubDir);
  const states = new UpdateStateManager(paths.updateState, paths.updateLog, guard);
  return states.previousVersionOf(pointer.currentVersion(), pointer.switchedAtMs()) ?? undefined;
}

function parseArgs(argv: string[]): { to: string | undefined; yes: boolean; accepted: Set<string> } | null {
  let to: string | undefined;
  const accepted = new Set<string>();
  let yes = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--yes') yes = true;
    else if (argv[i] === '--to' && argv[i + 1] !== undefined) to = argv[++i];
    else if (argv[i] === '--accept-unreachable' && argv[i + 1] !== undefined) accepted.add(argv[++i]);
    else return null;
  }
  return { to, yes, accepted };
}

export async function rollbackCommand(argv: string[], host: HostEnv, guard: SecretFileGuard, context: ServiceCommandContext): Promise<void> {
  const args = parseArgs(argv);
  if (!args?.yes) {
    let note = '';
    if (args?.to && context.bundleRoot) {
      try {
        const { hubDir } = resolveHubInstallPaths({ platform: host.platform, bundleRoot: context.bundleRoot });
        const current = versionPointer(host, hubDir).currentVersion();
        const targetDir = path.join(hubDir, args.to);
        const same = fs.existsSync(path.join(targetDir, 'azito-hub.cjs'))
          ? generationOfInstalled(path.join(hubDir, current)) === generationOfInstalled(targetDir)
          : undefined;
        note = rollbackDatabaseNote(same, pendingAnswerCount(guard), args.to);
      } catch {
        note = rollbackDatabaseNote(undefined, pendingAnswerCount(guard), args.to);
      }
    } else {
      note = rollbackDatabaseNote(undefined, pendingAnswerCount(guard));
    }
    console.log(`${USAGE}\n\n${note}`);
    process.exitCode = 1;
    return;
  }
  try {
    if (!context.bundleRoot) {
      throw new Error('This is a source checkout: stop the hub and check the earlier version out. Its database is as it was');
    }
    const { hubDir } = resolveHubInstallPaths({ platform: host.platform, bundleRoot: context.bundleRoot });
    const rollback = createRollbackHost(host, guard, context, hubDir, args.accepted);
    const to = args.to ?? (unfinishedRollback(rollback) ? undefined : updatedFrom(host, guard, hubDir));
    const run = (): Promise<void> => runRollback(rollback, to);
    // Windows: one at a time with `azito service` and the in-app update.
    if (host.platform === 'win32') await underHubLock(createHubLock(hubDir, guard, host.systemRoot!), run);
    else await run();
  } catch (err) {
    console.error(`azito rollback: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
