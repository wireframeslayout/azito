import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { resolveDataDir } from '../shared/dataDir';
import { CURRENT_GENERATION, generationDbPath } from '../shared/db/generation/generations';
import { listTables } from '../shared/db/generation/contentHash';
import { readRecord } from '../shared/db/generation/record';
import { acquireRunLock } from '../shared/db/generation/runLock';
import type { HostEnv } from '../shared/os/hostEnv';
import type { SecretFileGuard } from '../shared/os/secretFileGuard';
import { resolveHubInstallPaths } from '../modules/system/hubInstall';
import { createHubLock, underHubLock } from '../modules/system/hubLock';
import { readHubPointer, writeHubPointer } from '../modules/system/hubPointer';
import { createServiceManager } from '../modules/system/createServiceManager';
import { HUB_SERVICE, runCommand, type ServiceManager } from '../modules/system/serviceManager';
import { resolveWindowsHub, runOnWindows, type ServiceCommandContext } from '../modules/system/windowsHubOperations';
import { runRollback, type RollbackHost } from '../modules/system/generation/rollback';
import { clearRollbackState, readRollbackState, writeRollbackState } from '../modules/system/generation/rollbackState';
import { NON_TERMINAL_TASK_STATUSES } from '../modules/tasks/TaskStatus';

const USAGE = `Usage: azito rollback [--to <version>] [--yes]

Stops the hub and puts an earlier installed version back. That version uses its own database, as it was at the upgrade:
what was written after the upgrade is not shown there (it is kept). Without --yes nothing is done.`;

const STOP_WAIT_MS = 30_000;

function activeTasks(dbPath: string): string[] {
  const file = generationDbPath(dbPath, CURRENT_GENERATION);
  if (!fs.existsSync(file)) return [];
  const db = new Database(file, { readonly: true });
  try {
    if (!listTables(db).includes('tasks')) return [];
    const marks = NON_TERMINAL_TASK_STATUSES.map(() => '?').join(', ');
    const rows = db.prepare(`SELECT id, status, title FROM tasks WHERE status IN (${marks})`).all(...NON_TERMINAL_TASK_STATUSES);
    return (rows as Array<{ id: number; status: string; title: string }>).map((t) => `task ${t.id} (${t.status}): ${t.title}`);
  } finally {
    db.close();
  }
}

/** The version the in-app update came from, when it was that update that brought this one in. */
function upgradedFrom(dbPath: string): string | undefined {
  const file = generationDbPath(dbPath, CURRENT_GENERATION);
  if (!fs.existsSync(file)) return undefined;
  const db = new Database(file, { readonly: true });
  try {
    return readRecord(db)?.updateRun?.fromVersion;
  } finally {
    db.close();
  }
}

interface ServiceControl {
  stop(): Promise<void>;
  start(): Promise<void>;
}

function serviceControl(host: HostEnv, context: ServiceCommandContext): ServiceControl {
  const created = createServiceManager(host, HUB_SERVICE, runCommand);
  if ('error' in created) throw created.error;
  const manager: ServiceManager = created.manager;
  if (!manager.isInstalled()) {
    return {
      stop: async () => console.log('No hub service is installed: the hub has to be stopped by hand.'),
      start: async () => console.log('No hub service is installed: start the hub with `azito start`.'),
    };
  }
  if (manager.kind !== 'taskscheduler') return { stop: () => manager.stop(), start: () => manager.start() };
  const hub = resolveWindowsHub(host, context);
  return { stop: () => runOnWindows('stop', manager, hub, context), start: () => runOnWindows('start', manager, hub, context) };
}

function versionPointer(host: HostEnv, hubDir: string): Pick<RollbackHost, 'currentVersion' | 'switchTo'> {
  if (host.platform === 'win32') {
    const pointer = path.join(hubDir, 'current.txt');
    return { currentVersion: () => readHubPointer(pointer), switchTo: async (version) => writeHubPointer(pointer, version) };
  }
  const link = path.join(hubDir, 'current');
  return {
    currentVersion: () => path.basename(fs.readlinkSync(link)),
    async switchTo(version) {
      fs.rmSync(`${link}.tmp`, { force: true });
      fs.symlinkSync(path.join(hubDir, version), `${link}.tmp`);
      fs.renameSync(`${link}.tmp`, link);
    },
  };
}

function createRollbackHost(host: HostEnv, guard: SecretFileGuard, context: ServiceCommandContext, hubDir: string): RollbackHost {
  const paths = resolveDataDir(guard);
  const service = serviceControl(host, context);
  return {
    ...versionPointer(host, hubDir),
    isInstalled: (version) => fs.existsSync(path.join(hubDir, version, 'azito-hub.cjs')),
    activeWork: () => activeTasks(paths.db),
    readState: () => readRollbackState(paths.dir),
    writeState: (state) => writeRollbackState(paths.dir, state, guard),
    clearState: () => clearRollbackState(paths.dir),
    stopHub: () => service.stop(),
    startHub: () => service.start(),
    confirmStopped: () => {
      const lock = acquireRunLock(paths.db, guard, STOP_WAIT_MS);
      return () => lock.close();
    },
    log: (message) => console.log(message),
  };
}

function parseArgs(argv: string[]): { to: string | undefined; yes: boolean } | null {
  let to: string | undefined;
  let yes = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--yes') yes = true;
    else if (argv[i] === '--to' && argv[i + 1] !== undefined) to = argv[++i];
    else return null;
  }
  return { to, yes };
}

export async function rollbackCommand(argv: string[], host: HostEnv, guard: SecretFileGuard, context: ServiceCommandContext): Promise<void> {
  const args = parseArgs(argv);
  if (!args?.yes) {
    console.log(USAGE);
    process.exitCode = 1;
    return;
  }
  try {
    if (!context.bundleRoot) {
      throw new Error('This is a source checkout: stop the hub and check the earlier version out. Its database is as it was');
    }
    const { hubDir } = resolveHubInstallPaths({ platform: host.platform, bundleRoot: context.bundleRoot });
    const rollback = createRollbackHost(host, guard, context, hubDir);
    const paths = resolveDataDir(guard);
    const to = args.to ?? (rollback.readState() ? undefined : upgradedFrom(paths.db));
    const run = (): Promise<void> => runRollback(rollback, to);
    // Windows: one at a time with `azito service` and the in-app update.
    if (host.platform === 'win32') await underHubLock(createHubLock(hubDir, guard, host.systemRoot!), run);
    else await run();
  } catch (err) {
    console.error(`azito rollback: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
