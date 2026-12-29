// Both session hooks say whether their `claude` was started by another one; they are given the same process trees.
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isClaudeProcess, splitCommandLine } from '../../sessions/host/commandLine';

const HOOKS = path.resolve(__dirname, '..', '..', '..', '..', '..', '..', 'harness', 'hooks');
const HOOK_SHELL = 'sh -c bash /h/.azito/harness/hooks/azito-session.sh';
const TOOL_SHELL = '/bin/bash -c source /h/.claude/shell-snapshots/s.sh && eval claude -p hi';
const NPM = '/usr/lib/node_modules/@anthropic-ai/claude-code';

/** From the hook's parent upward. */
const SAMPLES: [string, boolean, string[]][] = [
  ['one claude', false, [HOOK_SHELL, 'claude --resume x', '-bash']],
  ['a shell that only mentions claude', false, ['sh -c bash /h/azito-session.sh # claude', 'claude', '-bash']],
  ['a wrapper that starts the program as its child', false, [HOOK_SHELL, '/h/.local/share/claude/versions/2.1.358 --resume x', `node ${NPM}/cli-wrapper.cjs --resume x`, '-bash']],
  ['claude -p from the Bash tool', true, [HOOK_SHELL, 'claude -p hi', TOOL_SHELL, 'claude', '-bash']],
  ['node with options before the script', true, [HOOK_SHELL, `node --enable-source-maps ${NPM}/cli.js -p hi`, TOOL_SHELL, `node --max-old-space-size=4096 ${NPM}/cli.js`, '-bash']],
  ['bun with a module required first', true, [HOOK_SHELL, `/usr/bin/bun -r /h/x.js ${NPM}/cli.js -p hi`, TOOL_SHELL, 'claude', '-bash']],
  ['a script run by node that is not claude', false, [HOOK_SHELL, 'claude', 'node /h/tool/claude-runner.js', '-bash']],
];

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-nested-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** In every sample the first claude above the hook is its parent's parent. */
const FIRST_CLAUDE = 900_001;

/** `pid ppid command`, the first one being `parent`. */
const table = (commands: string[], parent: number): string => commands
  .map((command, i) => `${i === 0 ? parent : 900_000 + i} ${i === commands.length - 1 ? 1 : 900_001 + i} ${command}`).join('\n') + '\n';

/** Runs the shell hook with a `ps` that lists the table, and a `curl` that keeps what would be sent. */
async function shellHookBody(commands: string[]): Promise<Record<string, unknown>> {
  const sent = path.join(dir, 'sent.json');
  fs.writeFileSync(path.join(dir, 'table'), table(commands, process.pid));
  fs.writeFileSync(path.join(dir, 'ps'), `#!/bin/sh\ncat '${dir}/table'\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'curl'), `#!/bin/sh\nwhile [ $# -gt 0 ]; do if [ "$1" = -d ]; then printf '%s' "$2" > '${sent}.tmp'; mv '${sent}.tmp' '${sent}'; fi; shift; done\ncat >/dev/null\n`, { mode: 0o755 });
  const child = spawn('bash', [path.join(HOOKS, 'azito-session.sh')], {
    env: {
      PATH: `${dir}${path.delimiter}${process.env.PATH}`, HOME: dir, AZITO_URL: 'http://127.0.0.1:1', AZITO_WEBHOOK_TOKEN: 't',
      AZITO_SERVER_NAME: 'local', MISAO_PANE_ID: 'p_0123456789ABCDEFGHJKMNPQRS',
    },
    stdio: ['pipe', 'ignore', 'inherit'],
  });
  child.stdin.end(JSON.stringify({ session_id: '11111111-1111-4111-8111-111111111111' }));
  await new Promise((resolve) => child.on('close', resolve));
  const deadline = Date.now() + 10_000;
  while (!fs.existsSync(sent) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
  return JSON.parse(fs.readFileSync(sent, 'utf8')) as Record<string, unknown>;
}

describe('whether the claude of a hook was started by another one', () => {
  it.each(SAMPLES)('the Node hook: %s', async (_name, nested, commands) => {
    const { claudeAbove } = await import(pathToFileURL(path.join(HOOKS, 'azito-hook.mjs')).href) as {
      claudeAbove(platform: string, parent: number, list: () => Promise<string>): Promise<{ pid: number | null; nested: boolean }>;
    };

    expect(await claudeAbove('linux', 30, async () => table(commands, 30))).toEqual({ pid: FIRST_CLAUDE, nested });
  });

  it.skipIf(process.platform === 'win32').each(SAMPLES)('the shell hook: %s', async (_name, nested, commands) => {
    const body = await shellHookBody(commands);

    expect({ pid: body.claudePid, nested: body.claudeNested ?? false }).toEqual({ pid: FIRST_CLAUDE, nested });
  });

  it('is told with the hub\'s own idea of what claude is', () => {
    const claudes = SAMPLES.flatMap(([, , commands]) => commands).filter((command) => isClaudeProcess(splitCommandLine('linux', command)));

    expect(new Set(claudes.map((command) => command.split(' ')[0].split('/').pop()))).toEqual(new Set(['claude', '2.1.358', 'node', 'bun']));
  });
});
