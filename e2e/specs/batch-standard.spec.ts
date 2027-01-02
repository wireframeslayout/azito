// The builtin `batch-standard` from the screen to its pull request, with the builtin `dev-standard` and `merge-fix` under
// it: two issues and a sub-thread are chosen and ordered, two of them conflict and are resolved, a person approves the
// review of the whole, and the hub opens the pull request. A real hub, a scripted `claude` (the skills are the user's,
// written for the script), an `origin` on disk and a made-up GitHub.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { answerWaiting, write } from '../fixtures/batch';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';
import { startFakeGitHub, type FakeGitHub } from '../fixtures/fakeGitHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000, viewport: { width: 1440, height: 900 } });

const TITLES = ['一覧の絞り込み @someone `x`', 'Closes #99 を直す'];
let hub: ChatHub;
let github: FakeGitHub;
let origin: string;
const get = <T,>(url: string) => hub.harness.api<T>(url);
const post = <T,>(url: string, body: object) => hub.harness.api<T>(url, { method: 'POST', body: JSON.stringify(body) });

const push = 'phase:plan {{task.pushTaskDescription}} {{task.description}} Use `{{sidekick.dir}}/scripts/push.sh`.';
const SKILLS: Record<string, string> = {
  'planning-default': 'phase:plan {{task.description}}',
  'implementing-default': 'phase:impl {{task.description}}',
  'reviewing-default': 'phase:plan',
  'testing-default': 'phase:plan',
  'pushing-default': push,
  'batch-review-default': 'phase:plan {{task.description}}',
};

