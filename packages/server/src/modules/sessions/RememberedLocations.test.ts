import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalFileOps, localFileOpsHost } from '../../shared/fs/LocalFileOps';
import { FileSearchService } from '../files/FileSearchService';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import { REMEMBERED_MS, RememberedLocations } from './RememberedLocations';
import { REALPATHS_AT_ONCE } from './boundedRealpaths';
import { StartLocationPolicy, type StartLocationDeps } from './StartLocationPolicy';

const WORKTREES = 150;

let base: string;
let project: string;
let tops: string[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'azito-remembered-')));
  project = path.join(base, 'project');
  tops = Array.from({ length: WORKTREES }, (_, i) => path.join(project, '.worktrees', `w${i}`));
  for (const top of tops) fs.mkdirSync(top, { recursive: true });
  fs.writeFileSync(path.join(project, 'alpha.ts'), '');
  fs.writeFileSync(path.join(tops[WORKTREES - 1], 'alpha-in-worktree.ts'), '');
  fs.mkdirSync(path.join(base, 'outside'));
  fs.writeFileSync(path.join(base, 'outside', 'alpha-secret.ts'), '');
});

afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(base, { recursive: true, force: true });
});

/** A host with real files whose git is scripted; every git call, realpath and walk is counted. */
function host() {
  const files = new LocalFileOps(localFileOpsHost({ platform: process.platform, homeDir: base }));
  const counts = { git: 0, realpath: 0, walk: 0, mostAtOnce: 0 };
  let atOnce = 0;
  const realpath = files.realpath.bind(files);
  vi.spyOn(files, 'realpath').mockImplementation(async (p) => {
    counts.realpath++;
    counts.mostAtOnce = Math.max(counts.mostAtOnce, ++atOnce);
    try {
      return await realpath(p);
    } finally {
      atOnce--;
    }
  });
  const walk = files.walk.bind(files);
  vi.spyOn(files, 'walk').mockImplementation((root, options) => { counts.walk++; return walk(root, options); });

  const record = { folder: project, isolated: false };
  let whileGit = (): void => {};
  let transport = { files: () => files, run: async () => { counts.git++; return { exitCode: 0, signal: null, stdout: '\n', stderr: '' }; } };
  const transportFactory = { hostProfileFor: () => undefined, getTransport: () => transport } as unknown as TransportFactory;
  const policy = new StartLocationPolicy({
    serverRepo: { findByName: () => ({ name: 'box', isolationIntent: record.isolated }) },
    projectServerRepo: { find: () => ({ workingDirectory: record.folder }) },
    transportFactory,
    worktreeServiceFactory: {
      create: () => ({ list: async () => { counts.git++; whileGit(); return [{ path: project, isMain: true }, ...tops.map((top) => ({ path: top, isMain: false }))]; } }),
    },
  } as unknown as StartLocationDeps);
  const locations = new RememberedLocations(policy);
  const search = new FileSearchService(transportFactory);
  const find = async (requested: string | null = project): Promise<string[]> => {
    const location = await locations.resolve(1, 'box', requested);
    return search.searchNames(location.server, 'alpha', location.cwd, new AbortController().signal);
  };
  const reset = (): void => { Object.assign(counts, { git: 0, realpath: 0, walk: 0 }); };
  const editServer = (): void => { transport = { ...transport }; };
  const duringGit = (act: () => void): void => { whileGit = act; };
  return { counts, record, locations, find, reset, editServer, duringGit };
}

