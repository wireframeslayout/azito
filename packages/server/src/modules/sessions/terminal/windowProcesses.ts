// What runs in the panes of a window, told apart by the same rules as before any start of an agent (`host/commandLine`).
import type { ProcessEntry } from '../../../shared/os/processList';
import { isBareShellCommand, programFileName } from '../../../shared/os/shellCommands';
import type { ProcessId } from '../../../shared/sessionRunner/processTree';
import { isClaudeCommand, isClaudeProcess, opensConversation, splitCommandLine } from '../host/commandLine';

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

/** `panes`: the process each pane was started with; null when the mux does not tell it. */
export function windowProcesses(
  platform: NodeJS.Platform, processes: ProcessEntry[], panes: (number | null)[], conversationIds: ReadonlySet<string>,
): WindowProcesses {
  const byPid = new Map(processes.map((p) => [p.pid, p]));
  const argvOf = (p: ProcessEntry): string[] => splitCommandLine(platform, p.commandLine);
  const roots = new Set(panes.filter((pid): pid is number => pid !== null && byPid.has(pid)));
  const tree = new Set(roots);
  for (let grown = true; grown;) {
    grown = false;
    for (const p of processes) {
      if (tree.has(p.pid) || !tree.has(p.ppid)) continue;
      tree.add(p.pid);
      grown = true;
    }
  }
  const claudes = [...tree].map((pid) => byPid.get(pid)!).filter((p) => {
    const argv = argvOf(p);
    return isClaudeProcess(argv) && opensConversation(argv, conversationIds);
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
    others: [...names, ...hidden, ...claudes.filter((p) => p.startMs === null).map(() => 'a claude whose start time cannot be read')],
    otherClaude: rest.some((p) => isClaudeCommand(argvOf(p))),
  };
}
