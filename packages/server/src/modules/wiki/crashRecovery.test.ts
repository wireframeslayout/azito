// What a restart must not do with a change that was cut short.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFixture, createPage, OPERATOR, proposal, type WikiFixture } from './testing/wikiFixture';
import type { WikiScope } from './wikiTypes';

const PROJECT: WikiScope = { type: 'project', projectId: 1 };
let fx: WikiFixture;
beforeEach(() => { fx = createFixture(); });
afterEach(() => { fx.dispose(); });

const git = (...args: string[]): string => execFileSync('git', ['-C', fx.root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf-8' });
const file = (): string => join(fx.root, readdirSync(fx.root).find((n) => n.startsWith('project-'))!, 'p.md');

async function cutShort(action: 'apply' | 'auto'): Promise<void> {
  const { version } = await createPage(fx.wiki, { pageId: 'p', kind: action === 'auto' ? 'fact' : 'rule', body: 'old\n' });
  const input = proposal({ pageId: 'p', baseVersion: version, body: 'new\n' });
  const id = action === 'auto' ? JSON.stringify(input) : String((await fx.wiki.changes.propose(OPERATOR, input)).proposalId);
  const script = join(__dirname, 'testing', 'crashChild.ts');
  const child = spawnSync(process.execPath, ['--import', 'tsx', script, fx.dir, 'before-commit', action, id], { cwd: join(__dirname, '..', '..', '..'), encoding: 'utf-8' });
  expect([0, 3], child.stderr).not.toContain(child.status);
}

async function restart() {
  const wiki = fx.open();
  expect(await wiki.init()).toEqual({ available: true });
  return wiki;
}

describe('recovery', () => {
  it.each(['by hand', 'by hand, committed'])('does not overwrite an edit made %s after the crash', async (how) => {
    await cutShort('apply');
    writeFileSync(file(), readFileSync(file(), 'utf-8').replace(/\n(old|new)\n/, '\nmine\n'));
    if (how.includes('committed')) git('commit', '-am', 'mine');
    const wiki = await restart();
    expect((await wiki.queries.readPage(OPERATOR, PROJECT, 'p')).body).toBe('mine\n');
    expect((await wiki.queries.history(OPERATOR, {}))[0]).toMatchObject({ status: 'conflict' });
    expect((await wiki.queries.listProposals(OPERATOR, {})).find((p) => !p.isNewPage)?.status).toBe('stale');
  }, 60_000);

  it('does not finish an automatic update when automatic updates were switched off meanwhile', async () => {
    await cutShort('auto');
    fx.wiki.queries.updateSettings(OPERATOR, { autoApplyEnabled: false, autoApplyMaxLines: 10 });
    const wiki = await restart();
    expect((await wiki.queries.readPage(OPERATOR, PROJECT, 'p')).body).toBe('old\n');
    expect(git('status', '--porcelain')).toBe('');
  }, 60_000);
});
