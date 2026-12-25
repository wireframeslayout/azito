// A hub that dies in the middle of a change: the next start makes git and the database agree again.
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFixture, createPage, OPERATOR, proposal, type WikiFixture } from './testing/wikiFixture';
import type { WikiScope } from './wikiTypes';

const PROJECT: WikiScope = { type: 'project', projectId: 1 };
const STAGES = ['before-write', 'half-written', 'before-add', 'before-commit', 'after-commit'];
const TSX = require.resolve('tsx/cli');

let fx: WikiFixture;
beforeEach(() => { fx = createFixture(); });
afterEach(() => { fx.dispose(); });

const git = (...args: string[]): string => execFileSync('git', ['-C', fx.root, ...args], { encoding: 'utf-8' });

function dieDuring(stage: string, action: 'apply' | 'revert', id: number): void {
  const child = spawnSync(process.execPath, [TSX, join(__dirname, 'testing', 'crashChild.ts'), fx.dir, stage, action, String(id)], { encoding: 'utf-8' });
  // Killed at the stage, not ended by itself: a SIGKILL shows as the signal or as exit 137; Windows gives an exit code of its own.
  if (process.platform === 'win32') expect([0, 3], child.stderr).not.toContain(child.status);
  else expect(child.signal === 'SIGKILL' || child.status === 137, child.stderr).toBe(true);
}

describe.each(STAGES)('killed %s', (stage) => {
  it('finishes an apply at the next start, exactly once', async () => {
    const { pageId, version } = await createPage(fx.wiki, { kind: 'rule', body: 'old line\n' });
    const made = await fx.wiki.changes.propose(OPERATOR, proposal({ pageId, baseVersion: version, body: 'new line\n' }));
    const commits = Number(git('rev-list', '--count', 'HEAD'));
    dieDuring(stage, 'apply', made.proposalId);

    const restarted = fx.open();
    expect(await restarted.init()).toEqual({ available: true });
    expect((await restarted.queries.readPage(OPERATOR, PROJECT, pageId)).body).toBe('new line\n');
    expect((await restarted.queries.getProposal(OPERATOR, made.proposalId)).status).toBe('applied');
    expect(await restarted.queries.search(OPERATOR, { q: 'new line' })).toHaveLength(1);
    expect(Number(git('rev-list', '--count', 'HEAD'))).toBe(commits + 1);
    expect(git('status', '--porcelain')).toBe('');
  }, 60_000);

  it('finishes a revert at the next start', async () => {
    const { pageId, version } = await createPage(fx.wiki, { body: 'old line\n' });
    const made = await fx.wiki.changes.propose(OPERATOR, proposal({ pageId, baseVersion: version, body: 'new line\n' }));
    dieDuring(stage, 'revert', made.operationId!);

    const restarted = fx.open();
    await restarted.init();
    expect((await restarted.queries.readPage(OPERATOR, PROJECT, pageId)).body).toBe('old line\n');
    expect((await restarted.queries.history(OPERATOR, {})).find((h) => h.operationId === made.operationId)?.reverted).toBe(true);
    expect(git('status', '--porcelain')).toBe('');
  }, 60_000);
});
