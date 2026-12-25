// Shared setup of the wiki tests: a real database, a real git repository in a temp folder.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../../shared/db/Database';
import { createSecretFileGuard } from '../../../shared/os/secretFileGuard';
import { resolveCurrentHostEnv } from '../../../shared/os/hostEnv';
import { runCommandSpec, runHostOf } from '../../../shared/exec/runCommandSpec';
import type { CommandResult, CommandSpec } from '../../../shared/exec/commandSpec';
import { createWikiModule, type WikiModule } from '../createWikiModule';
import { WikiFiles } from '../WikiFiles';
import type { ProposalInput, WikiAccess, WikiProjectRef } from '../wikiTypes';

export const OPERATOR: WikiAccess = { role: 'operator' };
export const PROJECTS: WikiProjectRef[] = [
  { id: 1, createdAt: '2026-01-01 00:00:00' },
  { id: 2, createdAt: '2026-01-02 00:00:00' },
];

const hostEnv = resolveCurrentHostEnv();
export const runGitSpec = (spec: CommandSpec): Promise<CommandResult> => runCommandSpec(spec, runHostOf(hostEnv));

export interface WikiFixture {
  dir: string;
  root: string;
  wiki: WikiModule;
  open(overrides?: { run?: typeof runGitSpec; files?: WikiFiles; projects?: WikiProjectRef[] }): WikiModule;
  dispose(): void;
}

export function openWiki(dir: string, overrides: { run?: typeof runGitSpec; files?: WikiFiles; projects?: WikiProjectRef[] } = {}): WikiModule {
  const db = openDatabase(join(dir, 'data.db'), { secretFileGuard: createSecretFileGuard(hostEnv.platform, process.env) });
  const root = join(dir, 'wiki');
  const projects = overrides.projects ?? PROJECTS;
  return createWikiModule({
    db,
    files: overrides.files ?? new WikiFiles(root),
    run: overrides.run ?? runGitSpec,
    platform: hostEnv.platform,
    projects: { findAll: () => projects, findById: (id) => projects.find((p) => p.id === id) ?? null },
    log: { warn: () => undefined },
  });
}

export function createFixture(): WikiFixture {
  const dir = mkdtempSync(join(tmpdir(), 'azito-wiki-'));
  return {
    dir,
    root: join(dir, 'wiki'),
    wiki: openWiki(dir),
    open: (overrides) => openWiki(dir, overrides),
    dispose: () => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }),
  };
}

export function proposal(input: Partial<ProposalInput> & Pick<ProposalInput, 'body'>): ProposalInput {
  return { scope: { type: 'project', projectId: 1 }, provenance: { by: 'agent', source: 'task #1' }, ...input };
}

/** Creates a page the way a person does: proposes it, then applies the proposal. */
export async function createPage(wiki: WikiModule, input: Partial<ProposalInput> & Pick<ProposalInput, 'body'>): Promise<{ pageId: string; version: string }> {
  const scope = input.scope ?? { type: 'project' as const, projectId: 1 };
  const made = await wiki.changes.propose(OPERATOR, proposal({ title: 'Page', kind: 'fact', source: 'docs', ...input, scope }));
  await wiki.changes.apply(OPERATOR, made.proposalId);
  const page = await wiki.queries.readPage(OPERATOR, scope, made.pageId);
  return { pageId: made.pageId, version: page.version };
}
