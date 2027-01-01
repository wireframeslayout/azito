import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalTransport } from '../../servers/transport/LocalTransport';
import { asked, fixture, git, newThread, setUp, starter, tearDown, threads, WORKFLOW, writeSkill } from '../../../app/testing/workflowStartHarness';

const TOKEN = 'ghp_DoNotShowThisToken';

beforeEach(async () => {
  await setUp();
  writeSkill('push-skill', 'push it');
  fs.writeFileSync(path.join(fixture.root, 'workflows', 'flow.toml'),
    `${WORKFLOW}\n[[steps]]\nid = "push"\nlabel = "PR"\nskill = "push-skill"\nwrites = true\nverify = "push"\n`);
});
afterEach(tearDown);

const origin = (url: string): void => { git(fixture.project, 'remote', 'add', 'origin', url); };

describe('what a preview says of pushing', { timeout: 120_000 }, () => {
  it('says a push stops without an origin, and still lets the run start', async () => {
    const preview = await starter.preview(newThread(), asked());
    expect(preview.notices).toEqual([{ code: 'push_no_remote', stepId: 'push' }]);
    expect(preview.fingerprint).not.toBeNull();
  });

  it.each([
    ['a GitHub repository', `https://x-access-token:${TOKEN}@github.com/o/r.git`, ['pr_by_agent']],
    ['a host that cannot be told', `https://u:${TOKEN}@git.example.invalid/o/r.git`, ['pr_uncertain', 'pr_by_agent']],
    ['a GitLab host not registered as one', `git@gitlab.com:o/r.git`, ['pr_uncertain', 'pr_by_agent']],
    ['a folder', '../elsewhere.git', ['pr_not_possible']],
    ['a file URL', `file:///srv/${TOKEN}.git`, ['pr_not_possible']],
  ])('sorts %s without giving its URL out', async (_name, url, codes) => {
    origin(url);
    const logged = vi.spyOn(console, 'warn');
    const preview = await starter.preview(newThread(), asked());
    expect(preview.notices.map((notice) => notice.code)).toEqual(codes);
    expect(JSON.stringify(preview)).not.toContain(TOKEN);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(TOKEN);
  });

  it('looks at no repository for a thread of no project', async () => {
    const logged = vi.spyOn(console, 'warn');
    const preview = await starter.preview(threads.create({ title: 'loose', projectId: null }).id, asked());
    expect(preview.notices).toEqual([]);
    expect(logged).not.toHaveBeenCalled();
  });

  it('says nothing of a PR when the run is to make none', async () => {
    origin('../elsewhere.git');
    expect((await starter.preview(newThread(), asked({ skipPr: true }))).notices).toEqual([]);
  });

  it('still says the push stops when the run is to make no PR', async () => {
    expect((await starter.preview(newThread(), asked({ skipPr: true }))).notices).toEqual([{ code: 'push_no_remote', stepId: 'push' }]);
  });

  it('answers without the notice when the remote cannot be read, and logs nothing of the error', async () => {
    const run = LocalTransport.prototype.run;
    vi.spyOn(LocalTransport.prototype, 'run').mockImplementation(function (this: LocalTransport, spec) {
      return spec.args.includes('get-url') ? Promise.reject(new Error(`timed out: ${TOKEN}`)) : run.call(this, spec);
    });
    const logged = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const preview = await starter.preview(newThread(), asked());
    expect(preview.notices).toEqual([]);
    expect(preview.fingerprint).not.toBeNull();
    expect(JSON.stringify(logged.mock.calls)).not.toContain(TOKEN);
  });

  it('keeps the notice out of the fingerprint, and says nothing for a workflow that does not push', async () => {
    const threadId = newThread();
    const without = await starter.preview(threadId, asked());
    origin('https://github.com/o/r.git');
    const withOrigin = await starter.preview(threadId, asked());
    expect(withOrigin.fingerprint).toBe(without.fingerprint);
    git(fixture.project, 'remote', 'remove', 'origin');
    fs.writeFileSync(path.join(fixture.root, 'workflows', 'flow.toml'), WORKFLOW);
    expect((await starter.preview(threadId, asked())).notices).toEqual([]);
  });
});
