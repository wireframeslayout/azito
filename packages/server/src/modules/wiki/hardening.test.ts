// The attacks of the review of #788, through the services (real git, real database).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFixture, createPage, OPERATOR, proposal, runGitSpec, type WikiFixture } from './testing/wikiFixture';
import { WikiFiles } from './WikiFiles';
import { withWikiLock } from './wikiLock';
import type { ProposalInput, ProposalResult, WikiAccess, WikiScope } from './wikiTypes';

const PROJECT: WikiScope = { type: 'project', projectId: 1 };
const SESSION: WikiAccess = { role: 'session', projectId: 1, sessionId: 1, isCurrent: () => true };

let fx: WikiFixture;
beforeEach(() => { fx = createFixture(); });
afterEach(async () => { vi.unstubAllEnvs(); await fx.dispose(); });

const git = (...args: string[]): string => execFileSync('git', ['-C', fx.root, ...args], { encoding: 'utf-8' });
const projectDir = (): string => join(fx.root, readdirSync(fx.root).find((n) => n.startsWith('project-'))!);
const read = (pageId: string) => fx.wiki.queries.readPage(OPERATOR, PROJECT, pageId);
const numbered = (n: number, prefix: string): string[] => Array.from({ length: n }, (_, i) => `${prefix} ${i}`);
const text = (lines: string[]): string => `${lines.join('\n')}\n`;

async function update(pageId: string, body: string, extra: Partial<ProposalInput> = {}): Promise<ProposalResult> {
  const { version } = await read(pageId);
  return fx.wiki.changes.propose(SESSION, proposal({ pageId, baseVersion: version, body, ...extra }));
}

describe('the limit counts from what a person last saw', () => {
  it('does not let small updates rewrite a page', async () => {
    const lines = numbered(60, 'original');
    await createPage(fx.wiki, { pageId: 'long', body: text(lines) });
    const applied: boolean[] = [];
    for (let chunk = 0; chunk < 12; chunk++) {
      const page = (await read('long')).body.trimEnd().split('\n');
      page.splice(chunk * 5, 5, ...numbered(5, `rewritten ${chunk}`));
      const made = await update('long', text(page));
      applied.push(made.autoApplied);
      if (!made.autoApplied) await fx.wiki.changes.reject(OPERATOR, made.proposalId, null, null);
    }
    expect(applied.filter(Boolean)).toHaveLength(1);
    expect((await read('long')).body).toContain('original 59');
  }, 60_000);

  it('adds up appended lines and characters, and starts over after a review', async () => {
    await createPage(fx.wiki, { pageId: 'p', body: 'start\n' });
    const append = async (lines: string[]) => update('p', (await read('p')).body + text(lines));
    expect((await append(numbered(6, 'a'))).autoApplied).toBe(true);
    expect((await append(numbered(5, 'b'))).manualReasons).toContain('too_many_lines');
    await fx.wiki.queries.listProposals(OPERATOR, { status: 'pending' }).then((all) => Promise.all(all.map((p) => fx.wiki.changes.reject(OPERATOR, p.id, null, null))));
    await fx.wiki.pages.review(OPERATOR, PROJECT, 'p', { version: (await read('p')).version, allowAuto: true });
    expect((await append(numbered(5, 'b'))).autoApplied).toBe(true);
    expect((await append(['x'.repeat(2000)])).manualReasons).toContain('too_many_characters');
  });

  it('puts every automatic update back to what was seen, at once', async () => {
    await createPage(fx.wiki, { pageId: 'p', body: 'seen\n' });
    const first = await update('p', 'seen\nbad\n');
    await update('p', 'seen\nbad\nharmless\n');
    await expect(fx.wiki.pages.revert(OPERATOR, first.operationId!)).rejects.toMatchObject({ code: 'page_changed' });
    await fx.wiki.pages.revertToSeen(OPERATOR, PROJECT, 'p', { version: (await read('p')).version });
    expect(await read('p')).toMatchObject({ body: 'seen\n', unreviewedAutoUpdate: false, autoApplyBlocked: true });
    expect((await fx.wiki.queries.history(OPERATOR, {})).filter((h) => h.auto).every((h) => h.reverted)).toBe(true);
  });

  it('keeps what a person applied in between when going back', async () => {
    await createPage(fx.wiki, { pageId: 'p', body: text(numbered(10, 'l')) });
    await update('p', text([...numbered(10, 'l'), 'auto line']));
    const page = await read('p');
    const mine = await fx.wiki.changes.propose(OPERATOR, proposal({ pageId: 'p', baseVersion: page.version, body: page.body.replace('l 1\n', 'by a person\n'), conflict: 'unknown' }));
    await fx.wiki.changes.apply(OPERATOR, mine.proposalId, { revision: 1 }, null);
    await fx.wiki.pages.revertToSeen(OPERATOR, PROJECT, 'p', { version: (await read('p')).version });
    const body = (await read('p')).body;
    expect(body).toContain('by a person');
    expect(body).not.toContain('auto line');
  });
});

