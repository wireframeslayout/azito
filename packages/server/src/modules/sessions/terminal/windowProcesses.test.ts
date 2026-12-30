// What may be ended in a CLI window: only Claude Code itself, with the conversation on its command line.
import { describe, expect, it } from 'vitest';
import type { ProcessEntry } from '../../../shared/os/processList';
import { claudeProcesses } from '../host/harness/claudeHostHarness';
import { claudesInWindow, windowProcesses } from './windowProcesses';

const ID = '11111111-2222-4333-8444-555555555555';
const process_ = (pid: number, ppid: number, commandLine: string): ProcessEntry => ({ pid, ppid, startMs: 1000 + pid, executable: null, commandLine, rssBytes: null });
const look = (...commands: string[]) => windowProcesses('linux', [process_(1, 0, '-bash'), ...commands.map((line, i) => process_(i + 2, 1, line))], [1], new Set([ID]), claudeProcesses);

describe('what may be ended', () => {
  it.each([
    `claude --resume ${ID}`,
    `/home/u/.local/share/claude/versions/2.1.358 --resume ${ID}`,
    `node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js --resume ${ID}`,
    `node --max-old-space-size=4096 --require /x/y.js /usr/local/bin/claude --session-id=${ID}`,
  ])('is %s', (line) => {
    expect(look(line)).toMatchObject({ claudes: [{ pid: 2 }], others: [] });
  });

  it.each([
    `bash -c sleep 600; claude --resume ${ID}`,
    `sh -c claude --resume ${ID}`,
    `vim /tmp/claude --resume ${ID}`,
    `node -e setInterval(()=>{},1) claude --resume ${ID}`,
    `node /x/tool.js /usr/bin/claude --resume ${ID}`,
    `node --run claude -- --resume ${ID}`,
    `node --some-new-option claude --resume ${ID}`,
    `node --eval=1 claude --resume ${ID}`,
  ])('is not %s', (line) => {
    const found = look(line);
    expect(found.claudes).toEqual([]);
    expect(found.others).toHaveLength(1);
  });
});

describe('the Claude Codes of a window', () => {
  const inWindow = (...processes: [number, number, string][]) => (
    claudesInWindow('linux', [process_(1, 0, '-bash'), ...processes.map(([pid, ppid, line]) => process_(pid, ppid, line))], [1])
  );

  it('are those not started by another one, with what their command lines name and the commands their Bash tool runs', () => {
    const shell = '/bin/bash -c source /home/u/.claude/shell-snapshots/snapshot-bash-1.sh && eval npm test';
    const found = inWindow([2, 1, `claude --resume ${ID}`], [3, 2, shell], [4, 3, 'claude -p hi'], [5, 2, 'node mcp-server.js']);

    expect(found).toEqual({ claudes: [{ pids: [2], startMs: 1002, ids: [ID], panePid: 1, shells: ['bash'] }], otherClaude: false });
  });

  it('count a wrapper and the program it starts as one, with both their pids', () => {
    const found = inWindow([2, 1, `node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js --resume ${ID}`], [3, 2, `/home/u/.local/share/claude/versions/2.1.358 --resume ${ID}`]);

    expect(found.claudes).toMatchObject([{ pids: [2, 3] }]);
  });

  it('name no conversation when typed without one, and tell of another claude that cannot be told apart', () => {
    expect(inWindow([2, 1, 'claude']).claudes).toMatchObject([{ ids: [] }]);
    expect(inWindow([2, 1, 'sh -c claude'])).toMatchObject({ claudes: [], otherClaude: true });
  });
});
