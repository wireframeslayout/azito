import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CodexInputCatalog, codexCandidatesFromOutput, parseCodexCatalogOutput } from './CodexInputCatalog';
import { INPUT_CATALOG_DROP_ENV, INPUT_CATALOG_MAX_OUTPUT_BYTES, INPUT_CATALOG_TIMEOUT_MS, InputCatalogError } from '../InputCatalog';
import type { CommandResult, CommandSpec } from '../../../shared/exec/commandSpec';
import { CommandSpawnError } from '../../../shared/exec/commandSpec';
import { runCommandSpec, runHostOf } from '../../../shared/exec/runCommandSpec';
import type { TransportFactory } from '../../servers/transport/TransportFactory';
import type { IServerTransport } from '../../servers/transport/ServerTransport';
import type { ServerConfig } from '../../servers/Server';
import type { InputCatalogTarget } from '../InputCatalog';

const REQUEST_ID = 'azito-skills-test-request';
const fixtureLines = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'fixtures/skillsListResponse.json'), 'utf-8')) as unknown[];
const fixtureStdout = `${fixtureLines.map((line) => JSON.stringify(line).replaceAll('{{requestId}}', REQUEST_ID)).join('\n')}\n`;

const server = { name: 'local', type: 'local' } as ServerConfig;
const target = (overrides: Partial<InputCatalogTarget> = {}): InputCatalogTarget => ({
  server,
  cwd: '/work/project',
  configDir: null,
  surface: 'window',
  ...overrides,
});

function catalogWith(run: IServerTransport['run']): CodexInputCatalog {
  return new CodexInputCatalog({
    transportFactory: { getTransport: () => ({ run }) } as unknown as TransportFactory,
  });
}

function errorOf(stdout: string): unknown {
  try {
    parseCodexCatalogOutput(stdout, REQUEST_ID);
    return null;
  } catch (err) {
    return err;
  }
}

describe('codexCandidatesFromOutput', () => {
  it('lists enabled skills as $ candidates and skips disabled and internal ones', () => {
    expect(codexCandidatesFromOutput(fixtureStdout, REQUEST_ID)).toEqual([
      { trigger: '$', kind: 'skill', name: 'deploy', insert: '$deploy ', description: 'Deploy the service' },
      { trigger: '$', kind: 'skill', name: 'review-pr', insert: '$review-pr ', description: 'Review a pull request' },
      { trigger: '$', kind: 'skill', name: 'yomiyasu:yomiyasu', insert: '$yomiyasu:yomiyasu ', description: 'A plugin skill', source: 'plugin' },
    ]);
  });

  it('selects the result by request id, ignoring notifications and other responses', () => {
    const result = parseCodexCatalogOutput(fixtureStdout, REQUEST_ID);
    expect(result.data).toHaveLength(1);
    expect(result.data[0].cwd).toBe('/work/project');
  });

  it('never keeps unknown fields of a skill', () => {
    const output = JSON.stringify({
      id: REQUEST_ID,
      result: { data: [{ cwd: '/x', skills: [{ name: 'deploy', account: 'secret@example.com' }] }] },
    });
    const candidates = codexCandidatesFromOutput(output, REQUEST_ID);
    expect(JSON.stringify(candidates)).not.toContain('secret');
    expect(candidates).toEqual([{ trigger: '$', kind: 'skill', name: 'deploy', insert: '$deploy ' }]);
  });

  it('reports an error response, malformed JSON, a wrong shape or a missing result as invalid_response without echo', () => {
    const cases = [
      `${JSON.stringify({ id: REQUEST_ID, error: { message: 'secret-error' } })}\n`,
      'not json secret-line\n',
      `${JSON.stringify({ id: REQUEST_ID, result: { data: 'secret-shape' } })}\n`,
      `${JSON.stringify({ id: 'another', result: { data: [] } })}\n`,
      '[]\n',
      '',
    ];
    for (const stdout of cases) {
      const err = errorOf(stdout);
      expect(err).toBeInstanceOf(InputCatalogError);
      expect((err as InputCatalogError).reason).toBe('invalid_response');
      expect((err as InputCatalogError).message).not.toContain('secret');
    }
  });
});

