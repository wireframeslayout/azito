// What runs in the panes of a window, told apart by the same rules as before any start of an agent (`host/commandLine`).
import type { ProcessEntry } from '../../../shared/os/processList';
import { isBareShellCommand, programFileName } from '../../../shared/os/shellCommands';
import type { ProcessId } from '../../../shared/sessionRunner/processTree';
import { isClaudeCommand, isClaudeProcess, openedConversations, splitCommandLine } from '../host/commandLine';
import type { HarnessProcesses } from '../host/harness/HostHarness';

export interface WindowProcesses {
  claudes: ProcessId[];
  others: string[];
  otherClaude: boolean;
}

/** A pane's own shell, waiting: no script and no command of its own. */
function isIdleShell(argv: string[]): boolean {
  if (argv.length === 0) return false;
  return isBareShellCommand(programFileName(argv[0]).replace(/^-/, '')) && argv.slice(1).every((arg) => arg.startsWith('-') && arg !== '-c');
}

/** `roots` and everything started below them. */
function below(processes: ProcessEntry[], roots: ReadonlySet<number>): Set<number> {
  const tree = new Set(roots);
  for (let grown = true; grown;) {
    grown = false;
    for (const p of processes) {
      if (tree.has(p.pid) || !tree.has(p.ppid)) continue;
      tree.add(p.pid);
      grown = true;
    }
  }
  return tree;
}

/** A shell Claude Code's Bash tool runs a command in: it sources the snapshot of the user's shell first. */
const TOOL_SHELL = /shell-snapshots[\\/]/;

export interface FoundClaude {
  /** Its process, and the `claude` processes it starts itself (a wrapper and its program). */
  pids: number[];
  startMs: number | null;
  /** The conversations its command line names. */
  ids: string[];
  /** The process of the pane it runs in. */
  panePid: number;
  /** The programs of the Bash tool still running below it; never their arguments, which may hold secrets. */
  shells: string[];
}

/** Every Claude Code of the window that was not started by another one, whatever conversation it has. */
export function claudesInWindow(platform: NodeJS.Platform, processes: ProcessEntry[], panePids: number[]): { claudes: FoundClaude[]; otherClaude: boolean } {
  const byPid = new Map(processes.map((p) => [p.pid, p]));
  const argvOf = (p: ProcessEntry): string[] => splitCommandLine(platform, p.commandLine);
  const claudes: FoundClaude[] = [];
  let otherClaude = false;
  for (const panePid of panePids.filter((pid) => byPid.has(pid))) {
    const tree = [...below(processes, new Set([panePid]))].map((pid) => byPid.get(pid)!);
    const found = tree.filter((p) => isClaudeProcess(argvOf(p)));
    const inside = below(processes, new Set(found.map((p) => p.pid)));
    const top = found.filter((p) => !inside.has(p.ppid));
    // What started them, up to the pane's own process: a shell, or a shim on Windows.
    const starters = new Set<number>([panePid]);
    for (const claude of top) {
      for (let p = byPid.get(claude.ppid); p && !starters.has(p.pid); p = byPid.get(p.ppid)) starters.add(p.pid);
      const pids = [claude.pid];
      for (let i = 0; i < pids.length; i++) pids.push(...found.filter((p) => p.ppid === pids[i]).map((p) => p.pid));
      claudes.push({
        pids, startMs: claude.startMs, ids: openedConversations(argvOf(claude)), panePid,
        shells: [...below(processes, new Set([claude.pid]))].map((pid) => byPid.get(pid)!)
          .filter((p) => TOOL_SHELL.test(p.commandLine)).map((p) => programFileName(argvOf(p)[0])),
      });
    }
    otherClaude ||= tree.some((p) => !inside.has(p.pid) && !starters.has(p.pid) && isClaudeCommand(argvOf(p)));
  }
  return { claudes, otherClaude };
}

/** `panes`: the process each pane was started with; null when the mux does not tell it. */
export function windowProcesses(
  platform: NodeJS.Platform, processes: ProcessEntry[], panes: (number | null)[], conversationIds: ReadonlySet<string>,
  harness: HarnessProcesses,
): WindowProcesses {
  const byPid = new Map(processes.map((p) => [p.pid, p]));
  const argvOf = (p: ProcessEntry): string[] => splitCommandLine(platform, p.commandLine);
  const roots = new Set(panes.filter((pid): pid is number => pid !== null && byPid.has(pid)));
  const tree = below(processes, roots);
  const claudes = [...tree].map((pid) => byPid.get(pid)!).filter((p) => {
    const argv = argvOf(p);
    return harness.isProcess(argv) && harness.opensConversation(argv, conversationIds);
  });
  // What belongs to them: what they started, and what started them (a shell, or a shim on Windows).
  const theirs = new Set(claudes.map((p) => p.pid));
  for (let grown = true; grown;) {
    grown = false;
    for (const pid of tree) {
      if (theirs.has(pid) || !theirs.has(byPid.get(pid)!.ppid)) continue;
      theirs.add(pid);
      grown = true;
    }
  }
  for (const claude of claudes) {
    for (let p = byPid.get(claude.ppid); p && tree.has(p.pid); p = byPid.get(p.ppid)) theirs.add(p.pid);
  }
  const rest = [...tree].filter((pid) => !theirs.has(pid)).map((pid) => byPid.get(pid)!)
    .filter((p) => !(roots.has(p.pid) && isIdleShell(argvOf(p))));
  const names = rest.map((p) => programFileName(argvOf(p)[0] ?? '') || `process ${p.pid}`);
  const hidden = panes.filter((pid) => pid === null || !byPid.has(pid)).map(() => 'a pane that cannot be looked into');
  return {
    claudes: claudes.filter((p) => p.startMs !== null).map((p) => ({ pid: p.pid, startMs: p.startMs! })),
    others: [...names, ...hidden, ...claudes.filter((p) => p.startMs === null).map(() => `a ${harness.programName} whose start time cannot be read`)],
    otherClaude: rest.some((p) => harness.isCommand(argvOf(p))),
  };
}
