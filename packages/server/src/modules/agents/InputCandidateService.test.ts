import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentRegistry } from './registry';
import type { IAgentProvider } from './AgentProvider';
import {
  INPUT_CATALOG_FAILURE_TTL_MS,
  INPUT_CATALOG_MAX_ENTRIES,
  INPUT_CATALOG_REFRESH_COOLDOWN_MS,
  INPUT_CATALOG_SUCCESS_TTL_MS,
  InputCandidateService,
} from './InputCandidateService';
import { InputCatalogError, type IInputCatalog, type InputCandidate, type InputCatalogOverlay, type InputCatalogTarget } from './InputCatalog';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { ServerConfig } from '../servers/Server';

const server = { name: 'local', type: 'local' } as ServerConfig;
const target = (overrides: Partial<InputCatalogTarget> = {}): InputCatalogTarget => ({
  server,
  cwd: '/work/project',
  configDir: null,
  surface: 'chat',
  ...overrides,
});

function fakeCatalog(overrides: Partial<IInputCatalog> = {}): IInputCatalog & { calls: InputCatalogTarget[]; list: ReturnType<typeof vi.fn> } {
  const calls: InputCatalogTarget[] = [];
  const list = vi.fn(async (t: InputCatalogTarget): Promise<InputCandidate[]> => {
    calls.push(t);
    return [{ trigger: '/', kind: 'command', name: 'review', insert: '/review ', description: 'from harness' }];
  });
  return { appendsFileCommands: false, list, calls, ...overrides } as never;
}

