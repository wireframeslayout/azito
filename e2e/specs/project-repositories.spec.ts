import { test, expect } from '../fixtures/test';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

test('a repository issue opens a removable thread reference on a 390px touch screen', async ({ app, harness }) => {
  await app.setViewportSize({ width: 390, height: 800 });
  await app.addInitScript(() => localStorage.setItem('azito.workspaceFrame', 'next'));
  const projectId = await harness.createProject('e2e-project-repositories');
  await harness.api(`/projects/${projectId}/repositories`, {
    method: 'POST',
    body: JSON.stringify({ url: 'https://github.com/acme/repo', provider: 'github', owner: 'acme', repo_name: 'repo' }),
  });
  await app.route(`**/api/projects/${projectId}/remote-issues?*`, (route) => route.fulfill({ json: {
    issues: [{ number: 12, title: 'E2E issue', body: 'Issue details', state: 'open', labels: [], user: { login: 'alice', avatarUrl: '' }, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', htmlUrl: 'https://github.com/acme/repo/issues/12' }],
    hasMore: false,
  } }));
  await app.route(`**/api/projects/${projectId}/remote-issues/12?*`, (route) => route.fulfill({ json: {
    number: 12, title: 'E2E issue', body: 'Issue details', state: 'open', labels: [], user: { login: 'alice', avatarUrl: '' }, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', htmlUrl: 'https://github.com/acme/repo/issues/12',
  } }));

  await app.goto(`${harness.baseUrl}/projects`);
  await app.getByText('e2e-project-repositories', { exact: true }).click();
  await app.getByRole('tab', { name: 'リポジトリ' }).click();
  await app.getByText('E2E issue').click();
  await app.getByRole('button', { name: 'このイシューでスレッドを始める' }).click();
  await expect(app.getByText(/acme\/repo#12.*E2E issue/)).toBeVisible();
  await app.getByRole('button', { name: '削除' }).click();
  await expect(app.getByText(/acme\/repo#12.*E2E issue/)).toHaveCount(0);
  await expect.poll(() => app.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
