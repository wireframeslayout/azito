// The worktree of a fire that ended with its run done, over a real repository: removed when nothing would be lost, else kept.
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomationFireView, AutomationTrialPreview } from '@azito/contract';
import {
  begin, execution, fixture, git, handedOver, harness, release, removeWorktree, report, setUp, starter, tearDown, worktreeOf,
} from '../../app/testing/workflowStartHarness';
import { OPERATOR_PRINCIPAL } from '../../shared/auth/Principal';
import { LocalFileOps } from '../../shared/fs/LocalFileOps';
import { RemoteWorktreeService } from '../git/RemoteWorktreeService';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import { until } from '../sessions/testing/sessionHarness';
import { buildAutomationHub, restartAutomationHub, type AutomationHub } from './testing/automationHub';
import { newWorld, type FireWorld } from './testing/fireParts';

const AUTO = `
name = "auto"
label = "Auto"

[input]
kind = "request"
label = "request"
required = true

[trigger]
allow = ["now", "schedule"]
default = "now"
events = []

[run]
each = "subthread"
max_parallel = 5

[[steps]]
id = "plan"
skill = "plan-skill"
`;

let hub: AutomationHub;
let world: FireWorld;
let automationId: number;

beforeEach(async () => {
  await setUp();
  fs.writeFileSync(path.join(fixture.project, '.gitignore'), '.env\nbuilt/\n.worktrees/\n');
  fs.writeFileSync(path.join(fixture.project, 'kept.txt'), 'as committed\n');
  git(fixture.project, 'add', '.gitignore', 'kept.txt');
  git(fixture.project, 'commit', '-m', 'files');
  fs.writeFileSync(path.join(fixture.root, 'workflows', 'auto.toml'), AUTO);
  world = newWorld();
  hub = await buildAutomationHub(world);
  automationId = (await hub.service.create({
    projectId: 1, name: 'Nightly', workflow: 'auto', defaultProfile: 'std',
    trigger: { kind: 'schedule', days: 'daily', times: ['09:00'], timeZone: 'Asia/Tokyo' }, target: { kind: 'fixed', request: 'Look' },
  }, OPERATOR_PRINCIPAL)).id;
});

afterEach(async () => {
  hub.parts.runner.close();
  await hub.app.close();
  await tearDown();
});

const tried = async (): Promise<AutomationFireView> => {
  const url = `/api/automations/${automationId}/trial`;
  const preview = (await hub.app.inject({ method: 'POST', url: `${url}/preview`, payload: {} })).json() as AutomationTrialPreview;
  const answered = await hub.app.inject({ method: 'POST', url, payload: { fingerprint: preview.fingerprint, requestId: randomUUID() } });
  expect(answered.statusCode, answered.body).toBe(201);
  return answered.json().fire as AutomationFireView;
};
const fireOf = (id: number) => hub.parts.fires.find(id)!;
const listed = async () => (await hub.app.inject({ method: 'GET', url: `/api/automations/${automationId}/fires` })).json() as {
  fires: AutomationFireView[]; worktreesLeft: number;
};

/** A fire whose step is at work in its worktree. */
async function atWork(): Promise<{ fire: AutomationFireView; worktree: string; branch: string }> {
  const fire = await tried();
  await handedOver(fire.runId!, 'plan');
  const worktree = worktreeOf(fire.runId!);
  return { fire, worktree, branch: git(worktree, 'branch', '--show-current').trim() };
}

/** Lets the step finish and waits until the fire has ended. */
async function finish(fire: AutomationFireView): Promise<void> {
  report(await handedOver(fire.runId!, 'plan'));
  release('plan');
  await until(() => fireOf(fire.id).state === 'ended', 'the fire to end', 60_000);
}

/** What the hub does every minute, until the worktree is dealt with. */
const looked = async (fireId: number, state: 'removed' | 'kept'): Promise<void> => {
  await until(() => {
    void hub.parts.cleanup.recover();
    return fireOf(fireId).cleanup?.state === state;
  }, `the worktree to be ${state}`, 60_000);
};

/** What happens to the folder once the run is over and before it is looked at. */
function beforeTheLook(change: () => void): void {
  const original = execution.runner.letGoFinished.bind(execution.runner);
  vi.spyOn(execution.runner, 'letGoFinished').mockImplementationOnce(async (taskId) => {
    change();
    return original(taskId);
  });
}