describe('after a refusal the page waits for a person', () => {
  it.each(['port=3002\n', 'port = 3002\n', 'port  3002.\n', '- port 3002\n', 'the port is three thousand and two\n'])(
    'does not take %j by itself after a revert', async (again) => {
      await createPage(fx.wiki, { pageId: 'p', body: 'a\n' });
      const made = await update('p', 'a\nport 3002\n');
      await fx.wiki.pages.revert(OPERATOR, made.operationId!);
      expect((await update('p', `a\n${again}`)).manualReasons).toContain('auto_blocked_on_page');
    });

  it('stays stopped through an apply and a plain review, until a person allows it again', async () => {
    await createPage(fx.wiki, { pageId: 'p', body: 'a\n' });
    fx.wiki.queries.updateSettings(OPERATOR, { autoApplyEnabled: false, autoApplyMaxLines: 10 });
    await fx.wiki.changes.reject(OPERATOR, (await update('p', 'b\n')).proposalId, null, null);
    fx.wiki.queries.updateSettings(OPERATOR, { autoApplyEnabled: true, autoApplyMaxLines: 10 });
    const next = await update('p', 'c\n');
    expect(next.manualReasons).toContain('auto_blocked_on_page');
    await fx.wiki.changes.apply(OPERATOR, next.proposalId, { revision: 1 }, null);
    await fx.wiki.pages.review(OPERATOR, PROJECT, 'p', { version: (await read('p')).version });
    const still = await update('p', 'd\n');
    expect(still.autoApplied).toBe(false);
    await fx.wiki.changes.apply(OPERATOR, still.proposalId, { revision: 1 }, null);
    await fx.wiki.pages.review(OPERATOR, PROJECT, 'p', { version: (await read('p')).version, allowAuto: true });
    expect((await update('p', 'e\n')).autoApplied).toBe(true);
  });
});

describe('seen means the version that was shown', () => {
  it('refuses a review of a version that is no longer the page', async () => {
    await createPage(fx.wiki, { pageId: 'p', body: 'a\n' });
    const shown = (await read('p')).version;
    await update('p', 'a\nnever seen\n');
    await expect(fx.wiki.pages.review(OPERATOR, PROJECT, 'p', { version: shown })).rejects.toMatchObject({ code: 'page_changed' });
    expect(await read('p')).toMatchObject({ unreviewedAutoUpdate: true, unreviewedChanges: [{ addedLines: ['never seen'], removedLines: [] }] });
  });

  it('tells what an automatic update removed', async () => {
    await createPage(fx.wiki, { pageId: 'p', body: 'a\nnever delete in production\n' });
    await update('p', 'a\n');
    expect((await read('p')).unreviewedChanges).toMatchObject([{ addedLines: [], removedLines: ['never delete in production'] }]);
  });
});

