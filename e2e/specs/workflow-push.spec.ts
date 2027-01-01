// The push step of `dev-standard` from the screen of a phone: the agent pushes and opens no pull request, is told, opens
// it, and only then is the step done. A real hub, a scripted `claude`, an `origin` on disk and a made-up GitHub.
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000, viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });

let hub: ChatHub;
let github: http.Server;
let githubUrl: string;
let origin: string;
/** The branches a pull request is open for. */
const opened: string[] = [];
let threadId: number;
const post = <T,>(url: string, body: object) => hub.harness.api<T>(url, { method: 'POST', body: JSON.stringify(body) });

const pullOf = (branch: string) => ({
  number: 1, title: 'made', state: 'open', html_url: `${githubUrl}/o/r/pull/1`,
  head: { ref: branch, repo: { id: 1 } }, base: { ref: 'main', repo: { id: 1 } },
});

test.beforeAll(async () => {
  github = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://github');
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      if (req.method === 'POST' && url.pathname === '/open') opened.push(body);
      const head = url.searchParams.get('head')?.replace(/^o:/, '');
      res.setHeader('Content-Type', 'application/json');
      // The registered repository has what `origin` has.
      const branch = /^\/api\/v3\/repos\/o\/r\/branches\/(.+)$/.exec(url.pathname)?.[1];
      if (branch) {
        const sha = execFileSync('git', ['-C', origin, 'rev-parse', `refs/heads/${decodeURIComponent(branch)}`], { encoding: 'utf8' }).trim();
        res.end(JSON.stringify({ commit: { sha } }));
        return;
      }
      res.end(JSON.stringify(url.pathname === '/api/v3/repos/o/r/pulls' && head && opened.includes(head) ? [pullOf(head)] : []));
    });
  });
  await new Promise<void>((resolve) => github.listen(0, '127.0.0.1', resolve));
  githubUrl = `http://127.0.0.1:${(github.address() as AddressInfo).port}`;

  hub = await startChatHub();
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', ...args]);
  origin = path.join(hub.harness.rootDir, 'origin.git');
  git(hub.harness.rootDir, 'init', '--bare', '-b', 'main', origin);
  git(hub.projectDir, 'init', '-b', 'main');
  git(hub.projectDir, 'commit', '--allow-empty', '-m', 'first');
  git(hub.projectDir, 'remote', 'add', 'origin', origin);
  git(hub.projectDir, 'push', 'origin', 'main');
  await post('/sessions/trust', { projectId: hub.projectId, serverName: 'local', path: hub.projectDir });
  await post('/execution-profiles', { name: 'std', label: '標準', harness: 'claude', model: null, effort: null, permissionMode: 'bypassPermissions', extraArgs: [] });
  // No token: the hub cannot open the pull request itself, so the agent is asked to.
  await post(`/projects/${hub.projectId}/repositories`, { url: `${githubUrl}/o/r`, provider: 'github', owner: 'o', repo_name: 'r' });
  threadId = (await post<{ id: number }>('/threads', { title: '一覧を絞り込む', projectId: hub.projectId })).id;
});
test.afterAll(async () => {
  await hub?.stop();
  github?.close();
});

async function openThread(page: Page): Promise<void> {
  await page.addInitScript(([token, id]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
    const tab = { id: `thread:${id}`, kind: 'thread', title: null, openerId: null, data: { threadId: Number(id) } };
    localStorage.setItem('azito.frame.next.tabs', JSON.stringify({ v: 1, tabs: [tab], activeId: tab.id }));
  }, [hub.harness.uiToken, String(threadId)] as const);
  await page.goto(hub.harness.baseUrl);
}

test('is told that no pull request is open, and is done once it is', async ({ page }) => {
  test.setTimeout(240_000);
  await openThread(page);
  await page.getByRole('button', { name: 'スレッドのメニュー' }).tap();
  await page.getByRole('menuitem', { name: 'ワークフローを始める' }).or(page.getByRole('button', { name: 'ワークフローを始める' })).tap();
  const dialog = page.getByRole('dialog', { name: 'ワークフローを始める' });
  await dialog.getByRole('combobox', { name: 'ワークフロー' }).selectOption({ label: '開発の標準' });
  await dialog.getByRole('textbox', { name: '依頼文' }).fill(`phase:plan ship:made open-pr:${githubUrl}/open`);
  // `origin` is a folder here: the start says so, and nothing of who opens a pull request.
  await expect(dialog.getByText('origin はこのマシンのフォルダーです。', { exact: false })).toBeVisible();
  await dialog.getByRole('button', { name: '始める', exact: true }).tap();
  await expect(dialog).toBeHidden();

  // The plan is approved, as `dev-standard` asks.
  await page.getByRole('button', { name: '確認の項目を開く' }).tap({ timeout: 90_000 });
  await page.getByRole('radio', { name: '承認する' }).tap();
  await page.getByRole('button', { name: '送る', exact: true }).tap();
  await page.goBack();
  // The review has a conversation of its own, and its skill does not carry the request the script reads its words from:
  // it ends without a report, and a person lets the run go on.
  await expect(page.getByText('「レビュー」の確認')).toBeVisible({ timeout: 90_000 });
  await page.getByRole('button', { name: '開く', exact: true }).tap();
  await page.getByRole('radio', { name: '承認する' }).tap();
  await page.getByRole('button', { name: '送る', exact: true }).tap();

  const runs = () => hub.harness.api<Array<{ id: number; status: string }>>(`/tasks/${threadId}/runs`);
  await expect.poll(async () => (await runs())[0].status, { timeout: 180_000 }).toBe('review');
  const [{ id: runId }] = await runs();
  const run = await hub.harness.api<{ prUrl: string | null; steps: Array<{ id: string; status: string; partners: Array<{ pushCheck: string | null }> }> }>(
    `/threads/${threadId}/workflow-runs/${runId}`,
  );
  expect(run.steps.at(-1)).toMatchObject({ id: 'push', status: 'done', partners: [{ pushCheck: 'verified' }] });
  expect(run.prUrl).toBe(`${githubUrl}/o/r/pull/1`);
  expect(opened).toHaveLength(1);
});