test.beforeAll(async () => {
  hub = await startChatHub();
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args]);
  origin = path.join(hub.harness.rootDir, 'origin.git');
  github = await startFakeGitHub([
    { title: TITLES[0], body: 'commit:shared.txt=from-a ship:ship-a.txt' },
    { title: TITLES[1], body: 'commit:shared.txt=from-b ship:ship-b.txt' },
  ], origin);
  git(hub.harness.rootDir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(hub.projectDir, 'init', '-q', '-b', 'main');
  // The hub's home has none, and a merge of a batch is committed under one.
  git(hub.projectDir, 'config', 'user.name', 'e2e');
  git(hub.projectDir, 'config', 'user.email', 'e2e@example.invalid');
  write(path.join(hub.projectDir, 'shared.txt'), 'base\n');
  git(hub.projectDir, 'add', '-A');
  git(hub.projectDir, 'commit', '-qm', 'base');
  git(hub.projectDir, 'remote', 'add', 'origin', origin);
  git(hub.projectDir, 'push', '-q', 'origin', 'main');
  await post('/sessions/trust', { projectId: hub.projectId, serverName: 'local', path: hub.projectDir });
  await post('/execution-profiles', { name: 'std', label: '標準', harness: 'claude', model: null, effort: null, permissionMode: 'bypassPermissions', extraArgs: [] });
  // Two conversations at once beside the hub.
  await hub.harness.api('/servers/local/max-chats', { method: 'PUT', body: JSON.stringify({ maxChats: 2 }) });
  await post(`/projects/${hub.projectId}/repositories`, { url: github.url, provider: 'github', owner: 'o', repo_name: 'r', token: 'e2e-token' });
  for (const [name, body] of Object.entries(SKILLS)) {
    write(path.join(hub.harness.dataDir, 'sidekicks', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\n---\n${body}\n`);
  }
  // The real push script, for the run whose agent runs it.
  const script = path.join(hub.harness.dataDir, 'sidekicks', 'pushing-default', 'scripts', 'push.sh');
  write(script, fs.readFileSync(path.resolve(__dirname, '../../harness/sidekicks/pushing-default/scripts/push.sh'), 'utf8'));
  fs.chmodSync(script, 0o755);
});
test.afterAll(async () => {
  await hub?.stop();
  await github?.stop();
});

async function openThread(page: Page, threadId: number): Promise<void> {
  await page.addInitScript(([token, id]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
    const tab = { id: `thread:${id}`, kind: 'thread', title: null, openerId: null, data: { threadId: Number(id) } };
    if (!localStorage.getItem('azito.frame.next.tabs')) {
      localStorage.setItem('azito.frame.next.tabs', JSON.stringify({ v: 1, tabs: [tab], activeId: tab.id }));
    }
  }, [hub.harness.uiToken, String(threadId)] as const);
  await page.goto(hub.harness.baseUrl);
}

interface Progress {
  status: string;
  prUrl: string | null;
  steps: Array<{ id: string; status: string; items?: Array<{ threadId: number; state: string }> }>;
}

test('carries out two issues and a sub-thread and ends in one pull request', async ({ page }) => {
  test.setTimeout(900_000);
  const { id: parent } = await post<{ id: number }>('/threads', { title: '次の公開の分', projectId: hub.projectId });
  const { id: own } = await post<{ id: number }>(`/threads/${parent}/subthreads`, { title: '手元の作業' });
  await hub.harness.api(`/tasks/${own}`, { method: 'PUT', body: JSON.stringify({ description: 'commit:own.txt=own ship:ship-own.txt' }) });

  await openThread(page, parent);
  await page.getByRole('button', { name: 'スレッドのメニュー' }).click();
  await page.getByRole('menuitem', { name: 'ワークフローを始める' }).or(page.getByRole('button', { name: 'ワークフローを始める' })).click();
  const dialog = page.getByRole('dialog', { name: 'ワークフローを始める' });
  const card = (title: string) => dialog.locator('.batch-item').filter({ has: page.locator('.batch-item-title', { hasText: title }) });
  await dialog.getByRole('combobox', { name: 'ワークフロー' }).selectOption('batch-standard');

  await dialog.getByRole('button', { name: 'イシューから加える' }).click();
  const picker = page.getByRole('dialog', { name: 'イシューから加える' });
  for (const title of TITLES) await picker.getByRole('checkbox', { name: new RegExp(title.split(' ')[0]) }).check();
  await picker.getByRole('button', { name: '加える（2 件）' }).click();
  await expect(picker).toBeHidden();
  await card('手元の作業').locator('.batch-item-choice input').check();
  await expect(dialog.locator('.batch-item[data-chosen]')).toHaveCount(3);
  // The own one after both issues, which go at once and conflict.
  await card('手元の作業').getByRole('button', { name: /依頼文と順番/ }).click();
  for (const title of TITLES) await card('手元の作業').getByRole('checkbox', { name: title }).check();
  await dialog.getByRole('textbox', { name: /^まとめた後の依頼文/ }).fill('ship:batch.txt');
  await expect(dialog.getByRole('button', { name: '始める', exact: true })).toBeDisabled();
  const outside = dialog.getByRole('checkbox', { name: /内容を確かめました/ });
  await expect(outside).toHaveCount(2);
  for (const box of await outside.all()) await box.check();
  // `origin` is a folder and the registered repository another place: the hub opens the PR only once the branch is there.
  await expect(dialog.getByText('ハブが PR を作れるのは、作業の枝が登録したリポジトリにもある場合だけです。', { exact: false })).toBeVisible();
  await expect(dialog.getByText('サブスレッドごとの PR は作りません。まとめの PR は作れないことがあります。')).toBeVisible();
  await expect(dialog.getByText('PR の向き先: main', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '始める', exact: true }).click();
  await expect(dialog).toBeHidden();

  const runs = () => get<Array<{ id: number; status: string }>>(`/tasks/${parent}/runs`);
  await expect.poll(async () => (await runs()).length).toBe(1);
  const [{ id: runId }] = await runs();
  const progress = () => get<Progress>(`/threads/${parent}/workflow-runs/${runId}`);
  // The plans of the sub-threads, that of the fix among them, are approved as from the list of actions.
  const answered: string[] = [];
  const deadline = Date.now() + 600_000;
  for (;;) {
    const run = await progress();
    if (run.steps[1].status === 'confirm') break;
    if (Date.now() > deadline || run.status === 'failed') throw new Error(JSON.stringify(run));
    await answerWaiting(hub, answered);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  expect((await progress()).steps[0].items!.map((item) => item.state)).toEqual(['done', 'done', 'done']);
  // The review was told what is in, and which of them had a conflict fixed.
  expect(hub.heard('3 merged, 0 skipped', 'a conflict was fixed')).toBe(true);
  expect(github.pulls).toEqual([]);

  // The review of the whole is approved on the screen.
  await page.getByRole('button', { name: '確認の項目を開く' }).click({ timeout: 60_000 });
  await page.getByRole('radio', { name: '承認する' }).check();
  await page.getByRole('button', { name: '送る', exact: true }).click();

  await expect.poll(async () => (await progress()).status, { timeout: 240_000 }).toBe('review');
  expect(hub.heard('the hub opens it after the push')).toBe(true);
  expect(github.pulls).toHaveLength(1);
  const [pull] = github.pulls;
  expect(pull).toMatchObject({ base: 'main', title: '次の公開の分' });
  expect(pull.body).toContain('## Taken in (3)');
  expect(pull.body).toContain('`` 一覧の絞り込み @someone `x` ``');
  expect(pull.body).toContain('`Closes #99 を直す`');
  // Only the issues the sub-threads were made from are closed, not what a title says.
  expect(pull.body.split('\n').filter((line) => line.startsWith('Closes'))).toEqual(['Closes #1', 'Closes #2']);
  expect((await progress()).prUrl).not.toBeNull();
  // What went to `origin` holds the resolved work of all three.
  const shown = (file: string) => execFileSync('git', ['-C', origin, 'show', `${pull.head}:${file}`], { encoding: 'utf8' });
  expect(shown('shared.txt')).toBe('resolved\n');
  expect(shown('own.txt')).toBe('own\n');
});

/**
 * Approves only what this run is meant to ask: the plans, and once `review` says so the review of the whole. Anything else
 * that waits, a step that failed among them, fails the test.
 */
async function approveExpected(answered: string[], review: boolean): Promise<void> {
  const { items } = await get<{ items: Array<{ source: string; itemId: string; rev: string }> }>('/waiting-items');
  for (const item of items) {
    if (answered.includes(`${item.itemId}:${item.rev}`)) continue;
    if (item.source !== 'run_step') throw new Error(`Unexpected: ${JSON.stringify(item)}`);
    const { detail } = await get<{ detail: { stepId: string; reasons: string[]; question: string | null } }>(`/waiting-items/run_step/${item.itemId}`);
    const isReview = detail.stepId === 'review';
    if ((detail.stepId !== 'plan' && !isReview) || detail.reasons.length > 0 || detail.question !== null) {
      throw new Error(`Unexpected: ${JSON.stringify(detail)}`);
    }
    if (isReview && !review) continue;
    await post('/held-answers', { id: randomUUID(), source: item.source, itemId: item.itemId, rev: item.rev, openedDetail: true, answer: { action: 'approve' } });
    answered.push(`${item.itemId}:${item.rev}`);
  }
}

test('keeps leftovers out of the pull request of a repository with no .gitignore, takes the new sources in, and stops for neither', async ({ page }) => {
  test.setTimeout(900_000);
  const { id: parent } = await post<{ id: number }>('/threads', { title: '残りかす', projectId: hub.projectId });
  const items = [];
  for (const name of ['c', 'd']) {
    const { id } = await post<{ id: number }>(`/threads/${parent}/subthreads`, { title: name });
    const request = `commit:${name}.txt=${name} leave:__pycache__/${name}.pyc forgot:new_${name}.py run-push`;
    items.push({ threadId: id, request, after: [] });
  }
  const body = { workflow: 'batch-standard', defaultProfile: 'std', workspace: 'new', baseBranch: 'main', request: 'run-push', items };
  const preview = await post<{ fingerprint: string | null; problems: unknown[] }>(`/threads/${parent}/workflow-runs/preview`, body);
  expect(preview.problems).toEqual([]);
  const opened = github.pulls.length;
  const { run } = await post<{ run: { id: number } }>(`/threads/${parent}/workflow-runs`, { ...body, fingerprint: preview.fingerprint, requestId: randomUUID() });
  const progress = () => get<Progress>(`/threads/${parent}/workflow-runs/${run.id}`);

  const answered: string[] = [];
  const deadline = Date.now() + 600_000;
  const until = async (met: (now: Progress) => boolean, review: boolean): Promise<void> => {
    for (;;) {
      const now = await progress();
      if (met(now)) return;
      if (Date.now() > deadline || now.status === 'failed' || now.steps[0].items?.some((item) => item.state === 'confirm')) {
        throw new Error(JSON.stringify(now));
      }
      await approveExpected(answered, review);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  };
  await until((now) => now.steps[1].status === 'confirm', false);
  // Where the person approves the whole, what each sub-thread left out is to be read.
  await openThread(page, parent);
  await page.getByRole('tab', { name: 'ワークフロー' }).click();
  for (const name of ['c', 'd']) {
    await expect(page.locator('.batch-run-item').getByText(`__pycache__/${name}.pyc`)).toBeVisible({ timeout: 60_000 });
  }
  await until((now) => now.status === 'review', true);

  expect(github.pulls).toHaveLength(opened + 1);
  const files = execFileSync('git', ['-C', origin, 'ls-tree', '-r', '--name-only', github.pulls.at(-1)!.head], { encoding: 'utf8' }).split('\n');
  expect(files).toEqual(expect.arrayContaining(['c.txt', 'd.txt', 'new_c.py', 'new_d.py']));
  expect(files.filter((file) => file.endsWith('.pyc'))).toEqual([]);
});