const branchExists = (branch: string): boolean => git(fixture.project, 'branch', '--list', branch).trim() !== '';

describe('the worktree of a finished fire', { timeout: 180_000 }, () => {
  it('is removed with its branch when the run changed nothing, and nothing points at it any more', async () => {
    const { fire, worktree, branch } = await atWork();
    // An ignored folder as a whole is what can be made again.
    fs.mkdirSync(path.join(worktree, 'built'));
    fs.writeFileSync(path.join(worktree, 'built', 'out.js'), '');
    await finish(fire);
    await looked(fire.id, 'removed');
    expect(fs.existsSync(worktree)).toBe(false);
    expect(branchExists(branch)).toBe(false);
    const { fires, worktreesLeft } = await listed();
    expect(fires[0].worktree).toEqual({ state: 'removed' });
    expect(worktreesLeft).toBe(0);
    expect((await starter.preview(fire.childThreadId!, { workflow: 'auto', defaultProfile: 'std', workspace: 'new', baseBranch: 'main', request: 'Again' })).previousWorktree)
      .toBeNull();
    // Its conversation and what was said in it stay.
    expect(harness.db.prepare('SELECT COUNT(*) FROM sessions WHERE task_id = ?').pluck().get(fire.childThreadId)).toBe(1);
  });

  it.each([
    ['a commit', 'has_commits', (worktree: string) => { git(worktree, 'commit', '--allow-empty', '-m', 'work'); }],
    ['a file of its own', 'uncommitted_changes', (worktree: string) => { fs.writeFileSync(path.join(worktree, 'note.txt'), 'x'); }],
    ['an ignored file of its own', 'ignored_files', (worktree: string) => { fs.writeFileSync(path.join(worktree, '.env'), 'x'); }],
    ['another branch checked out', 'not_on_branch', (worktree: string) => { git(worktree, 'switch', '-c', 'elsewhere'); }],
    ['a repository inside an ignored folder', 'nested_repository', (worktree: string) => {
      fs.mkdirSync(path.join(worktree, 'built'));
      git(path.join(worktree, 'built'), 'init');
    }],
    ['a base made again without the commit it started at', 'check_failed', () => {
      git(fixture.project, 'commit', '--amend', '--allow-empty', '-m', 'made again');
    }],
    ['a commit made on no branch', 'loose_commits', (worktree: string) => {
      const branch = git(worktree, 'branch', '--show-current').trim();
      git(worktree, 'switch', '--detach');
      git(worktree, 'commit', '--allow-empty', '-m', 'on no branch');
      git(worktree, 'switch', branch);
    }],
    ['a commit amended away, though the base took what replaced it', 'loose_commits', (worktree: string) => {
      git(worktree, 'commit', '--allow-empty', '-m', 'work');
      git(worktree, 'commit', '--amend', '--allow-empty', '-m', 'said better');
      git(fixture.project, 'merge', '--ff-only', git(worktree, 'rev-parse', 'HEAD').trim());
    }],
    ['a commit its branch was reset away from', 'loose_commits', (worktree: string) => {
      git(worktree, 'commit', '--allow-empty', '-m', 'reset away');
      git(worktree, 'reset', '--hard', 'HEAD~1');
    }],
  ])('is kept with %s', async (_what, code, change) => {
    const { fire, worktree, branch } = await atWork();
    beforeTheLook(() => change(worktree));
    await finish(fire);
    // What may be another way a moment later is tried for a while first.
    if (code === 'check_failed') {
      await hub.parts.cleanup.recover();
      world.now += 11 * 60_000;
    }
    await looked(fire.id, 'kept');
    expect(fireOf(fire.id).cleanup).toMatchObject({ state: 'kept', code });
    expect(fs.existsSync(worktree)).toBe(true);
    expect(branchExists(branch)).toBe(true);
    expect((await listed()).worktreesLeft).toBe(1);
  });

  it('is removed though the base branch has gone on meanwhile', async () => {
    const { fire, worktree, branch } = await atWork();
    beforeTheLook(() => git(fixture.project, 'commit', '--allow-empty', '-m', 'the base goes on'));
    await finish(fire);
    await looked(fire.id, 'removed');
    expect(fs.existsSync(worktree)).toBe(false);
    expect(branchExists(branch)).toBe(false);
  });

  it('leaves a branch of the name that was there before the run', async () => {
    const original = RemoteWorktreeService.prototype.create;
    vi.spyOn(RemoteWorktreeService.prototype, 'create').mockImplementation(async function (this: RemoteWorktreeService, ...args) {
      const [, taskId, slug] = args;
      git(fixture.project, 'branch', `task/g2-${taskId}-${slug}`, 'main');
      return original.apply(this, args);
    });
    const { fire, worktree, branch } = await atWork();
    await finish(fire);
    await looked(fire.id, 'removed');
    expect(fs.existsSync(worktree)).toBe(false);
    expect(branchExists(branch)).toBe(true);
  });

  it('is not said to be removed when something is at its place again', async () => {
    const original = RemoteWorktreeService.prototype.removeIfClean;
    vi.spyOn(RemoteWorktreeService.prototype, 'removeIfClean').mockImplementationOnce(async function (this: RemoteWorktreeService, dir, target, branchStays) {
      const kept = await original.call(this, dir, target, branchStays);
      fs.mkdirSync(target);
      return kept;
    });
    const { fire, worktree } = await atWork();
    await finish(fire);
    await looked(fire.id, 'kept');
    expect(fireOf(fire.id).cleanup).toMatchObject({ code: 'unconfirmed', detail: worktree });
    expect(worktreeOf(fire.runId!)).toBe(worktree);
  });

  it('is said to be partly removed when git is cut off after deleting some of it', async () => {
    vi.spyOn(RemoteWorktreeService.prototype, 'removeIfClean').mockImplementationOnce(async (_dir, target) => {
      fs.rmSync(path.join(target, 'kept.txt'));
      throw new Error('the command timed out');
    });
    const { fire, worktree } = await atWork();
    await finish(fire);
    await looked(fire.id, 'kept');
    expect(fireOf(fire.id).cleanup).toMatchObject({ code: 'partly_removed', detail: worktree });
  });

  it('is tried again when git is cut off before it deleted anything', async () => {
    vi.spyOn(RemoteWorktreeService.prototype, 'removeIfClean').mockRejectedValueOnce(new Error('the command timed out'));
    const { fire, worktree } = await atWork();
    await finish(fire);
    await looked(fire.id, 'removed');
    expect(fs.existsSync(worktree)).toBe(false);
  });

  it('refuses the deletion of its thread as partly removed once it has lost its .git', async () => {
    const { fire, worktree } = await atWork();
    hub.parts.cleanup.close();
    await finish(fire);
    fs.rmSync(path.join(worktree, '.git'));
    await execution.runner.stopAndLetGo(fire.childThreadId!);
    expect(await hub.parts.worktrees.removeStepsWorktreeOf({ taskId: fire.childThreadId! }))
      .toMatchObject({ code: 'partly_removed', path: worktree, detail: worktree });
  });

  it('says a conversation of a cleared run has lost its folder', async () => {
    const { fire } = await atWork();
    await finish(fire);
    await looked(fire.id, 'removed');
    const sessionId = harness.db.prepare('SELECT id FROM sessions WHERE task_id = ?').pluck().get(fire.childThreadId) as number;
    await expect(harness.sessions.service.send(sessionId, { id: randomUUID(), text: 'and now?', kind: 'typed' }))
      .rejects.toMatchObject({ code: 'folder_removed' });
  });

  it('lists the runs without waiting for a folder that does not answer', async () => {
    const { fire, worktree } = await atWork();
    hub.parts.cleanup.close();
    await finish(fire);
    const stat = vi.spyOn(LocalFileOps.prototype, 'stat').mockImplementation(() => new Promise<never>(() => {}));
    expect((await listed()).worktreesLeft).toBe(1);
    expect(stat).toHaveBeenCalledWith(`${worktree}.in-use-check`);
  });

  it('is kept, and not said to be removed, while it is under the name of a check it could not be renamed back from', async () => {
    const rename = LocalFileOps.prototype.rename;
    const stuck = vi.spyOn(LocalFileOps.prototype, 'rename').mockImplementation(async function (this: LocalFileOps, from, to) {
      if (from.endsWith('.in-use-check')) throw new Error('a process has it open');
      return rename.call(this, from, to);
    });
    vi.spyOn(RemoteWorktreeService.prototype, 'removeIfClean').mockImplementationOnce(async (_dir, target) => {
      fs.renameSync(target, `${target}.in-use-check`);
      throw new Error(`${target} could not be renamed back`);
    });
    const { fire, worktree, branch } = await atWork();
    await finish(fire);
    await looked(fire.id, 'kept');
    const aside = `${worktree}.in-use-check`;
    expect(fireOf(fire.id).cleanup).toMatchObject({ code: 'moved_aside', detail: aside });
    // A hub started again, and the look of a person's removal, say the same.
    hub = await restartAutomationHub(world, hub);
    await hub.parts.cleanup.recover();
    expect(fireOf(fire.id).cleanup).toMatchObject({ state: 'kept', code: 'moved_aside' });
    expect(branchExists(branch)).toBe(true);
    expect((await listed()).worktreesLeft).toBe(1);

    // Once it can be renamed back it is judged anew.
    stuck.mockRestore();
    await looked(fire.id, 'removed');
    expect([fs.existsSync(worktree), fs.existsSync(aside), branchExists(branch)]).toEqual([false, false, false]);
  });

  it('refuses to delete the automation while a removal of one of its folders goes on', async () => {
    let reached = false;
    let letGo!: () => void;
    const original = RemoteWorktreeService.prototype.removeIfClean;
    vi.spyOn(RemoteWorktreeService.prototype, 'removeIfClean').mockImplementationOnce(async function (this: RemoteWorktreeService, dir, target, branchStays) {
      reached = true;
      await new Promise<void>((resolve) => { letGo = resolve; });
      return original.call(this, dir, target, branchStays);
    });
    const { fire } = await atWork();
    await finish(fire);
    await until(() => {
      void hub.parts.cleanup.recover();
      return reached;
    }, 'the removal to be under way', 60_000);

    const refused = await hub.app.inject({ method: 'DELETE', url: `/api/automations/${automationId}` });

    expect([refused.statusCode, refused.json().code]).toEqual([409, 'worktree_cleanup_running']);
    expect(fireOf(fire.id).cleanup!.state).toBe('removing');
    letGo();
    await looked(fire.id, 'removed');
    expect((await hub.app.inject({ method: 'DELETE', url: `/api/automations/${automationId}` })).statusCode).toBe(200);
  });

  it.each([
    ['gone', (record: string) => fs.rmSync(record)],
    ['empty', (record: string) => fs.writeFileSync(record, '')],
  ])('is kept when the record of its HEAD is %s, which git would answer for from the branch', async (_what, spoil) => {
    const { fire, worktree } = await atWork();
    beforeTheLook(() => spoil(path.resolve(worktree, git(worktree, 'rev-parse', '--git-path', 'logs/HEAD').trim())));
    await finish(fire);
    await until(() => fireOf(fire.id).cleanup?.state !== 'removing', 'a look', 60_000);
    await hub.parts.cleanup.recover();
    world.now += 11 * 60_000;
    await looked(fire.id, 'kept');
    expect(fireOf(fire.id).cleanup).toMatchObject({ code: 'check_failed', detail: 'HEAD reflog' });
    expect(fs.existsSync(worktree)).toBe(true);
  });

  it('is removed with its branch when the run only took the base in', async () => {
    const { fire, worktree, branch } = await atWork();
    beforeTheLook(() => {
      git(fixture.project, 'commit', '--allow-empty', '-m', 'the base goes on');
      git(worktree, 'merge', '--ff-only', 'main');
    });
    await finish(fire);
    await looked(fire.id, 'removed');
    expect(fs.existsSync(worktree)).toBe(false);
    expect(branchExists(branch)).toBe(false);
  });

  it('is not removed with its thread while a commit in it is on no branch', async () => {
    const { fire, worktree } = await atWork();
    hub.parts.cleanup.close();
    await finish(fire);
    const branch = git(worktree, 'branch', '--show-current').trim();
    git(worktree, 'switch', '--detach');
    git(worktree, 'commit', '--allow-empty', '-m', 'on no branch');
    git(worktree, 'switch', branch);
    await execution.runner.stopAndLetGo(fire.childThreadId!);

    expect(await hub.parts.worktrees.removeStepsWorktreeOf({ taskId: fire.childThreadId! }))
      .toMatchObject({ code: 'loose_commits', path: worktree, detail: expect.stringMatching(/^[0-9a-f]{8}$/) });
    expect(fs.existsSync(worktree)).toBe(true);
  });

  it.each([
    ['amend', (worktree: string) => { git(worktree, 'commit', '--amend', '--allow-empty', '-m', 'said better'); }],
    ['pull --rebase', (worktree: string, branch: string) => {
      git(fixture.project, 'commit', '--allow-empty', '-m', 'the base goes on');
      git(worktree, 'pull', '--rebase', fixture.project, 'main');
      git(worktree, 'push', '--force', 'origin', branch);
    }],
    ['reset --soft and one commit', (worktree: string) => {
      git(worktree, 'reset', '--soft', 'HEAD~1');
      git(worktree, 'commit', '--allow-empty', '-m', 'all in one');
    }],
  ])('is removed with its thread after %s of pushed work, and the commit before stays readable', async (_what, rewrite) => {
    const origin = path.join(fixture.root, 'origin.git');
    git(fixture.root, 'init', '--bare', origin);
    git(fixture.project, 'remote', 'add', 'origin', origin);
    const { fire, worktree, branch } = await atWork();
    hub.parts.cleanup.close();
    await finish(fire);
    git(worktree, 'commit', '--allow-empty', '-m', 'work');
    const before = git(worktree, 'rev-parse', 'HEAD').trim();
    git(worktree, 'push', 'origin', branch);
    rewrite(worktree, branch);
    git(worktree, 'push', '--force', 'origin', branch);
    await execution.runner.stopAndLetGo(fire.childThreadId!);

    expect(await hub.parts.worktrees.removeStepsWorktreeOf({ taskId: fire.childThreadId! })).toBeNull();
    expect(fs.existsSync(worktree)).toBe(false);
    expect(git(fixture.project, 'cat-file', '-t', before).trim()).toBe('commit');
    expect(git(fixture.project, 'log', '-g', '--format=%H', `refs/heads/${branch}`)).toContain(before);
  });

  it('is kept when a pull request is on record, though the branch holds no commit', async () => {
    const { fire, worktree } = await atWork();
    harness.db.prepare("UPDATE runs SET pr_url = 'https://example.invalid/pr/1' WHERE id = ?").run(fire.runId);
    await finish(fire);
    await looked(fire.id, 'kept');
    expect(fireOf(fire.id).cleanup!.code).toBe('has_pull_request');
    expect(fs.existsSync(worktree)).toBe(true);
  });

  it('is kept when a window was opened in it before it was looked at', async () => {
    const { fire, worktree } = await atWork();
    new SqliteWindowRepository(harness.db).add({
      ownerType: 'project', projectId: 1, taskId: null, serverName: 'local', tmuxTarget: 'azito:1', windowType: 'terminal', label: 'look',
      isPrimary: false, workerType: null, workerModel: null, agentSessionId: null, launchCommand: null, workingDirectory: worktree,
      paneLayout: null, sleeping: false,
    });
    await finish(fire);
    await looked(fire.id, 'kept');
    expect(fireOf(fire.id).cleanup!.code).toBe('in_use_elsewhere');
    expect(fs.existsSync(worktree)).toBe(true);
  });

  it('is left alone for a run that was stopped', async () => {
    const { fire, worktree } = await atWork();
    await execution.runner.stop({ taskId: fire.childThreadId!, runId: fire.runId! });
    await until(() => fireOf(fire.id).state === 'ended', 'the fire to end', 60_000);
    await hub.parts.cleanup.recover();
    expect(fireOf(fire.id).cleanup).toBeNull();
    expect(fs.existsSync(worktree)).toBe(true);
  });

  it('is left alone for a fire that ended before this was kept', async () => {
    const { fire, worktree } = await atWork();
    hub.parts.cleanup.close();
    await finish(fire);
    harness.db.prepare('UPDATE automation_fires SET worktree_cleanup = NULL').run();
    hub = await restartAutomationHub(world, hub);
    await hub.parts.cleanup.recover();
    expect(fireOf(fire.id).cleanup).toBeNull();
    expect(fs.existsSync(worktree)).toBe(true);
    expect((await listed()).worktreesLeft).toBe(1);
    // Removed by hand, it is no longer counted once the folders are looked for again.
    await removeWorktree(fire.childThreadId!, worktree);
    world.now += 31_000;
    await vi.waitFor(async () => expect((await listed()).worktreesLeft).toBe(0), { timeout: 30_000 });
  });

  /** The hub goes away while git removes the folder: `before` is how far git got. */
  async function cutOff(cutState: 'removed' | 'kept', before: (worktree: string) => void) {
    let reached = false;
    const spy = vi.spyOn(RemoteWorktreeService.prototype, 'removeIfClean').mockImplementation(async (_dir, target) => {
      before(target);
      reached = true;
      return new Promise<never>(() => {});
    });
    const made = await atWork();
    await finish(made.fire);
    await until(() => {
      void hub.parts.cleanup.recover();
      return reached;
    }, 'the removal to be under way', 60_000);
    expect(fireOf(made.fire.id).cleanup!.state).toBe('removing');
    spy.mockRestore();
    hub = await restartAutomationHub(world, hub);
    await looked(made.fire.id, cutState);
    return made;
  }

  it('is judged anew after a hub went away before anything of it was deleted', async () => {
    const { fire, worktree, branch } = await cutOff('removed', () => {});
    expect(fireOf(fire.id).cleanup!.state).toBe('removed');
    expect([fs.existsSync(worktree), branchExists(branch)]).toEqual([false, false]);
  });

  it('is not touched after a hub went away leaving part of it', async () => {
    const { fire, worktree, branch } = await cutOff('kept', (target) => { fs.rmSync(path.join(target, 'kept.txt')); });
    expect(fireOf(fire.id).cleanup).toMatchObject({ state: 'kept', code: 'partly_removed', detail: worktree });
    expect(fs.existsSync(path.join(worktree, '.gitignore'))).toBe(true);
    expect(fs.existsSync(path.join(worktree, 'kept.txt'))).toBe(false);
    expect(branchExists(branch)).toBe(true);
    expect((await listed()).worktreesLeft).toBe(1);
  });

  it('is said to be removed once what was left of it is gone', async () => {
    const { fire, worktree, branch } = await cutOff('kept', (target) => { fs.rmSync(path.join(target, 'kept.txt')); });
    fs.rmSync(worktree, { recursive: true, force: true });
    await looked(fire.id, 'removed');
    expect(branchExists(branch)).toBe(false);
    expect(git(fixture.project, 'worktree', 'list')).not.toContain(path.basename(worktree));
  });

  it('says nothing more of a partly removed folder once a run started since has its place', async () => {
    const { fire, worktree } = await cutOff('kept', (target) => { fs.rmSync(path.join(target, 'kept.txt')); });
    // No look is left over from before the folder goes.
    await hub.parts.cleanup.recover();
    fs.rmSync(worktree, { recursive: true, force: true });
    git(fixture.project, 'worktree', 'prune');
    await handedOver((await begin(fire.childThreadId!, { workflow: 'auto', request: 'Again' })).id, 'plan');
    await hub.parts.cleanup.recover();
    expect(fireOf(fire.id).cleanup).toBeNull();
    expect(fs.existsSync(worktree)).toBe(true);
  });

  it('says nothing of a folder a run started since has, after a hub went away', async () => {
    let reached = false;
    vi.spyOn(RemoteWorktreeService.prototype, 'removeIfClean').mockImplementationOnce(() => {
      reached = true;
      return new Promise<never>(() => {});
    });
    const { fire, worktree } = await atWork();
    await finish(fire);
    await until(() => {
      void hub.parts.cleanup.recover();
      return reached;
    }, 'the removal to be under way', 60_000);
    await begin(fire.childThreadId!, { workflow: 'auto', workspace: 'continue', request: 'Go on' });
    hub = await restartAutomationHub(world, hub);
    await hub.parts.cleanup.recover();
    expect(fireOf(fire.id).cleanup).toBeNull();
    expect(fs.existsSync(path.join(worktree, 'kept.txt'))).toBe(true);
  });

  it('has its registration and branch tidied after a hub went away with the folder gone', async () => {
    const { fire, worktree, branch } = await cutOff('removed', (target) => { fs.rmSync(target, { recursive: true, force: true }); });
    expect(fireOf(fire.id).cleanup!.state).toBe('removed');
    expect(git(fixture.project, 'worktree', 'list')).not.toContain(path.basename(worktree));
    expect(branchExists(branch)).toBe(false);
  });
});
