// Preparing the hub's tools for a CLI must never be why the CLI does not open.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../Session';
import { cliToolsFiles } from './cliTools';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-cli-tools-')); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const session = { id: 7 } as Session;
const grant = { mcpConfig: '{}', allowedTools: ['a'], directHost: '127.0.0.1' };

async function build(over: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; root?: string; write?: () => void; cliGrant?: () => typeof grant; elsewhere?: { without: string } }) {
  const tools = { cliGrant: vi.fn(over.cliGrant ?? (() => grant)), handedBack: vi.fn() };
  const warn = vi.fn();
  const prepare = cliToolsFiles({
    tools, root: over.root ?? root, dbGeneration: 2, warn,
    host: () => ({ platform: over.platform ?? 'linux', env: over.env ?? {} }),
    remote: async () => over.elsewhere ?? null,
    guard: { writeSecretFile: over.write ?? (() => {}) } as never,
  });
  return { tools, warn, prepared: await prepare(session) };
}

describe('the hub\'s tools for a CLI', () => {
  it('are left out, and no key is made, where the other machine cannot be given them', async () => {
    const { prepared, tools, warn } = await build({ elsewhere: { without: 'hub_unreachable' } });
    expect(prepared).toBeNull();
    expect(tools.cliGrant).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('hub_unreachable'));
  });

  it('are a config file and what may be used without asking', async () => {
    expect((await build({})).prepared).toMatchObject({ configFile: path.join(root, 'g2-7', 'cli-mcp.json'), allowedTools: ['a'] });
  });

  // Whatever the hub runs on: the line is read by the shell of the conversation's machine.
  it.each([
    ['linux', {}, { NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' }],
    ['darwin', { no_proxy: 'intra' }, { NO_PROXY: 'intra,127.0.0.1', no_proxy: 'intra,127.0.0.1' }],
    ['win32', { No_Proxy: 'intra' }, { NO_PROXY: 'intra,127.0.0.1' }],
  ] as const)('keep the hub out of a proxy by the rules of a %s machine', async (platform, env, expected) => {
    expect((await build({ platform, env })).prepared!.env).toEqual(expected);
  });

  it.each([
    ['the key cannot be made', { cliGrant: (): typeof grant => { throw new Error('no address'); } }],
    ['the file cannot be written', { write: () => { throw new Error('denied'); } }],
  ])('are left out, the key taken back and the reason logged, when %s', async (_name, over) => {
    const { prepared, tools, warn } = await build(over);
    expect(prepared).toBeNull();
    expect(tools.handedBack).toHaveBeenCalledWith(7);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/without the hub's tools.*(no address|denied)/));
  });

  it.each(['(work)', 'a&b', '100%'])('are left out on Windows where the file\'s path has %s, which cmd.exe reads again; no key is made', async (part) => {
    const { prepared, tools, warn } = await build({ platform: 'win32', root: path.join(root, part) });
    expect(prepared).toBeNull();
    expect(tools.cliGrant).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });
});
