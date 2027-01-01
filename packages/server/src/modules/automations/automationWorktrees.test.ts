// The worktree of a fire that ended with its run done, over a real repository: removed when nothing would be lost, else kept.
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomationFireView, AutomationTrialPreview } from '@azito/contract';
import {
  execution, fixture, git, handedOver, harness, release, report, setUp, starter, tearDown, worktreeOf,
} from '../../app/testing/workflowStartHarness';
import { OPERATOR_PRINCIPAL } from '../../shared/auth/Principal';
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
    ['a base that has moved', 'check_failed', () => { git(fixture.project, 'commit', '--allow-empty', '-m', 'moved'); }],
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
    // Removed by hand, it is no longer counted.
    await execution.runner.stopAndLetGo(fire.childThreadId!);
    git(fixture.project, 'worktree', 'remove', worktree);
    expect((await listed()).worktreesLeft).toBe(0);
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

  it('is not touched after a hub went away leaving part of it', async () => {
    const { fire, worktree, branch } = await cutOff('kept', (target) => { fs.rmSync(path.join(target, 'kept.txt')); });
    expect(fireOf(fire.id).cleanup).toMatchObject({ state: 'kept', code: 'partly_removed', detail: worktree });
    expect(fs.existsSync(path.join(worktree, '.gitignore'))).toBe(true);
    expect(fs.existsSync(path.join(worktree, 'kept.txt'))).toBe(false);
    expect(branchExists(branch)).toBe(true);
    expect((await listed()).worktreesLeft).toBe(1);
  });

  it('has its registration and branch tidied after a hub went away with the folder gone', async () => {
    const { fire, worktree, branch } = await cutOff('removed', (target) => { fs.rmSync(target, { recursive: true, force: true }); });
    expect(fireOf(fire.id).cleanup!.state).toBe('removed');
    expect(git(fixture.project, 'worktree', 'list')).not.toContain(path.basename(worktree));
    expect(branchExists(branch)).toBe(false);
  });
});
