import { readFile } from 'node:fs/promises';
import { startedBeforeParent, type ProcessEntry } from '../../shared/os/processList';

/** Subcommands that are not a conversation in a terminal. A window's Codex is started without one, or with `resume` / `fork`. */
const NOT_A_CONVERSATION: ReadonlySet<string> = new Set([
  'agents', 'exec', 'e', 'review', 'login', 'logout', 'mcp', 'mcp-server', 'plugin', 'app-server', 'remote-control', 'completion',
  'update', 'doctor', 'sandbox', 'debug', 'apply', 'a', 'queue', 'archive', 'unarchive', 'delete', 'migrate-rollouts',
  'migrate-nfs-db', 'cloud', 'exec-server', 'features', 'help',
]);

/** Options written before a subcommand that take the next argument as their value. */
const TAKES_VALUE: ReadonlySet<string> = new Set([
  '-c', '--config', '--enable', '--disable', '--remote', '--remote-auth-token-env', '-i', '--image', '-m', '--model',
  '--local-provider', '-p', '--profile', '-s', '--sandbox', '-a', '--ask-for-approval', '-C', '--cd', '--add-dir',
]);

/** `window`: Codex with a conversation in its terminal. `other`: another Codex command (`exec`, `app-server`, …). */
export type CodexRole = 'window' | 'other';

export type ProcessArguments =
  | { kind: 'ok'; argv: string[] }
  | { kind: 'gone' }
  | { kind: 'unverified' };

/** Empty for a name a process gave itself (npm shows as the one argument `npm exec @openai/codex`): that is not a program's path. */
function baseName(argument: string | undefined): string {
  return argument === undefined || /^\S+ exec /.test(argument) ? '' : argument.slice(argument.lastIndexOf('/') + 1);
}

function isNode(argv: readonly string[]): boolean {
  return ['node', 'nodejs'].includes(baseName(argv[0]));
}

/**
 * What a process is by its own arguments: only the program itself counts (`codex`, or Node.js running Codex's npm entry, which
 * shows as `node …/bin/codex` through the installed link), never the word in the arguments of a shell, an editor or AZITO's
 * supervisor. Null for any other program.
 */
export function codexRole(argv: readonly string[]): CodexRole | null {
  let next: number;
  if (baseName(argv[0]) === 'codex') next = 1;
  else if (isNode(argv) && ['codex', 'codex.js'].includes(baseName(argv[1]))) next = 2;
  else return null;
  for (; next < argv.length; next++) {
    const argument = argv[next];
    if (argument === '--') return 'window';
    if (!argument.startsWith('-')) return NOT_A_CONVERSATION.has(argument) ? 'other' : 'window';
    if (TAKES_VALUE.has(argument)) next++;
  }
  return 'window';
}

/** The arguments of a process as it was given them (`/proc/<pid>/cmdline`): `ps` joins them, and a prompt reads like options there. */
export async function readProcArguments(pid: number): Promise<ProcessArguments> {
  try {
    const argv = (await readFile(`/proc/${pid}/cmdline`, 'utf-8')).split('\0');
    argv.pop();
    return { kind: 'ok', argv };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ESRCH' ? { kind: 'gone' } : { kind: 'unverified' };
  }
}

export type WindowCodex =
  | { kind: 'found'; pids: number[] }
  | { kind: 'none' }
  | { kind: 'unverified' };

function childrenOf(entries: readonly ProcessEntry[]): Map<number, number[]> {
  const startByPid = new Map(entries.map((entry) => [entry.pid, entry.startMs] as const));
  const children = new Map<number, number[]>();
  for (const entry of entries) {
    if (startedBeforeParent(entry, startByPid)) continue;
    const siblings = children.get(entry.ppid);
    if (siblings) siblings.push(entry.pid);
    else children.set(entry.ppid, [entry.pid]);
  }
  return children;
}

/**
 * The Codex a pane is running: the first one with a conversation, looking down from the pane level by level. Nothing below a
 * Codex is looked at (what its conversation starts is not the window's), except the program Codex's npm entry starts at once,
 * which is the same Codex. Only other Codex commands there: `unverified`, as no conversation can be named.
 */
export async function findWindowCodex(
  entries: readonly ProcessEntry[],
  panePid: number,
  readArguments: (pid: number) => Promise<ProcessArguments>,
): Promise<WindowCodex> {
  const children = childrenOf(entries);
  const seen = new Set([panePid]);
  const queue = [panePid];
  let sawOther = false;
  for (let index = 0; index < queue.length; index++) {
    const pid = queue[index];
    const process = await readArguments(pid);
    if (process.kind === 'unverified') return { kind: 'unverified' };
    const role = process.kind === 'ok' ? codexRole(process.argv) : null;
    if (role === 'other') {
      sawOther = true;
      continue;
    }
    if (role === 'window') {
      const pids = [pid];
      if (process.kind === 'ok' && isNode(process.argv)) {
        for (const child of children.get(pid) ?? []) {
          const body = await readArguments(child);
          if (body.kind === 'unverified') return { kind: 'unverified' };
          if (body.kind === 'ok' && codexRole(body.argv) === 'window') pids.push(child);
        }
      }
      return { kind: 'found', pids };
    }
    for (const child of children.get(pid) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      queue.push(child);
    }
  }
  return sawOther ? { kind: 'unverified' } : { kind: 'none' };
}