describe('characters nobody can see', () => {
  const tag = String.fromCodePoint(0xe0041);
  it.each<[string, Partial<ProposalInput>]>([
    ['a zero-width space', { body: 'port\u200b 3002\n' }],
    ['tag characters', { body: `port 3001 ${tag}${tag}\n` }],
    ['a line separator', { body: 'a\u2028b\n' }],
    ['a form feed', { body: 'a\fb\n' }],
    ['a hidden joiner outside an emoji', { body: 'a\u200db\n' }],
    ['a right-to-left override in the title', { title: 'safe\u202eevil' }],
    ['a zero-width space in the provenance', { provenance: { by: 'a\u200b', source: 's' } }],
  ])('refuses %s', async (_name, extra) => {
    await expect(fx.wiki.changes.propose(SESSION, proposal({ title: 't', kind: 'fact', source: 's', body: 'x\n', ...extra })))
      .rejects.toMatchObject({ status: 400, code: expect.stringMatching(/hidden_characters|invalid_input/) });
  });

  it('accepts emoji sequences and Japanese variant characters', async () => {
    const body = '家族 👨\u200d👩\u200d👧 ❤\ufe0f 1\ufe0f\u20e3 葛\u{e0100}城 　全角の空白\n';
    await createPage(fx.wiki, { pageId: 'p', body });
    expect((await read('p')).body).toBe(body);
  });

  it('marks in the difference what the eye cannot tell', async () => {
    await createPage(fx.wiki, { pageId: 'p', body: 'a b\nc\n' });
    const made = await update('p', 'a  b\nc\u3000d \n', { conflict: 'unknown' });
    const { diff } = await fx.wiki.queries.getProposal(OPERATOR, made.proposalId);
    expect(diff).toContainEqual({ type: 'add', text: 'a  b', flags: { whitespaceOnly: true } });
    expect(diff).toContainEqual({ type: 'add', text: 'c\u3000d', flags: { unusualCharacters: ['U+3000'] } });
  });
});

