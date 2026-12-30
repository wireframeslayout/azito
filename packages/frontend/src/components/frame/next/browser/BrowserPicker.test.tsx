// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../../../i18n';
import { callApiAt, callApiWithStatus } from '../../../../api/contractClient';
import { HotkeyProvider } from '../../../../hooks/useHotkeys';
import type { ThreadDetail } from '../../../threads/threadTypes';
import BrowserPicker from './BrowserPicker';

const mocks = vi.hoisted(() => ({
  servers: [] as { name: string; type: string }[],
  projects: {} as Record<string, string[]>,
  pages: {} as Record<string, { id: string; group: string; clientCount: number; url: string | null }[]>,
}));

vi.mock('../../../../api/contractClient', () => ({ callApiWithStatus: vi.fn(), callApiAt: vi.fn(), callApi: vi.fn() }));
vi.mock('../../../../hooks/useServerStatuses', () => ({
  useServerStatuses: () => ({ servers: mocks.servers, serversLoaded: true, serversError: null, refresh: async () => mocks.servers }),
}));
vi.mock('../../../../hooks/useNotificationChannel', () => ({ useNotificationChannel: () => {} }));

const open = vi.fn();
const close = vi.fn();
const thread = (projectId: number | null, subthreads: { projectId: number | null }[] = []) =>
  ({ id: 3, projectId, subthreads, conversationList: [] }) as unknown as ThreadDetail;
const mount = async (of = thread(1)) => {
  render(<HotkeyProvider><BrowserPicker thread={of} open={open} place="right" onClose={close} /></HotkeyProvider>);
  await act(async () => {});
};
const section = (name: string) => within(screen.getByRole('region', { name }));

beforeEach(async () => {
  mocks.servers = [{ name: 'local', type: 'local' }, { name: 'far', type: 'ssh' }, { name: 'hands', type: 'agent' }];
  mocks.projects = { 1: ['local'], 2: ['hands'] };
  mocks.pages = {};
  open.mockClear();
  close.mockClear();
  vi.mocked(callApiWithStatus).mockReset().mockImplementation(async (_route, args) => ({
    status: 200, body: mocks.projects[(args as { params: { id: string } }).params.id].map((serverName) => ({ serverName })),
  }) as never);
  vi.mocked(callApiAt).mockReset().mockImplementation(async (_route, path) => ({
    running: true, clientCount: 0, pages: mocks.pages[decodeURIComponent(String(path).split('server=')[1])] ?? [],
  }) as never);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  await i18n.changeLanguage('en');
});
afterEach(cleanup);

it('opens a new browser without asking with one server that has none', async () => {
  await mount();
  expect(open).toHaveBeenCalledExactlyOnceWith('browser', { serverName: 'local', groupId: expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/), made: true }, null, 'right');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('offers the browsers already open, an agent\'s marked, and opens the same one', async () => {
  mocks.pages = { local: [{ id: 't1', group: 'agent-1', clientCount: 0, url: 'http://app/' }] };
  await mount();
  expect(open).not.toHaveBeenCalled();
  expect(screen.getByText('Agent')).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /http:\/\/app\// })); });
  expect(open).toHaveBeenCalledWith('browser', { serverName: 'local', groupId: 'agent-1' }, null, 'right');
});

it('shows a server that has no browser with the reason, not to be chosen', async () => {
  mocks.projects = { 1: ['local', 'far', 'hands'] };
  await mount();
  expect(section('far').getByRole('button')).toBeDisabled();
  expect(section('far').getByText('A server of this kind has no browser')).toBeInTheDocument();
  expect(section('hands').getByRole('button', { name: /New page/ })).toBeEnabled();
});

it('offers the servers of every project a thread across projects works in', async () => {
  await mount(thread(null, [{ projectId: 1 }, { projectId: 2 }]));
  expect(screen.getAllByRole('region').map((region) => region.getAttribute('aria-label'))).toEqual(['local', 'hands']);
});

it('says why a thread with no project has none to open', async () => {
  await mount(thread(null));
  expect(screen.getByText(/has no project/)).toBeInTheDocument();
  expect(callApiWithStatus).not.toHaveBeenCalled();
});

it('says that the servers could not be read, and reads again', async () => {
  vi.mocked(callApiWithStatus).mockRejectedValueOnce(new Error('offline'));
  await mount();
  expect(screen.getByRole('alert')).toHaveTextContent('offline');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reload' })); });
  expect(open).toHaveBeenCalled();
});

it('opens the row that was pressed although the click comes to another', async () => {
  mocks.pages = { local: [{ id: 't1', group: 'first', clientCount: 0, url: 'http://first/' }] };
  await mount();
  fireEvent.pointerDown(screen.getByRole('button', { name: /first/ }), { pointerId: 1, pointerType: 'touch', isPrimary: true });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /New page/ })); });
  expect(open).toHaveBeenCalledExactlyOnceWith('browser', { serverName: 'local', groupId: 'first' }, null, 'right');
});

it('opens nothing by itself when the list read again has none any more', async () => {
  vi.useFakeTimers();
  mocks.pages = { local: [{ id: 't1', group: 'first', clientCount: 0, url: 'http://first/' }] };
  await mount();
  mocks.pages = {};
  await act(async () => { vi.advanceTimersByTime(31_000); });
  expect(open).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  vi.useRealTimers();
});
