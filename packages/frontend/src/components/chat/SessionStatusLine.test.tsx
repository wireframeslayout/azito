// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import SessionStatusLine from './SessionStatusLine';
import type { ChatSession } from './sessionTypes';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, options?: { value?: string }) => (options?.value ? `${key} ${options.value}` : key);
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});
vi.mock('./useStartFolders', () => ({ useFolders: () => [], folderName: () => 'app' }));

const session = (over: Partial<ChatSession>) => ({ serverName: 'local', cwd: '/w/app', projectId: 1, model: null, permissionMode: 'default', applied: null, activity: 'idle', ...over }) as ChatSession;

it('never says it asks while the running agent does not', () => {
  render(<SessionStatusLine session={session({ activity: 'running', applied: { model: null, effort: null, permissionMode: 'bypassPermissions' } })} />);
  expect(screen.getByText('permission.bypassPermissions')).toBeInTheDocument();
  expect(screen.getByText('status.fromNextStart permission.default')).toBeInTheDocument();
});

it('says it cannot tell while something runs that is not known', () => {
  render(<SessionStatusLine session={session({ activity: 'running' })} />);
  expect(screen.getAllByText('status.checking')).toHaveLength(2);
});

it('shows the saved setting when nothing runs', () => {
  render(<SessionStatusLine session={session({})} />);
  expect(screen.getByText('permission.default')).toBeInTheDocument();
});
