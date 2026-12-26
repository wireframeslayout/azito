// What a test starts (an agent, a misao daemon) must not outlive the test process, also when that one is killed before its
// teardown runs (a time limit, Ctrl-C). Nothing tells a child that its parent was killed, so a watcher holds a pipe from
// this process and ends them when the pipe closes.
import { spawn, type ChildProcess } from 'node:child_process';

const WATCH = `
const pids = new Set();
let text = '';
process.stdin.on('data', (chunk) => {
  const lines = (text + chunk).split('\\n');
  text = lines.pop();
  for (const line of lines) if (line[0] === '-') pids.delete(Number(line.slice(1))); else pids.add(Number(line));
});
process.stdin.on('end', () => { for (const pid of pids) try { process.kill(pid, 'SIGKILL'); } catch {} });
`;

let watcher: ChildProcess | null = null;

function tell(line: string): void {
  if (!watcher) {
    // Detached: a signal to the test's process group (a time limit) is not to end the watcher too.
    watcher = spawn(process.execPath, ['-e', WATCH], { stdio: ['pipe', 'ignore', 'ignore'], detached: true, windowsHide: true });
    watcher.unref();
    (watcher.stdin as unknown as { unref(): void }).unref();
  }
  watcher.stdin!.write(`${line}\n`);
}

/**
 * The child, ended when this process is. It must be the program itself, not a launcher (`tsx` of the command line starts
 * another node, which a kill of the launcher leaves running).
 */
export function endWithThisProcess(child: ChildProcess): ChildProcess {
  const { pid } = child;
  if (pid !== undefined) {
    tell(String(pid));
    // Its number may be another process's afterwards.
    child.once('exit', () => tell(`-${pid}`));
  }
  return child;
}