describe('CodexInputCatalog.list', () => {
  it('asks app-server over JSON-RPC and closes stdin when the skills/list answer appears', async () => {
    let captured: CommandSpec | undefined;
    const catalog = catalogWith(async (spec) => {
      captured = spec;
      const requestId = spec.closeStdinWhen?.stdoutIncludes ?? '';
      return {
        exitCode: 0,
        signal: null,
        stdout: `${fixtureLines.map((line) => JSON.stringify(line).replaceAll('{{requestId}}', requestId)).join('\n')}\n`,
        stderr: '',
      };
    });
    const result = await catalog.list(target());
    expect(catalog.appendsFileCommands).toBe(true);
    expect(captured).toMatchObject({
      file: 'codex',
      args: ['app-server'],
      cwd: '/work/project',
      dropEnv: [...INPUT_CATALOG_DROP_ENV],
      timeoutMs: INPUT_CATALOG_TIMEOUT_MS,
      maxOutputBytes: INPUT_CATALOG_MAX_OUTPUT_BYTES,
    });
    expect(captured).not.toHaveProperty('env');
    const lines = (captured?.stdin ?? '').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toEqual([
      { id: 1, method: 'initialize', params: { clientInfo: { name: 'azito', version: '0.1.0' } } },
      { method: 'initialized' },
      { id: captured?.closeStdinWhen?.stdoutIncludes, method: 'skills/list', params: { cwds: ['/work/project'] } },
    ]);
    expect(typeof captured?.closeStdinWhen?.stdoutIncludes).toBe('string');
    expect(result.map((c) => c.name)).toEqual(['deploy', 'review-pr', 'yomiyasu:yomiyasu']);
  });

  it('keeps the input open until the answer, so a server that ends on an early EOF still answers', async () => {
    // Mimics codex: it answers initialize, and if stdin closes before skills/list is processed it exits 0 without it.
    const script = `
      let input = '';
      let answered = false;
      const respond = () => {
        if (answered) return;
        answered = true;
        const lines = input.trim().split('\\n').map((line) => JSON.parse(line));
        const init = lines.find((line) => line.method === 'initialize');
        const skills = lines.find((line) => line.method === 'skills/list');
        const out = [{ id: init.id, result: {} }];
        if (!skills) { process.stdout.write(out.map((line) => JSON.stringify(line)).join('\\n') + '\\n'); return; }
        out.push({
          id: skills.id,
          result: { data: [{ cwd: '/work/project', skills: [{ name: 'deploy', description: 'd', enabled: true }] }] },
        });
        process.stdout.write(out.map((line) => JSON.stringify(line)).join('\\n') + '\\n');
      };
      let endTimer;
      process.stdin.setEncoding('utf-8');
      process.stdin.on('data', (chunk) => {
        input += chunk;
        clearTimeout(endTimer);
        endTimer = setTimeout(respond, 40);
      });
      process.stdin.on('end', () => {
        clearTimeout(endTimer);
        respond();
        process.exit(0);
      });
    `;
    const factory = {
      getTransport: () => ({
        run: (spec: CommandSpec): Promise<CommandResult> => runCommandSpec(
          { ...spec, file: process.execPath, args: ['-e', script, ...spec.args] },
          { ...runHostOf({ platform: process.platform, systemRoot: process.env.SystemRoot }), killGraceMs: 150 },
        ),
      }),
    } as unknown as TransportFactory;
    const candidates = await new CodexInputCatalog({ transportFactory: factory }).list(target({ cwd: os.tmpdir() }));
    expect(candidates).toEqual([{ trigger: '$', kind: 'skill', name: 'deploy', insert: '$deploy ', description: 'd' }]);
  });

  it('reports a non-zero exit as exit_code without keeping the output', async () => {
    const catalog = catalogWith(async () => ({ exitCode: 2, signal: null, stdout: 'secret-account', stderr: 'secret-err' }));
    const err = await catalog.list(target()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InputCatalogError);
    expect((err as InputCatalogError).reason).toBe('exit_code');
    expect((err as InputCatalogError).message).not.toContain('secret');
  });

  it('maps a spawn failure to spawn_failed', async () => {
    const catalog = catalogWith(async () => { throw new CommandSpawnError('ENOENT', 'missing'); });
    const err = await catalog.list(target()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InputCatalogError);
    expect((err as InputCatalogError).reason).toBe('spawn_failed');
  });
});
