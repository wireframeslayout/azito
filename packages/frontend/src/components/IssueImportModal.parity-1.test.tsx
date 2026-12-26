import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import IssueImportModal from './IssueImportModal';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api/client', () => ({ api: mocks.api, apiWithStatus: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('./Modal', () => ({ default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

const issue = (number: number) => ({ number, title: `issue ${number}`, body: null, state: 'open', labels: [], user: { login: 'u', avatarUrl: '' } });

it('P0785: 複数のリポジトリから選び、検索し、「さらに読み込む」で足し、押すと取り込む', async () => {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  mocks.api.mockImplementation(async (path: string) => {
    if (path.includes('/search')) return { issues: [issue(9)] };
    return { issues: [issue(path.includes('&page=2&') ? 2 : 1)], hasMore: !path.includes('&page=2&') };
  });
  const select = vi.fn();
  const repos = [{ id: 4, name: 'one', provider: 'github' }, { id: 5, name: 'two', provider: 'github' }];
  await act(async () => { render(<IssueImportModal open onClose={vi.fn()} projectId={1} repositories={repos} onSelect={select} />); });
  await act(async () => { fireEvent.change(screen.getByRole('combobox'), { target: { value: '5' } }); });
  expect(mocks.api).toHaveBeenLastCalledWith('/projects/1/remote-issues?repo_id=5&page=1&per_page=20');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'issues.import.loadMore' })); });
  expect(screen.getByText('issue 1')).toBeInTheDocument();
  expect(screen.getByText('issue 2')).toBeInTheDocument();
  const box = screen.getByRole('textbox');
  fireEvent.change(box, { target: { value: 'bug' } });
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
  expect(mocks.api).toHaveBeenLastCalledWith('/projects/1/remote-issues/search?repo_id=5&q=bug');
  fireEvent.click(screen.getByText('issue 9'));
  expect(select).toHaveBeenCalledWith(issue(9), repos[1]);
});