describe('RememberedLocations: what a search costs', () => {
  it('verifies once, then asks the host for three realpaths and one walk', async () => {
    const box = host();
    await box.find();
    expect(box.counts).toMatchObject({ git: 2, walk: 1 });
    // Each path once (the folder and every worktree, however often the check names them), then the folder asked for and the two
    // paths it ends with.
    expect(box.counts.realpath).toBe(WORKTREES + 1 + 3);
    box.reset();
    expect(await box.find()).toEqual(['alpha.ts']);
    expect(box.counts).toMatchObject({ git: 0, realpath: 3, walk: 1 });
  });

  it('has a bounded number of realpaths under way', async () => {
    const box = host();
    await box.find();
    expect(box.counts.mostAtOnce).toBe(REALPATHS_AT_ONCE);
  });

  it('shares a verification that is under way', async () => {
    const box = host();
    await Promise.all([box.find(), box.find()]);
    expect(box.counts).toMatchObject({ git: 2, walk: 2 });
  });

  it('verifies again after the time it is kept, which use does not extend', async () => {
    const box = host();
    await box.find();
    vi.advanceTimersByTime(REMEMBERED_MS - 1);
    box.reset();
    await box.find();
    expect(box.counts.git).toBe(0);
    vi.advanceTimersByTime(1);
    await box.find();
    expect(box.counts.git).toBe(2);
  });
});

describe('RememberedLocations: what changes while a folder is kept', () => {
  it('refuses a worktree that is gone', async () => {
    const box = host();
    const worktree = tops[WORKTREES - 1];
    expect(await box.find(worktree)).toEqual(['alpha-in-worktree.ts']);
    fs.rmSync(worktree, { recursive: true });
    await expect(box.find(worktree)).rejects.toMatchObject({ code: 'outside_project' });
  });

  it('does not follow a folder swapped for a link to outside', async () => {
    const box = host();
    const sub = path.join(project, 'sub');
    fs.mkdirSync(sub);
    await box.find(sub);
    fs.rmdirSync(sub);
    fs.symlinkSync(path.join(base, 'outside'), sub, 'junction');
    await expect(box.find(sub)).rejects.toMatchObject({ code: 'outside_project' });
  });

  it('follows a link to another folder of the project at once', async () => {
    const box = host();
    for (const name of ['a', 'b']) {
      fs.mkdirSync(path.join(project, name));
      fs.writeFileSync(path.join(project, name, `alpha-${name}.ts`), '');
    }
    const link = path.join(project, 'link');
    fs.symlinkSync(path.join(project, 'a'), link, 'junction');
    expect(await box.find(link)).toEqual(['alpha-a.ts']);
    fs.unlinkSync(link);
    fs.symlinkSync(path.join(project, 'b'), link, 'junction');
    expect(await box.find(link)).toEqual(['alpha-b.ts']);
  });

  it.each([
    ['the search that verifies it', 0],
    ['a search that joins the verification', 1],
  ])('does not give a folder swapped for a link to outside during the verification to %s', async (_name, which) => {
    const box = host();
    const sub = path.join(project, 'sub');
    fs.mkdirSync(sub);
    let swapped = false;
    box.duringGit(() => {
      if (swapped) return;
      swapped = true;
      fs.rmdirSync(sub);
      fs.symlinkSync(path.join(base, 'outside'), sub, 'junction');
    });
    const results = await Promise.allSettled([box.find(sub), box.find(sub)]);
    expect(results[which]).toMatchObject({ status: 'rejected', reason: { code: 'outside_project' } });
  });

  it('takes a changed folder record at once', async () => {
    const box = host();
    await box.find(null);
    box.record.folder = tops[WORKTREES - 1];
    expect(await box.find(null)).toEqual(['alpha-in-worktree.ts']);
    expect(await box.find(project)).toEqual(['alpha.ts']);
  });

  it('refuses a server that became isolated', async () => {
    const box = host();
    await box.find();
    box.record.isolated = true;
    await expect(box.find()).rejects.toMatchObject({ code: 'isolated_server' });
  });

  it('verifies again through the transport of an edited server', async () => {
    const box = host();
    await box.find();
    box.editServer();
    box.reset();
    await box.find();
    expect(box.counts.git).toBe(2);
  });

  it('does not keep a refusal', async () => {
    const box = host();
    const later = path.join(project, 'later');
    await expect(box.find(later)).rejects.toMatchObject({ code: 'outside_project' });
    fs.mkdirSync(later);
    expect(await box.find(later)).toEqual([]);
  });
});
