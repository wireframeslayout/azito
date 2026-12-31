// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import i18n from '../../../i18n';
import ThreadFailureNotice from '../ThreadFailureNotice';
import type { ThreadArchive } from '../useThreadArchive';

vi.mock('../../frame/next/useOpenThread', () => ({ useOpenThread: () => vi.fn() }));
vi.mock('../../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
afterEach(cleanup);

it('says after archiving which worktrees were kept, why, and where they are', async () => {
  await i18n.changeLanguage('ja');
  const archive = {
    busy: null, failure: null, unknown: null, dismiss: vi.fn(),
    kept: [{ threadId: 612, path: '/p/.worktrees/g2-612', reason: 'it holds ignored files', code: 'ignored_files', detail: '.env' }],
  } as unknown as ThreadArchive;
  render(<ThreadFailureNotice archive={archive} parent={null} />);
  expect(screen.getByText('作業フォルダーを残しました')).toBeInTheDocument();
  expect(screen.getByText('無視されているファイルが消えてしまうため、残しました（.env）。')).toBeInTheDocument();
  expect(screen.getByText('/p/.worktrees/g2-612')).toBeInTheDocument();
});
