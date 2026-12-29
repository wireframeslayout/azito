// Shared setup of the wiki tests: a real database, a real git repository in a temp folder.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, type SqliteDatabase } from '../../../shared/db/Database';
import { createSecretFileGuard } from '../../../shared/os/secretFileGuard';
import { resolveCurrentHostEnv } from '../../../shared/os/hostEnv';
import { createWikiModule, type WikiModule } from '../createWikiModule';
import { wikiGitRunner } from '../WikiGit';
import { WikiFiles } from '../WikiFiles';
import type { ProposalInput, WikiAccess, WikiProjectRef } from '../wikiTypes';

export const OPERATOR: WikiAccess = { role: 'operator' };
export const PROJECTS: WikiProjectRef[] = [
  { id: 1, createdAt: '2026-01-01 00:00:00' },
  { id: 2, createdAt: '2026-01-02 00:00:00' },
];

const hostEnv = resolveCurrentHostEnv();
export const runGitSpec = wikiGitRunner(hostEnv);

export interface WikiFixture {
  dir: string;
  root: string;
  wiki: WikiModule;
  open(overrides?: OpenOverrides): WikiModule;
  /** Closes every module and database this fixture opened, then removes its folder (Windows keeps open files). */
  dispose(): Promise<void>;
}

export interface OpenOverrides {
  run?: typeof runGitSpec;
  files?: WikiFiles;
  projects?: WikiProjectRef[];
  changed?: () => void;
  warn?: (message: string) => void;
}

export function openWiki(dir: string, overrides: OpenOverrides = {}, onDatabase: (db: SqliteDatabase) => void = () => undefined): WikiModule {
  const db = openDatabase(join(dir, 'data.db'), { secretFileGuard: createSecretFileGuard(hostEnv.platform, process.env) });
  onDatabase(db);
  const root = join(dir, 'wiki');
  const projects = overrides.projects ?? PROJECTS;
  return createWikiModule({
    db,
    files: overrides.files ?? new WikiFiles(root),
    run: overrides.run ?? runGitSpec,
    platform: hostEnv.platform,
    env: process.env,
    projects: { findAll: () => projects, findById: (id) => projects.find((p) => p.id === id) ?? null },
    changed: overrides.changed ?? (() => undefined),
    log: { warn: overrides.warn ?? (() => undefined) },
  });
}

export function createFixture(): WikiFixture {
  const dir = mkdtempSync(join(tmpdir(), 'azito-wiki-'));
  const modules: WikiModule[] = [];
  const databases: SqliteDatabase[] = [];
  const open = (overrides: OpenOverrides = {}): WikiModule => {
    const module = openWiki(dir, overrides, (db) => databases.push(db));
    modules.push(module);
    return module;
  };
  return {
    dir,
    root: join(dir, 'wiki'),
    wiki: open(),
    open,
    dispose: async () => {
      await Promise.all(modules.map((module) => module.close()));
      for (const db of databases) db.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

export function proposal(input: Partial<ProposalInput> & Pick<ProposalInput, 'body'>): ProposalInput {
  return { scope: { type: 'project', projectId: 1 }, conflict: 'none', provenance: { by: 'agent', source: 'task #1' }, ...input };
}

/** Creates a page the way a person does: proposes it, then applies the proposal. */
export async function createPage(wiki: WikiModule, input: Partial<ProposalInput> & Pick<ProposalInput, 'body'>): Promise<{ pageId: string; version: string }> {
  const scope = input.scope ?? { type: 'project' as const, projectId: 1 };
  const made = await wiki.changes.propose(OPERATOR, proposal({ title: 'Page', kind: 'fact', source: 'docs', ...input, scope }));
  await wiki.changes.apply(OPERATOR, made.proposalId, { revision: 1 }, null);
  const page = await wiki.queries.readPage(OPERATOR, scope, made.pageId);
  return { pageId: made.pageId, version: page.version };
}
