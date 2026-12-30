import { test, expect } from '../fixtures/test';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

test('a repository issue opens a removable thread reference on a 390px touch screen', async ({ app, harness }) => {
  await app.setViewportSize({ width: 390, height: 800 });
  await app.addInitScript(() => localStorage.setItem('azito.workspaceFrame', 'next'));
  const projectId = await harness.createProject('e2e-project-repositories');
  const root = process.cwd();
  await harness.api(`/projects/${projectId}/servers/local`, { method: 'PUT', body: JSON.stringify({ working_directory: root }) });
  await harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId, serverName: 'local', path: root }) });
  await harness.api(`/projects/${projectId}/repositories`, {
    method: 'POST',
    body: JSON.stringify({ url: 'https://gitlab.example.test/acme/repo', provider: 'gitlab', owner: 'acme', repo_name: 'repo' }),
  });
  let rejectMore = true;
  await app.route(`**/api/projects/${projectId}/remote-issues?*`, (route) => {
    const page = new URL(route.request().url()).searchParams.get('page');
    if (page === '2' && rejectMore) return route.fulfill({ status: 400, json: { error: 'continuation rejected' } });
    return route.fulfill({ json: {
      issues: page === '2' ? [] : [{ number: 12, title: 'E2E issue', body: 'Issue details', state: 'open', labels: [], user: { login: 'alice', avatarUrl: '' }, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', htmlUrl: 'https://gitlab.example.test/acme/repo/-/work_items/12' }],
      hasMore: page !== '2',
    } });
  });
  await app.route(`**/api/projects/${projectId}/remote-pulls?*`, (route) => route.fulfill({ json: {
    pullRequests: [{ number: 17, title: 'E2E pull request title', state: 'open', draft: false, labels: [], user: { login: 'alice', avatarUrl: '' }, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', htmlUrl: 'https://gitlab.example.test/acme/repo/-/merge_requests/17' }], hasMore: false,
  } }));
  let rejectDetail = true;
  await app.route(`**/api/projects/${projectId}/remote-issues/12?*`, (route) => rejectDetail
    ? route.fulfill({ status: 502, json: { error: 'upstream unavailable' } })
    : route.fulfill({ json: {
      number: 12, title: 'E2E issue', body: 'Issue details', state: 'open', labels: [], user: { login: 'alice', avatarUrl: '' }, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', htmlUrl: 'https://gitlab.example.test/acme/repo/-/work_items/12',
    } }));

  await app.goto(`${harness.baseUrl}/projects`);
  await app.getByText('e2e-project-repositories', { exact: true }).click();
  let projectReads = 0;
  let serverReads = 0;
  await app.route(`**/api/projects/${projectId}`, async (route) => { projectReads++; await route.continue(); });
  await app.route(`**/api/projects/${projectId}/servers`, async (route) => { serverReads++; await route.continue(); });
  await app.getByRole('tab', { name: 'リポジトリ' }).click();
  await expect.poll(() => projectReads).toBe(1);
  await expect.poll(() => serverReads).toBeLessThanOrEqual(2);
  await app.getByRole('button', { name: /プル|pull/i }).click();
  const pullTitle = app.getByText('E2E pull request title');
  await expect(pullTitle).toBeVisible();
  await expect.poll(() => pullTitle.evaluate((element) => {
    const expected = document.createElement('span');
    expected.style.color = 'var(--text)';
    document.body.append(expected);
    const expectedColor = getComputedStyle(expected).color;
    expected.remove();
    return getComputedStyle(element).color === expectedColor;
  })).toBe(true);
  await app.getByRole('button', { name: /issue|イシュー/i }).click();
  await app.getByRole('button', { name: 'さらに読み込む' }).click();
  const continuationError = app.getByRole('alert').filter({ hasText: 'continuation rejected' });
  await expect(continuationError).toBeVisible();
  await expect(app.getByRole('button', { name: 'さらに読み込む' })).toBeVisible();
  rejectMore = false;
  await continuationError.getByRole('button').click();
  await expect(continuationError).toHaveCount(0);
  const search = app.getByPlaceholder('Issueを検索...');
  await search.fill('retain this filter');
  await app.getByText('E2E issue').click();
  const detailError = app.getByRole('alert').filter({ hasText: 'upstream unavailable' });
  await expect(detailError).toBeVisible();
  rejectDetail = false;
  await detailError.getByRole('button').click();
  await expect(app.getByText('Issue details')).toBeVisible();
  await app.locator('[data-issue-back]').click();
  await expect(search).toHaveValue('retain this filter');
  await app.getByText('E2E issue').click();
  await expect(app.getByText('Issue details')).toBeVisible();
  await app.getByRole('button', { name: 'このイシューでスレッドを始める' }).click();
  await expect(app.getByText(/acme\/repo#12.*E2E issue/)).toBeVisible();
  const text = app.getByRole('textbox', { name: '最初の発言' });
  await text.fill('draft across issue tab changes');
  await app.getByRole('tab', { name: 'e2e-project-repositories' }).click();
  await app.getByRole('tab', { name: '新しいスレッド' }).click();
  await expect(text).toHaveValue('draft across issue tab changes');
  await expect(app.getByText(/acme\/repo#12.*E2E issue/)).toBeVisible();
  await app.reload();
  await expect(text).toHaveValue('draft across issue tab changes');
  await expect(app.getByText(/acme\/repo#12.*E2E issue/)).toBeVisible();
  await app.setViewportSize({ width: 1280, height: 800 });
  await app.getByRole('button', { name: '新しいスレッド を閉じる' }).click();
  await app.getByRole('complementary').getByRole('button', { name: '新しいスレッド' }).click();
  await expect(text).toHaveValue('draft across issue tab changes');
  await expect(app.getByText(/acme\/repo#12.*E2E issue/)).toHaveCount(0);
  await app.getByRole('tab', { name: 'e2e-project-repositories' }).click();
  await app.locator('[data-project-issue="12"]').click();
  await app.getByRole('button', { name: 'このイシューでスレッドを始める' }).click();
  await expect(text).toHaveValue('draft across issue tab changes');
  await expect(app.getByText(/acme\/repo#12.*E2E issue/)).toBeVisible();
  await app.setViewportSize({ width: 390, height: 800 });
  await app.getByRole('button', { name: '削除' }).click();
  await expect(app.getByText(/acme\/repo#12.*E2E issue/)).toHaveCount(0);
  await text.fill('send without issue');
  let lose = true;
  await app.route('**/api/threads', async (route) => {
    if (route.request().method() !== 'POST' || !lose) return route.continue();
    const response = await route.fetch();
    if (response.status() === 201) { lose = false; return route.abort(); }
    return route.fulfill({ response });
  });
  await app.getByRole('button', { name: '開始' }).click();
  await expect(app.getByRole('alert').filter({ hasText: '作れたか分かりません' })).toBeVisible();
  const threadCountAfterLostReply = (await harness.api<{ threads: unknown[] }>('/threads')).threads.length;
  await app.reload();
  await expect(text).toHaveValue('send without issue');
  await expect(app.getByText(/acme\/repo#12.*E2E issue/)).toHaveCount(0);
  await app.getByRole('button', { name: '開始' }).click();
  await expect.poll(async () => (await harness.api<{ threads: unknown[] }>('/threads')).threads.length).toBe(threadCountAfterLostReply);
  await expect.poll(() => app.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('a GitLab work item URL starts a thread and is saved as a URL reference', async ({ app, harness }) => {
  await app.addInitScript(() => localStorage.setItem('azito.workspaceFrame', 'next'));
  const projectId = await harness.createProject('e2e-gitlab-work-item');
  const root = process.cwd();
  await harness.api(`/projects/${projectId}/servers/local`, { method: 'PUT', body: JSON.stringify({ working_directory: root }) });
  await harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId, serverName: 'local', path: root }) });
  const url = 'https://gitlab.example.test/acme/repo/-/work_items/12';
  const issueTitle = '😀'.repeat(140);
  await harness.api(`/projects/${projectId}/repositories`, { method: 'POST', body: JSON.stringify({ url: 'https://gitlab.example.test/acme/repo', provider: 'gitlab', owner: 'acme', repo_name: 'repo' }) });
  await app.route(`**/api/projects/${projectId}/remote-issues?*`, (route) => route.fulfill({ json: {
    issues: [{ number: 12, title: issueTitle, body: null, state: 'open', labels: [], user: { login: 'alice', avatarUrl: '' }, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', htmlUrl: url }], hasMore: false,
  } }));
  await app.route(`**/api/projects/${projectId}/remote-issues/12?*`, (route) => route.fulfill({ json: {
    number: 12, title: issueTitle, body: null, state: 'open', labels: [], user: { login: 'alice', avatarUrl: '' }, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', htmlUrl: url,
  } }));
  let submitted: { issueReference?: { url?: string; title?: string } } | undefined;
  await app.route('**/api/threads', async (route) => {
    if (route.request().method() === 'POST') submitted = route.request().postDataJSON();
    return route.continue();
  });
  await app.goto(`${harness.baseUrl}/projects`);
  await app.getByText('e2e-gitlab-work-item', { exact: true }).click();
  await app.getByRole('tab', { name: 'リポジトリ' }).click();
  await app.locator('[data-project-issue="12"]').click();
  await app.getByRole('button', { name: 'このイシューでスレッドを始める' }).click();
  await app.getByRole('textbox', { name: '最初の発言' }).fill('start GitLab work item');
  const start = app.getByRole('button', { name: '開始' });
  await expect(start).toBeEnabled();
  await start.click();
  await expect.poll(() => submitted?.issueReference?.url).toBe(url);
  await expect.poll(() => submitted?.issueReference?.title?.length).toBeLessThanOrEqual(200);
  await expect.poll(async () => (await harness.api<{ threads: Array<{ id: number; title: string }> }>('/threads')).threads.find((thread) => thread.title.startsWith('😀'))?.id).toBeTruthy();
  const thread = (await harness.api<{ threads: Array<{ id: number; title: string }> }>('/threads')).threads.find((item) => item.title.startsWith('😀'))!;
  const references = await harness.api<Array<{ kind: string; target: { url?: string } }>>(`/threads/${thread.id}/references`);
  expect(references).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'url', target: { url } })]));
});
