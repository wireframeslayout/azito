// A test process killed outright runs no teardown: what it started is ended all the same.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const tsx = pathToFileURL(createRequire(__filename).resolve('tsx')).href;
const HELPER = pathToFileURL(path.join(__dirname, 'endWithThisProcess.ts')).href;
const PARENT = `
  import { spawn } from 'node:child_process';
  const { endWithThisProcess } = await import(${JSON.stringify(HELPER)});
  const child = endWithThisProcess(spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }));
  console.log(child.pid);
  setInterval(() => {}, 1000);
`;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('endWithThisProcess', () => {
  it('ends the child when the process that started it is killed', async () => {
    const parent = spawn(process.execPath, ['--import', tsx, '--input-type=module', '-e', PARENT], { stdio: ['ignore', 'pipe', 'inherit'] });
    const pid = await new Promise<number>((resolve) => parent.stdout.once('data', (chunk: Buffer) => resolve(Number(String(chunk).trim()))));
    try {
      expect(alive(pid)).toBe(true);
      parent.kill('SIGKILL');
      await expect.poll(() => alive(pid), { timeout: 20_000 }).toBe(false);
    } finally {
      parent.kill('SIGKILL');
      if (alive(pid)) process.kill(pid, 'SIGKILL');
    }
  }, 60_000);
});
