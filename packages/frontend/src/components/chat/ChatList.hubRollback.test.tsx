// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { HUB_VERSION_HEADER } from '@azito/shared';
import i18n from '../../i18n';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import { HubVersionNotice } from '../system/HubVersionNotice';
import ChatList from './ChatList';

const channel = vi.hoisted(() => ({ refresh: () => {} }));
vi.mock('../../hooks/useNotificationChannel', () => ({
  useNotificationChannel: (handlers: { onConnected?: () => void }) => { channel.refresh = handlers.onConnected!; },
}));
vi.mock('./useStartFolders', () => ({ useFolders: () => [], folderName: () => 'app' }));

const session = { id: 1, number: 1, title: 'before the rollback', cwd: '/app', serverName: 'local', updatedAt: '2026-01-01 00:00:00', owner: 'chat', forkedFrom: null, parentId: null, schedules: [] };
/** What a hub from before this screen answers: no `schedules`, no version header. */
const { schedules: _schedules, ...older } = { ...session, title: 'from the older hub' };

const answer = (body: unknown, version: string | null) => new Response(JSON.stringify(body), {
  headers: version === null ? {} : { [HUB_VERSION_HEADER]: version },
});

beforeAll(async () => { await i18n.changeLanguage('ja'); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('ChatList when the hub is rolled back under it', () => {
  it('keeps the list it has and asks to reload, instead of drawing the older answer', async () => {
    let rolledBack = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/health') return answer({ version: 'v0.14.0-rc.6' }, null);
      return rolledBack ? answer([older], null) : answer([session], 'v0.15.0-rc.1');
    }));
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
    render(<HotkeyProvider><HubVersionNotice /><ChatList projectId={1} onOpen={() => {}} /></HotkeyProvider>);
    await screen.findByText('before the rollback');

    rolledBack = true;
    await act(async () => { channel.refresh(); });

    await screen.findByRole('dialog');
    expect(screen.getByText(i18n.t('common:hubVersion.reloadPlease'))).toBeInTheDocument();
    expect(screen.getByText('before the rollback')).toBeInTheDocument();
    expect(screen.queryByText('from the older hub')).toBeNull();
  });
});
