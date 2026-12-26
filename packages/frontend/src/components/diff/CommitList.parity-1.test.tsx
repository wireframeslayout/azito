import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import CommitList from './CommitList';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../../api/client', () => ({ api: mocks.api, apiWithStatus: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

it('P0521: 短いハッシュ・件名・作者・相対時刻を並べ、選択中に印を付ける', async () => {
  mocks.api.mockResolvedValue([{ hash: 'abc123', shortHash: 'abc', author: 'dev', date: '2020-01-01T00:00:00Z', subject: 'fix it' }]);
  const select = vi.fn();
  await act(async () => { render(<CommitList serverName="srv" path="/w" baseBranch="main" selectedHash="abc123" onSelectCommit={select} />); });
  expect(mocks.api).toHaveBeenCalledWith('/servers/srv/git/commits?path=%2Fw&base=main');
  const row = screen.getByRole('listitem');
  for (const text of ['abc', 'fix it', 'dev']) expect(row).toHaveTextContent(text);
  expect(row.querySelectorAll('span')[2].textContent).toBeTruthy();
  expect(row.className).toBe('raised-surface');
  fireEvent.click(row);
  expect(select).toHaveBeenCalledWith('abc123');
});
