import type { ChildProcess } from 'node:child_process';

/** Gives a command its input. One that ends without reading it (a refusal, say) breaks the pipe: that is its answer, not a failure. */
export function giveStdin(child: ChildProcess, input: string): void {
  child.stdin!.on('error', (err: NodeJS.ErrnoException) => {
    // `EOF` is what Windows calls it.
    if (err.code !== 'EPIPE' && err.code !== 'EOF') throw err;
  });
  child.stdin!.end(input);
}