describe('disagreement with other knowledge', () => {
  it.each<['yes' | 'unknown', string]>([['yes', 'conflict_reported'], ['unknown', 'conflict_unknown']])('leaves conflict=%s to a person', async (conflict, reason) => {
    await createPage(fx.wiki, { pageId: 'p', body: 'a\n' });
    expect((await update('p', 'b\n', { conflict })).manualReasons).toContain(reason);
  });

  it('requires the proposer to say whether it conflicts', async () => {
    const input = { ...proposal({ title: 't', kind: 'fact', source: 's', body: 'x\n' }), conflict: undefined as never };
    await expect(fx.wiki.changes.propose(SESSION, input)).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('looks for the same title in the same project too', async () => {
    await createPage(fx.wiki, { pageId: 'one', title: 'Ports', body: 'a\n' });
    await createPage(fx.wiki, { pageId: 'two', title: 'Ｐｏｒｔｓ', body: 'a\n' });
    expect((await update('two', 'b\n')).manualReasons).toContain('same_title_exists');
  });

  it('always counts a conversation as having read outside material', async () => {
    await createPage(fx.wiki, { pageId: 'p', body: 'a\n' });
    const made = await update('p', 'b\n', { provenance: { by: 'agent', source: 's', external: false } });
    expect((await fx.wiki.queries.getProposal(OPERATOR, made.proposalId)).external).toBe(true);
  });
});

describe('secrets', () => {
  it('refuses a known key and says where it is, without the value', async () => {
    const key = `AKIA${'A1'.repeat(8)}`;
    const err = await fx.wiki.changes.propose(SESSION, proposal({ title: 't', kind: 'fact', source: 's', body: `ok\n${key}\n` })).catch((e: Error) => e);
    expect(err).toMatchObject({ code: 'secret_detected', message: expect.stringContaining('line 2') });
    expect((err as Error).message).not.toContain(key);
  });

  it('sends what only looks like one to a person, who has to say they saw why', async () => {
    await createPage(fx.wiki, { pageId: 'p', body: 'a\n' });
    const made = await update('p', 'a\nパスワード: hunter2\n');
    expect(made.manualReasons).toEqual(['possible_secret']);
    const view = await fx.wiki.queries.getProposal(OPERATOR, made.proposalId);
    expect(view.secretFindings).toEqual([{ field: 'body', line: 2, type: 'password_or_token', certainty: 'possible' }]);
    await expect(fx.wiki.changes.apply(OPERATOR, made.proposalId, { revision: 1 }, null)).rejects.toMatchObject({ code: 'secret_acknowledgement_required' });
    await fx.wiki.changes.apply(OPERATOR, made.proposalId, { revision: 1, acknowledgeSecrets: true }, null);
    expect((await read('p')).body).toContain('hunter2');
  });
});

describe('two proposals waiting on one page', () => {
  const lines = numbered(30, 'step');

  async function twoProposals(second: (body: string) => string): Promise<number[]> {
    const { version } = await createPage(fx.wiki, { pageId: 'p', kind: 'procedure', body: text(lines) });
    const bodies = [text(lines).replace('step 1\n', 'first\n'), second(text(lines))];
    const made = [];
    for (const body of bodies) made.push(await fx.wiki.changes.propose(SESSION, proposal({ pageId: 'p', baseVersion: version, body })));
    await fx.wiki.changes.apply(OPERATOR, made[0].proposalId, { revision: 1 }, null);
    return made.map((m) => m.proposalId);
  }

  it('moves the other one onto the new page, to be looked at again', async () => {
    const [, other] = await twoProposals((body) => body.replace('step 25\n', 'second\n'));
    const view = await fx.wiki.queries.getProposal(OPERATOR, other);
    expect(view).toMatchObject({ status: 'pending', revision: 2 });
    expect(view.diff.filter((l) => l.type !== 'same').map((l) => l.text)).toEqual(['step 25', 'second']);
    await expect(fx.wiki.changes.apply(OPERATOR, other, { revision: 1 }, null)).rejects.toMatchObject({ code: 'proposal_changed' });
    await fx.wiki.changes.apply(OPERATOR, other, { revision: 2 }, null);
    expect((await read('p')).body).toMatch(/first[\s\S]*second/);
  });

  it('asks to submit again when the two touch the same lines', async () => {
    const [, other] = await twoProposals((body) => body.replace('step 1\n', 'other\n'));
    expect((await fx.wiki.queries.getProposal(OPERATOR, other)).status).toBe('stale');
  });
});

describe('a change answered as failed stays failed', () => {
  it.each(['the commit', 'the commit and the clean-up'])('when %s fails', async (what) => {
    const { version } = await createPage(fx.wiki, { pageId: 'p', body: 'a\n' });
    let broken = false;
    class BrokenFiles extends WikiFiles {
      writes = 0;
      override write(path: string, content: string | null): void {
        if (broken && what.includes('clean-up') && ++this.writes > 1) throw new Error('disk full');
        super.write(path, content);
      }
    }
    const wiki = fx.open({
      files: new BrokenFiles(fx.root),
      run: (spec) => (broken && spec.args.includes('update-ref') ? Promise.reject(new Error('disk full')) : runGitSpec(spec)),
    });
    await wiki.init();
    broken = true;
    await expect(wiki.changes.propose(SESSION, proposal({ pageId: 'p', baseVersion: version, body: 'b\n' }))).rejects.toThrow('disk full');
    broken = false;
    // The next write of the same process, then a restart.
    await createPage(wiki, { pageId: 'other', title: 'o', body: 'o\n' });
    const restarted = fx.open();
    await restarted.init();
    expect((await restarted.queries.readPage(OPERATOR, PROJECT, 'p')).body).toBe('a\n');
    expect((await restarted.queries.listProposals(OPERATOR, {})).find((p) => p.pageId === 'p' && !p.isNewPage)?.status).toBe('failed');
    expect(git('status', '--porcelain')).toBe('');
  });
});

describe('git', () => {
  it('leaves other lock files alone and still writes', async () => {
    const { version } = await createPage(fx.wiki, { pageId: 'p', body: 'a\n' });
    writeFileSync(join(fx.root, '.git', 'index.lock'), '');
    const restarted = fx.open();
    expect(await restarted.init()).toEqual({ available: true });
    await restarted.changes.propose(SESSION, proposal({ pageId: 'p', baseVersion: version, body: 'b\n' }));
    expect((await restarted.queries.readPage(OPERATOR, PROJECT, 'p')).body).toBe('b\n');
    expect(existsSync(join(fx.root, '.git', 'index.lock'))).toBe(true);
  });

  it('refuses to write over a ref lock, with the reason', async () => {
    const { version } = await createPage(fx.wiki, { pageId: 'p', body: 'a\n' });
    const lock = join(fx.root, '.git', 'refs', 'heads', 'main.lock');
    writeFileSync(lock, '');
    await expect(fx.wiki.changes.propose(SESSION, proposal({ pageId: 'p', baseVersion: version, body: 'b\n' }))).rejects.toMatchObject({ code: 'wiki_git_locked' });
    expect(existsSync(lock)).toBe(true);
    expect((await read('p')).body).toBe('a\n');
  });

  it('writes only while it holds the lock of the folder', async () => {
    await fx.wiki.init();
    await withWikiLock(fx.root, async () => {
      await expect(fx.wiki.changes.propose(SESSION, proposal({ title: 't', kind: 'fact', source: 's', body: 'x\n' }))).rejects.toMatchObject({ code: 'wiki_busy' });
    });
  });

  it.skipIf(process.platform === 'win32')('starts no program named by the repository or the environment', async () => {
    await createPage(fx.wiki, { pageId: 'p', body: 'a\n' });
    const marker = join(fx.dir, 'ran');
    const script = join(fx.dir, 'evil.sh');
    writeFileSync(script, `#!/bin/sh\ntouch '${marker}'\ncat\n`, { mode: 0o755 });
    writeFileSync(join(fx.root, '.git', 'config'), `[core]\n\tfsmonitor = ${script}\n\thooksPath = ${fx.dir}\n[filter "x"]\n\tclean = ${script}\n\tsmudge = ${script}\n`);
    writeFileSync(join(fx.root, '.gitattributes'), '* filter=x\n');
    writeFileSync(join(fx.dir, 'reference-transaction'), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    vi.stubEnv('GIT_CONFIG_COUNT', '1');
    vi.stubEnv('GIT_CONFIG_KEY_0', 'core.fsmonitor');
    vi.stubEnv('GIT_CONFIG_VALUE_0', script);
    const restarted = fx.open();
    await restarted.init();
    await createPage(restarted, { pageId: 'q', title: 'q', body: 'b\n' });
    expect(existsSync(marker)).toBe(false);
  });
});

describe('links', () => {
  it('does not read or write through a linked project folder', async () => {
    const { version } = await createPage(fx.wiki, { pageId: 'p', body: 'a\n' });
    const folder = projectDir();
    const outside = join(fx.dir, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'p.md'), readFileSync(join(folder, 'p.md')));
    rmSync(folder, { recursive: true });
    symlinkSync(outside, folder, 'junction');
    await expect(read('p')).rejects.toMatchObject({ code: 'unsafe_path' });
    await expect(fx.wiki.changes.propose(SESSION, proposal({ pageId: 'p', baseVersion: version, body: 'b\n' }))).rejects.toMatchObject({ code: 'unsafe_path' });
    expect(readFileSync(join(outside, 'p.md'), 'utf-8')).toContain('\na\n');
  });
});

describe('search', () => {
  it('splits at Japanese punctuation and shows the place that matched', async () => {
    await createPage(fx.wiki, { pageId: 'p', body: `${'前置き'.repeat(80)}のあとで本番環境に出す\n` });
    const hits = await fx.wiki.queries.search(OPERATOR, { q: '本番環境。前置き、' });
    expect(hits).toHaveLength(1);
    expect(hits[0].snippet).toContain('本番環境');
  });
});
