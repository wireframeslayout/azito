import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ServersListPage from './ServersListPage';
import { ServerStatusProvider } from '../../hooks/useServerStatuses';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../../api/client', () => ({
  api: mocks.api,
  apiWithStatus: async (path: string) => ({ status: 200, body: await mocks.api(path) }),
}));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, o?: { count?: number }) => (o?.count === undefined ? key : `${key} ${o.count}`);
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../hooks/useNotificationChannel', () => ({ useNotificationChannel: () => {} }));
vi.mock('../workspace/ServerModals', () => ({ AddServerModal: () => null }));
vi.mock('./TopologyView', () => ({ default: () => null }));
vi.mock('./ServerCardList', () => ({ default: () => null }));

const SERVERS = [{ name: 'a', type: 'local' }, { name: 'b', type: 'agent' }, { name: 'c', type: 'agent' }];
const STATUS: Record<string, unknown> = { a: { status: 'online' }, b: { status: 'online', versionMatch: false }, c: { status: 'offline' } };
const asked = (path: string) => mocks.api.mock.calls.filter(([p]) => p === path).length;

async function open() {
  await act(async () => { render(<ServerStatusProvider><ServersListPage /></ServerStatusProvider>); });
}

beforeEach(() => {
  sessionStorage.clear();
  mocks.api.mockReset();
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  mocks.api.mockImplementation(async (path: string) => (path === '/servers' ? SERVERS : STATUS[path.split('/')[2]]));
});

describe('サーバー一覧', () => {
  it('P0918: オンライン・オフライン・エージェントが古い数のチップを出す', async () => {
    await open();
    expect(screen.getByText('list.onlineCount 2')).toBeInTheDocument();
    expect(screen.getByText('list.offlineCount 1')).toBeInTheDocument();
    expect(screen.getByText('list.outdatedCount 1')).toBeInTheDocument();
  });

  it('P0919: 「すべて再確認」で全サーバーの接続状態を確かめ直す', async () => {
    await open();
    const before = [asked('/servers'), asked('/servers/a/status'), asked('/servers/b/status'), asked('/servers/c/status')];
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /list\.recheckAll/ })); });
    expect([asked('/servers'), asked('/servers/a/status'), asked('/servers/b/status'), asked('/servers/c/status')]).toEqual(before.map((n) => n + 1));
  });
});
