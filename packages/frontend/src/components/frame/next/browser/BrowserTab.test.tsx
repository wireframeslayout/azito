// @vitest-environment jsdom
// A browser tab with the real view: what stays of it while the view is taken down.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../../../i18n';
import BrowserTab from './BrowserTab';

interface FakeSocket {
  readyState: number;
  send(): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
  onerror: (() => void) | null;
  onclose: (() => void) | null;
}

const mocks = vi.hoisted(() => ({ sockets: [] as unknown[] }));

vi.mock('../../../../api/wsUrl', () => ({
  openSocket: (_params: unknown, handlers: { onSocket: (socket: unknown) => void }) => {
    const socket = { readyState: 1, send() {}, close() {}, onopen: null, onmessage: null, onerror: null, onclose: null };
    mocks.sockets.push(socket);
    handlers.onSocket(socket);
    return () => {};
  },
}));
vi.mock('../../../../api/contractClient', () => ({ callApi: vi.fn() }));
vi.mock('../../../../hooks/useAuthSelf', () => ({ useAuthSelf: () => ({ loading: false }), useIsReadOnly: () => false }));
vi.mock('../../../../hooks/useToast', () => ({ useToast: () => ({ showToast: () => {} }) }));

const socket = () => mocks.sockets.at(-1) as FakeSocket;
const tell = (message: object) => act(async () => { socket().onmessage!({ data: JSON.stringify(message) }); });
const data = { serverName: 'local', groupId: 'g1' };
const tabOf = (isVisible: boolean) => (
  <BrowserTab data={data} isVisible={isVisible} open={vi.fn()} close={vi.fn()} replace={vi.fn()} setData={vi.fn()} setTitle={vi.fn()} setDirty={vi.fn()} setWatched={vi.fn()} setHidesRow={vi.fn()} closeThrough={() => {}} />
);
const urlBar = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'URL' });

async function mount() {
  const view = render(tabOf(true));
  await act(async () => {});
  await act(async () => { socket().onopen!(); });
  await tell({ type: 'url', url: 'http://app/' });
  return view;
}
const hideAndShow = async (view: ReturnType<typeof render>) => {
  await act(async () => { view.rerender(tabOf(false)); });
  expect(screen.queryByRole('textbox', { name: 'URL' })).toBeNull();
  await act(async () => { view.rerender(tabOf(true)); });
  await act(async () => { socket().onopen!(); });
  await tell({ type: 'url', url: 'http://app/next' });
};

beforeEach(async () => {
  mocks.sockets.length = 0;
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('WebSocket', { OPEN: 1 });
  HTMLCanvasElement.prototype.getContext = () => null;
  HTMLElement.prototype.scrollIntoView = () => {};
  await i18n.changeLanguage('en');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('keeps what was typed in the URL bar while the view is away', async () => {
  const view = await mount();
  fireEvent.change(urlBar(), { target: { value: 'half typ' } });
  await hideAndShow(view);
  expect(urlBar().value).toBe('half typ');
});

it('shows the page\'s URL where nothing was left typed', async () => {
  const view = await mount();
  fireEvent.change(urlBar(), { target: { value: 'half typ' } });
  fireEvent.keyDown(urlBar(), { key: 'Escape' });
  await hideAndShow(view);
  expect(urlBar().value).toBe('http://app/next');
});

