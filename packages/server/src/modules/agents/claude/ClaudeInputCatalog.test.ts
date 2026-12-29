import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CLAUDE_INITIALIZE_LINE,
  CLAUDE_INPUT_CATALOG_ARGS,
  CLAUDE_TERMINAL_SLASH_COMMANDS,
  ClaudeInputCatalog,
  claudeCandidatesFromOutput,
  parseClaudeCatalogOutput,
} from './ClaudeInputCatalog';
import {
  INPUT_CATALOG_DROP_ENV,
  INPUT_CATALOG_MAX_OUTPUT_BYTES,
  INPUT_CATALOG_TIMEOUT_MS,
  InputCatalogError,
} from '../InputCatalog';
import type { CommandSpec, CommandResult } from '../../../shared/exec/commandSpec';
import {
  CommandOutputLimitError,
  CommandSpawnError,
  CommandTimeoutError,
} from '../../../shared/exec/commandSpec';
import { runCommandSpec, runHostOf } from '../../../shared/exec/runCommandSpec';
import type { TransportFactory } from '../../servers/transport/TransportFactory';
import type { IServerTransport } from '../../servers/transport/ServerTransport';
import type { ServerConfig } from '../../servers/Server';
import { AgentHostOutdatedError, AgentRunOutdatedError } from '../../servers/transport/agentHostProtocol';
import { AgentUnreachableError } from '../../servers/transport/AgentUnreachableError';
import type { InputCatalogTarget } from '../InputCatalog';

const fixture = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'fixtures/inputCatalogResponse.json'), 'utf-8')) as unknown[];
const fixtureStdout = `${fixture.map((line) => JSON.stringify(line)).join('\n')}\n`;
const fixturePath = path.resolve(__dirname, 'fixtures/inputCatalogResponse.json');

const server = { name: 'local', type: 'local' } as ServerConfig;
const target = (overrides: Partial<InputCatalogTarget> = {}): InputCatalogTarget => ({
  server,
  cwd: '/work/project',
  configDir: null,
  surface: 'window',
  ...overrides,
});

function catalogWith(run: IServerTransport['run']): ClaudeInputCatalog {
  return new ClaudeInputCatalog({
    transportFactory: { getTransport: () => ({ run }) } as unknown as TransportFactory,
  });
}

describe('claudeCandidatesFromOutput', () => {
  it("maps commands and agents, drops internal names, and keeps a window's terminal slash commands", () => {
    const candidates = claudeCandidatesFromOutput(fixtureStdout, 'window');
    expect(candidates.find((c) => c.name === 'review')).toEqual({
      trigger: '/',
      kind: 'command',
      name: 'review',
      insert: '/review ',
      description: 'Review the current change',
      argumentHint: '[path]',
      aliases: ['rv'],
      source: 'user',
    });
    expect(candidates.find((c) => c.name === 'doctor')).toMatchObject({ trigger: '/', kind: 'command', source: 'builtin' });
    expect(candidates.find((c) => c.name === 'color')?.source).toBe('builtin');
    expect(candidates.find((c) => c.name === 'vercel:deploy')?.source).toBe('plugin');
    expect(candidates.find((c) => c.name === 'synced-command')).not.toHaveProperty('source');
    expect(candidates.find((c) => c.name === 'researcher')).toEqual({
      trigger: '@',
      kind: 'agent',
      name: 'researcher',
      insert: '@agent-researcher ',
      description: 'Looks things up',
    });
    expect(candidates.some((c) => c.name === '__remote-workflow')).toBe(false);
  });

  it('hides terminal-only slash commands in a headless chat', () => {
    const chat = claudeCandidatesFromOutput(fixtureStdout, 'chat');
    expect(chat.some((c) => c.name === 'doctor')).toBe(false);
    expect(chat.some((c) => c.name === 'color')).toBe(false);
    expect(chat.some((c) => c.name === 'review')).toBe(true);
  });

  it('falls back to the verified terminal-only list when the response does not mark them', () => {
    const output = `${JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: 'azito-input-candidates-initialize',
        response: {
          commands: [...CLAUDE_TERMINAL_SLASH_COMMANDS, 'review'].map((name) => ({ name })),
        },
      },
    })}\n`;
    expect(claudeCandidatesFromOutput(output, 'chat').map((c) => c.name)).toEqual(['review']);
    expect(claudeCandidatesFromOutput(output, 'window').map((c) => c.name)).toEqual([...CLAUDE_TERMINAL_SLASH_COMMANDS, 'review']);
  });

  it('prefers the terminal list from the initialize response over the init event and the fixed list', () => {
    const output = [
      JSON.stringify({ type: 'system', subtype: 'init', terminal_slash_commands: ['alpha', 'doctor'] }),
      JSON.stringify({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: 'azito-input-candidates-initialize',
          response: {
            commands: ['alpha', 'beta', 'doctor'].map((name) => ({ name })),
            terminal_slash_commands: ['beta'],
          },
        },
      }),
    ].join('\n');
    expect(claudeCandidatesFromOutput(output, 'chat').map((c) => c.name)).toEqual(['alpha', 'doctor']);
  });

  it('uses the init event marker when the initialize response has none, before the fixed list', () => {
    const output = [
      JSON.stringify({ type: 'system', subtype: 'init', terminal_slash_commands: ['alpha'] }),
      JSON.stringify({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: 'azito-input-candidates-initialize',
          response: { commands: ['alpha', 'doctor'].map((name) => ({ name })) },
        },
      }),
    ].join('\n');
    expect(claudeCandidatesFromOutput(output, 'chat').map((c) => c.name)).toEqual(['doctor']);
  });

  it('never keeps unknown fields such as account information', () => {
    const output = JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: 'x',
        response: {
          account: { email: 'secret@example.com', organization: 'org-secret' },
          commands: [{ name: 'review', account: 'secret@example.com' }],
        },
      },
    });
    const parsed = parseClaudeCatalogOutput(output);
    expect(JSON.stringify(parsed)).not.toContain('secret');
    const candidates = claudeCandidatesFromOutput(output, 'window');
    expect(JSON.stringify(candidates)).not.toContain('secret');
    expect(candidates).toEqual([{ trigger: '/', kind: 'command', name: 'review', insert: '/review ' }]);
  });

  it('reports malformed responses without echoing their content', () => {
    for (const stdout of ['not-json-secret-account', '[]', '', '{"type":"control_response","response":{"subtype":"error","error":"secret"}}', '{"type":"control_response","response":{"subtype":"success","response":{"commands":"nope"}}}']) {
      const err = parseLineError(stdout);
      expect(err).toBeInstanceOf(InputCatalogError);
      expect((err as InputCatalogError).reason).toBe('invalid_response');
      expect((err as InputCatalogError).message).not.toContain('secret');
    }
  });
});