function serviceWith(
  catalog: IInputCatalog | null,
  options: { overlays?: (harness: string) => readonly InputCatalogOverlay[]; now?: () => number } = {},
) {
  const registry = new AgentRegistry();
  const createInputCatalog = vi.fn((_deps: unknown) => {
    if (catalog === null) throw new Error('should not be called');
    return catalog;
  });
  if (catalog !== null) {
    registry.register({
      definition: { type: 'claude', label: 'Claude', kind: 'cli', launchable: true, contexts: ['worker'], models: [], headlessCommand: null },
      buildLaunch: () => null,
      buildHeadlessCommand: () => null,
      createSessionStrategy: () => null,
      createInputCatalog,
    } as IAgentProvider);
  }
  const service = new InputCandidateService({
    registry,
    transportFactory: {} as TransportFactory,
    overlaysFor: options.overlays ?? (() => [{ name: 'commit', description: 'Commit changes' }]),
    ...(options.now ? { now: options.now } : {}),
  });
  return { service, createInputCatalog };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('InputCandidateService.list: cache', () => {
  it('caches a success for five minutes and calls the harness once', async () => {
    let now = 1_000_000;
    const catalog = fakeCatalog();
    const { service, createInputCatalog } = serviceWith(catalog, { now: () => now });
    expect(await service.list('claude', target())).toEqual({
      state: 'ready',
      candidates: [
        { trigger: '/', kind: 'command', name: 'review', insert: '/review ', description: 'from harness' },
      ],
    });
    expect(catalog.list).toHaveBeenCalledTimes(1);
    expect(createInputCatalog).toHaveBeenCalledTimes(1);
    now += INPUT_CATALOG_SUCCESS_TTL_MS - 1;
    await service.list('claude', target());
    expect(catalog.list).toHaveBeenCalledTimes(1);
    expect(createInputCatalog).toHaveBeenCalledTimes(1);
    now += 1;
    await service.list('claude', target());
    expect(catalog.list).toHaveBeenCalledTimes(2);
    expect(createInputCatalog).toHaveBeenCalledTimes(1);
  });

  it('caches a failure for thirty seconds and keeps the reason', async () => {
    let now = 0;
    const list = vi.fn(async (): Promise<InputCandidate[]> => { throw new InputCatalogError('timeout', 'late'); });
    const catalog = fakeCatalog({ list });
    const { service } = serviceWith(catalog, {
      now: () => now,
      overlays: () => [{ name: 'commit', description: 'Commit changes' }],
    });
    expect(await service.list('claude', target())).toEqual({
      state: 'unavailable',
      reason: 'timeout',
      candidates: [{ trigger: '/', kind: 'command', name: 'commit', insert: '/commit ', description: 'Commit changes' }],
    });
    now += INPUT_CATALOG_FAILURE_TTL_MS - 1;
    await service.list('claude', target());
    expect(list).toHaveBeenCalledTimes(1);
    now += 1;
    await service.list('claude', target());
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('applies the current definition overlay to a cached harness answer', async () => {
    let overlays: InputCatalogOverlay[] = [{ name: 'review', description: 'first' }];
    const { service } = serviceWith(fakeCatalog(), { overlays: () => overlays });
    expect((await service.list('claude', target())).candidates[0].description).toBe('first');
    overlays = [{ name: 'review', description: 'second' }];
    expect((await service.list('claude', target())).candidates[0].description).toBe('second');
  });

  it('does not add a definition command to a harness that lists its own / commands (Claude)', async () => {
    const catalog = fakeCatalog({ appendsFileCommands: false });
    const { service } = serviceWith(catalog);
    const result = await service.list('claude', target());
    expect(result.candidates.map((c) => c.name)).toEqual(['review']);
  });

  it('adds the definition commands to a harness with no / list (Codex)', async () => {
    const catalog = fakeCatalog({
      appendsFileCommands: true,
      list: vi.fn(async () => [{ trigger: '$' as const, kind: 'skill' as const, name: 'deploy', insert: '$deploy ' }]),
    });
    const { service } = serviceWith(catalog as never);
    const result = await service.list('claude', target());
    expect(result.candidates.map((c) => `${c.trigger}${c.name}`)).toEqual(['$deploy', '/commit']);
  });

  it('does not store an unavailable answer for an unresolved target', async () => {
    const catalog = fakeCatalog();
    const { service } = serviceWith(catalog);
    expect(service.unavailable('claude', 'trust_required')).toEqual({
      state: 'unavailable',
      reason: 'trust_required',
      candidates: [{ trigger: '/', kind: 'command', name: 'commit', insert: '/commit ', description: 'Commit changes' }],
    });
    expect(service.unavailable(null, 'unsupported_harness')).toEqual({
      state: 'unavailable',
      reason: 'unsupported_harness',
      candidates: [],
    });
    expect(catalog.list).not.toHaveBeenCalled();
    expect((await service.list('claude', target())).state).toBe('ready');
  });
});

describe('InputCandidateService.list: concurrent calls and refresh', () => {
  it('shares one harness run between concurrent calls for the same set', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const list = vi.fn(async (): Promise<InputCandidate[]> => {
      await gate;
      return [{ trigger: '/', kind: 'command', name: 'review', insert: '/review ' }];
    });
    const { service } = serviceWith(fakeCatalog({ list }));
    const first = service.list('claude', target());
    const second = service.list('claude', target(), { refresh: true });
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(list).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
  });

  it('refresh=true starts a new run only after five seconds from the last run', async () => {
    let now = 0;
    const catalog = fakeCatalog();
    const { service } = serviceWith(catalog, { now: () => now });
    await service.list('claude', target());
    expect(catalog.list).toHaveBeenCalledTimes(1);
    now += INPUT_CATALOG_REFRESH_COOLDOWN_MS - 1;
    await service.list('claude', target(), { refresh: true });
    expect(catalog.list).toHaveBeenCalledTimes(1);
    now += 1;
    await service.list('claude', target(), { refresh: true });
    expect(catalog.list).toHaveBeenCalledTimes(2);
  });

  it('refresh=true without a cached answer starts a run', async () => {
    const catalog = fakeCatalog();
    const { service } = serviceWith(catalog);
    await service.list('claude', target(), { refresh: true });
    expect(catalog.list).toHaveBeenCalledTimes(1);
  });

  it('keys the cache by harness, server, folder, config folder and surface', async () => {
    const catalog = fakeCatalog();
    const { service } = serviceWith(catalog);
    await service.list('claude', target());
    await service.list('claude', target({ cwd: '/work/other' }));
    await service.list('claude', target({ configDir: '/cfg' }));
    await service.list('claude', target({ surface: 'window' }));
    expect(catalog.list).toHaveBeenCalledTimes(4);
    await service.list('claude', target());
    expect(catalog.list).toHaveBeenCalledTimes(4);
  });

  it('keeps at most 100 sets, dropping the least recently used', async () => {
    const catalog = fakeCatalog();
    const { service } = serviceWith(catalog);
    for (let i = 0; i < INPUT_CATALOG_MAX_ENTRIES; i++) {
      await service.list('claude', target({ cwd: `/w/${i}` }));
    }
    // Touch the first so the second is the oldest.
    await service.list('claude', target({ cwd: '/w/0' }));
    await service.list('claude', target({ cwd: '/w/new' }));
    expect(catalog.list).toHaveBeenCalledTimes(INPUT_CATALOG_MAX_ENTRIES + 1);
    await service.list('claude', target({ cwd: '/w/0' }));
    expect(catalog.list).toHaveBeenCalledTimes(INPUT_CATALOG_MAX_ENTRIES + 1);
    await service.list('claude', target({ cwd: '/w/1' }));
    expect(catalog.list).toHaveBeenCalledTimes(INPUT_CATALOG_MAX_ENTRIES + 2);
  });
});

describe('InputCandidateService.list: failures', () => {
  it('reports an unknown harness as unsupported_harness without running anything', async () => {
    const { service, createInputCatalog } = serviceWith(null, { overlays: () => [] });
    const result = await service.list('nope', target());
    expect(result).toEqual({ state: 'unavailable', reason: 'unsupported_harness', candidates: [] });
    expect(createInputCatalog).not.toHaveBeenCalled();
  });

  it('reports an unexpected error as failed, logging only the reason', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const catalog = fakeCatalog({
      list: vi.fn(async () => { throw new Error('secret stack detail'); }),
    });
    const { service } = serviceWith(catalog);
    const result = await service.list('claude', target());
    expect(result.state).toBe('unavailable');
    expect(result.reason).toBe('failed');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).not.toContain('secret');
  });
});
