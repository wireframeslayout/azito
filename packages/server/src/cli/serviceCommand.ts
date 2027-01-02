import { HUB_SERVICE, runCommand, type ServiceManager } from '../modules/system/serviceManager';
import { createServiceManager, type ServiceHost } from '../modules/system/createServiceManager';
import { createHubLock, underHubLock } from '../modules/system/hubLock';
import { describeHubLauncherState, readHubLauncherState } from '../modules/system/hubLauncherState';
import { installWindowsTask, resolveWindowsHub, runOnWindows, taskExists, type ServiceCommandContext, type WindowsHub } from '../modules/system/windowsHubOperations';
import { ServiceOwnershipError, type ServiceOwnership } from '../modules/system/serviceOwnership';
import { resolveInstallPrefix } from '../modules/system/misao/misaoPaths';

const USAGE = `Usage: azito service <command>

Commands (the hub's own service: systemd on Linux, launchd on macOS, a Task Scheduler task on Windows):
  status    Show whether the service is installed and running (launchd: and which domain it is loaded into; Windows: and where its log is)
  start     Start the service
  stop      Stop the service
  restart   Restart the service
  reload    Make it run its current definition (systemd: daemon-reload + restart; launchd: bootout + bootstrap into the same domain)
  install   Windows only: register the Task Scheduler task (it starts at your logon; --yes replaces a task registered for another install). Linux and macOS: install.sh sets the service up`;

/** `own`: says by the exit code alone whether the registered service is this install's (cli.sh asks it before `azito start`). */
const COMMANDS = ['status', 'start', 'stop', 'restart', 'reload', 'install', 'own'] as const;
type ServiceCommand = typeof COMMANDS[number];

function isServiceCommand(value: string | undefined): value is ServiceCommand {
  return COMMANDS.some((command) => command === value);
}

export type { ServiceCommandContext };

/** The launcher restarts a hub that died; the task's own Last Result never shows it, so `status` does. A record that cannot be read is said, not skipped. */
function printLauncherState(windowsHub: WindowsHub, running: boolean): void {
  try {
    const state = readHubLauncherState(windowsHub.layout.launcherState);
    if (state) console.log(`launcher:  ${describeHubLauncherState(state)}${running ? '' : ' [the last run; the service is stopped]'}`);
  } catch (err) {
    console.log(`launcher:  cannot read ${windowsHub.layout.launcherState}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function printStatus(manager: ServiceManager, windowsHub: WindowsHub | undefined, ownership: ServiceOwnership | undefined): Promise<void> {
  if (!manager.isInstalled()) {
    console.log('service:   not installed');
    return;
  }
  const { state, domains } = await manager.inspect();
  if (ownership && ownership.kind !== 'same') {
    console.log(`service:   ${manager.kind} (${state}; ${ownership.kind === 'different' ? 'different install' : 'install not confirmed'})`);
    if (ownership.kind === 'different') console.log(`registered: ${ownership.registered}`);
    if (ownership.kind === 'unknown') console.log(`registered: unconfirmed (${ownership.reason})`);
    if (ownership.kind !== 'absent') console.log(`this azito: ${ownership.own ?? 'not a release install'}`);
    return;
  }
  console.log(`service:   ${manager.kind} (${state})`);
  if (windowsHub) {
    console.log(`log:       ${windowsHub.layout.logFile}`);
    printLauncherState(windowsHub, state === 'active');
    // The definition copy outlives a task that was deleted by hand.
    if (!(await taskExists(windowsHub))) console.log('warning:   the task is not registered any more (deleted?). Run `azito service install` to register it again.');
  }
  if (manager.kind !== 'launchd') return;
  console.log(`domain:    ${domains.length === 0 ? 'not loaded' : domains.join(' + ')}`);
  if (domains.length > 1) {
    console.log('warning:   loaded into both gui and user (two copies). start / restart / reload refuse until one is booted out: run `azito service stop`, then `azito service start`.');
  }
}

/** A hub of an install without a service of its own runs in the foreground; it is not something this command can reach. */
const FOREGROUND_HINT = ' A hub started with `azito start` stops with Ctrl-C.';

function notInstalledMessage(manager: ServiceManager): string {
  return `The AZITO service is not installed (no ${manager.kind === 'launchd' ? 'LaunchAgent plist' : 'systemd unit'}). Run install.sh without --no-service.`;
}

/**
 * `azito service ...`: operate the hub's own service. The CLI wrapper install.sh puts in ~/.local/bin calls this on macOS, and
 * `azito.cmd` on Windows, so the launchd handling (user/<uid>, moving older gui/<uid> installs, #366) and the Task Scheduler
 * handling are in one place, the same one the in-app update and `azito misao` use.
 */
export async function serviceCommand(argv: string[], host: ServiceHost, context: ServiceCommandContext): Promise<void> {
  const [command, ...rest] = argv;
  const yes = command === 'install' && rest.length === 1 && rest[0] === '--yes';
  if (!isServiceCommand(command) || (rest.length > 0 && !yes)) {
    console.log(USAGE);
    if (argv.length > 0) process.exitCode = 1;
    return;
  }
  try {
    const created = createServiceManager(host, HUB_SERVICE, runCommand, resolveInstallPrefix(context.bundleRoot));
    if ('error' in created) throw created.error;
    const manager = created.manager;
    const windowsHub = manager.kind === 'taskscheduler' ? resolveWindowsHub(host, context) : undefined;
    const ownership = manager.ownership?.();
    if (command === 'own') {
      if (ownership?.kind !== 'same') process.exitCode = 1;
      return;
    }
    if (command === 'status') {
      await printStatus(manager, windowsHub, ownership);
      return;
    }
    if (command === 'install' && !windowsHub) {
      throw new Error('`azito service install` is for Windows. On Linux and macOS install.sh sets the service up.');
    }
    if (windowsHub) {
      // One at a time with the in-app update, which stops and starts the same task.
      const lock = createHubLock(windowsHub.layout.hubRoot, context.secretFileGuard, windowsHub.systemRoot);
      await underHubLock(lock, () => (command === 'install' ? installWindowsTask(manager, windowsHub, yes) : runOnWindows(command, manager, windowsHub, context)));
    } else if (ownership?.kind === 'absent') {
      throw new Error(`${notInstalledMessage(manager)}${FOREGROUND_HINT}`);
    } else {
      // The manager refuses a service that is not this install's.
      try {
        if (command === 'start') await manager.start();
        else if (command === 'stop') await manager.stop();
        else if (command === 'restart') await manager.restart();
        else await manager.reload();
      } catch (err) {
        if (err instanceof ServiceOwnershipError) throw new Error(`${err.message}${FOREGROUND_HINT}`);
        throw err;
      }
    }
    console.log(`service ${command}: done`);
    await printStatus(manager, windowsHub, ownership);
  } catch (err) {
    console.error(`azito service: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