function parseLineError(stdout: string): unknown {
  try {
    parseClaudeCatalogOutput(stdout);
    return null;
  } catch (err) {
    return err;
  }
}

describe('ClaudeInputCatalog.list', () => {
  it('runs claude with the initialize request, the target folder and config folder', async () => {
    let captured: CommandSpec | undefined;
    const catalog = catalogWith(async (spec) => {
      captured = spec;
      return { exitCode: 0, signal: null, stdout: fixtureStdout, stderr: '' };
    });
    const result = await catalog.list(target({ configDir: '/home/u/.claude-work' }));
    expect(catalog.appendsFileCommands).toBe(false);
    expect(captured).toMatchObject({
      file: 'claude',
      args: [...CLAUDE_INPUT_CATALOG_ARGS],
      cwd: '/work/project',
      dropEnv: [...INPUT_CATALOG_DROP_ENV],
      env: { CLAUDE_CONFIG_DIR: '/home/u/.claude-work' },
      stdin: CLAUDE_INITIALIZE_LINE,
      timeoutMs: INPUT_CATALOG_TIMEOUT_MS,
      maxOutputBytes: INPUT_CATALOG_MAX_OUTPUT_BYTES,
    });
    expect(captured).not.toHaveProperty('closeStdinWhen');
    expect(result.some((c) => c.name === 'review')).toBe(true);
  });

  it('sets no config folder when the target has none', async () => {
    let captured: CommandSpec | undefined;
    const catalog = catalogWith(async (spec) => {
      captured = spec;
      return { exitCode: 0, signal: null, stdout: fixtureStdout, stderr: '' };
    });
    await catalog.list(target());
    expect(captured).not.toHaveProperty('env');
  });

  it('works when the program reads the initialize line and then sees stdin closed', async () => {
    const script = `
      const fs = require('node:fs');
      let input = '';
      process.stdin.setEncoding('utf-8');
      process.stdin.on('data', (chunk) => { input += chunk; });
      process.stdin.on('end', () => {
        const line = JSON.parse(input.trim());
        if (line.request?.subtype !== 'initialize') process.exit(9);
        const events = JSON.parse(fs.readFileSync(process.argv[1], 'utf-8'));
        const nl = String.fromCharCode(10);
        process.stdout.write(events.map((event) => JSON.stringify(event)).join(nl) + nl);
      });
    `;
    const catalog = new ClaudeInputCatalog({
      transportFactory: {
        getTransport: () => ({
          run: (spec: CommandSpec): Promise<CommandResult> => runCommandSpec(
            { ...spec, file: process.execPath, args: ['-e', script, fixturePath, ...spec.args] },
            { ...runHostOf({ platform: process.platform, systemRoot: process.env.SystemRoot }), killGraceMs: 150 },
          ),
        }),
      } as unknown as TransportFactory,
    });
    const candidates = await catalog.list(target({ cwd: os.tmpdir() }));
    expect(candidates.some((c) => c.name === 'review')).toBe(true);
  });

  it('reports a non-zero exit as exit_code without keeping the output', async () => {
    const catalog = catalogWith(async () => ({ exitCode: 3, signal: null, stdout: 'secret-account', stderr: 'secret-error' }));
    const err = await catalog.list(target()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InputCatalogError);
    expect((err as InputCatalogError).reason).toBe('exit_code');
    expect((err as InputCatalogError).message).not.toContain('secret');
  });

  it.each([
    ['timeout', new CommandTimeoutError(5, '', ''), 'timeout'],
    ['output_limit', new CommandOutputLimitError(5, '', ''), 'output_limit'],
    ['spawn_failed', new CommandSpawnError('ENOENT', 'nope'), 'spawn_failed'],
    ['agent_outdated (run feature)', new AgentRunOutdatedError('srv', 'closeStdinWhen'), 'agent_outdated'],
    ['agent_outdated (host)', new AgentHostOutdatedError('srv'), 'agent_outdated'],
    ['unreachable', new AgentUnreachableError('srv', 'refused'), 'unreachable'],
    ['anything else', new Error('secret exploded'), 'failed'],
  ])('maps %s to its reason', async (_label, error, reason) => {
    const catalog = catalogWith(async () => { throw error; });
    const err = await catalog.list(target()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InputCatalogError);
    expect((err as InputCatalogError).reason).toBe(reason);
    expect((err as InputCatalogError).message).not.toContain('secret');
  });
});
