// @vitest-environment jsdom
// The real terminal and the real container: what is counted is the sockets that are open at once.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../../i18n';
import { HotkeyProvider } from '../../../../hooks/useHotkeys';
import { isTerminalShown } from '../../../../lib/watchedTerminals';
import type { TabData } from '../tabs/tabTypes';
import TerminalTab from './TerminalTab';

const state = vi.hoisted(() => ({
  log: [] as string[],
  live: 0,
  most: 0,
  sockets: [] as { url: string; sent: string[]; readyState: number; onopen: (() => void) | null; onmessage: ((event: { data: string }) => void) | null }[],
  listing: [] as unknown[],
  readOnly: false,
  unreadable: false,
  mobile: false,
  typed: [] as ((data: string) => void)[],
  listed: vi.fn(),
  notice: null as null | ((name: string) => void),
}));

vi.mock('@xterm/xterm/css/xterm.css', () => ({}));
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options = {};
    textarea = document.createElement('textarea');
    open(parent: HTMLElement) { parent.appendChild(this.textarea); }
    focus() { this.textarea.focus(); }
    blur() { this.textarea.blur(); }
    get element() { return this.textarea; }
    onData(typed: (data: string) => void) { state.typed.push(typed); return { dispose() {} }; }
    write() {}
    dispose() {}
    loadAddon() {}
    attachCustomKeyEventHandler() {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }));
vi.mock('../../../../api/wsUrl', () => ({
  openSocket: (params: Record<string, string>, handlers: { onSocket: (socket: unknown) => void }) => {
    const url = params.windowId ? `w${params.windowId}.${params.pane}` : `ref.${params.pane}`;
    state.log.push(`open ${url}`);
    state.live += 1;
    state.most = Math.max(state.most, state.live);
    const socket = {
      url,
      sent: [] as string[],
      readyState: 1,
      onopen: null as (() => void) | null,
      onmessage: null as ((event: { data: string }) => void) | null,
      send(data: string) { this.sent.push(data); },
      close() {
        if (this.readyState !== 1) return;
        this.readyState = 3;
        state.live -= 1;
        state.log.push(`close ${url}`);
      },
    };
    state.sockets.push(socket);
    handlers.onSocket(socket);
    return () => {};
  },
}));
vi.mock('../../../../lib/fetchServerSessions', async (original) => ({
  ...await original<typeof import('../../../../lib/fetchServerSessions')>(),
  fetchSessionListing: async (name: string) => {
    state.listed(name);
    if (state.unreadable) throw new Error('unreachable');
    return { sessions: state.listing, unavailable: [] };
  },
  fetchSessionsOrUndefined: async () => undefined,
}));
vi.mock('../../../../api/contractClient', () => ({ callApiWithStatus: async () => ({ status: 200, body: { id: 1, name: 'P', windows: [] } }), callApiAt: async () => ({}) }));
vi.mock('../../../../hooks/useWorkspaceCatalog', () => ({
  useWorkspaceCatalog: () => ({ allProjects: [], allTasks: [], projectsLoaded: true, error: null, refresh: async () => {} }),
}));
vi.mock('../../../../hooks/useNotificationChannel', () => ({
  useNotificationChannel: (handlers: { onSessionsUpdated?: (name: string) => void }) => { if (handlers.onSessionsUpdated) state.notice = handlers.onSessionsUpdated; },
}));
vi.mock('../../../../hooks/useAuthSelf', () => ({ useAuthSelf: () => ({ loading: false }), useIsReadOnly: () => state.readOnly }));
vi.mock('../../../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../../../hooks/useAgentActivity', () => ({ useAgentActivity: () => ({ entries: new Map(), activityStatus: () => null }) }));
vi.mock('../../../../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ onOpenTask: null, onOpenTabSwitcher: null }) }));
vi.mock('../../../../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [{ name: 'local', defaultMux: 'tmux' }], statuses: {} }) }));
vi.mock('../../../../hooks/useIsMobile', () => ({ useIsMobile: () => state.mobile }));
vi.mock('../../../../hooks/useTerminalTheme', () => ({ useTerminalTheme: () => ({ xtermTheme: {} }) }));
vi.mock('../../../../hooks/useTmuxTouchScroll', () => ({ useTmuxTouchScroll: () => {} }));
vi.mock('../../../../hooks/useSupervisedLoadingOverlay', () => ({ useSupervisedLoadingOverlay: () => ({ mounted: false, markConnected: vi.fn(), dismiss: vi.fn() }) }));
vi.mock('../../../TerminalBackdrop', () => ({ default: () => null }));
vi.mock('../../../WindowStatusDropdown', async (original) => ({ ...await original<typeof import('../../../WindowStatusDropdown')>(), WindowStatusDropdown: () => null }));
vi.mock('../../../chat/ChatReturnButton', () => ({ default: () => null }));
vi.mock('../../../messages/panel/useMessagingView', () => ({ useMessagingView: () => ({ button: null, menuItem: null, dialog: null }) }));

const ref = '{"kind":"tmux","workspace":"main","window":"w"}';
const window7 = [{ name: 'main', windows: [{ index: 1, name: 'w', windowId: 7, ref, panes: [{ index: 0, ordinal: 1 }, { index: 1, ordinal: 2 }] }] }];
const byNumber = (pane = 1): TabData['terminal'] => ({ serverName: 'local', pane, windowId: 7 });
const byRef: TabData['terminal'] = { serverName: 'local', pane: 1, ref };

type Place = { data: TabData['terminal']; isVisible: boolean };
function Places({ places }: { places: Place[] }) {
  return (
    <HotkeyProvider>
      <textarea aria-label="chat" />
      {places.map((place, i) => (
        <div key={i} className="next-tab-panel" tabIndex={-1} data-testid={`panel-${i}`}>
          <TerminalTab data={place.data} isVisible={place.isVisible} open={vi.fn()} close={vi.fn()} replace={vi.fn()}
            setData={vi.fn()} setTitle={vi.fn()} setDirty={vi.fn()} setWatched={vi.fn()} setHidesRow={vi.fn()} closeThrough={() => {}} />
        </div>
      ))}
    </HotkeyProvider>
  );
}

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const openSockets = () => state.sockets.filter((s) => s.readyState === 1);
// A socket that was closed never says it opened.
const opened = () => act(async () => { openSockets().forEach((s) => s.onopen?.()); });
/** The first output of the pane: from here on the hub takes what is typed. */
const answered = () => act(async () => { openSockets().forEach((s) => s.onmessage?.({ data: '$ ' })); });
const type = (data: string) => act(async () => {
  fireEvent.keyDown(document.activeElement ?? document.body, { key: data });
  state.typed.at(-1)!(data);
});
async function mount(places: Place[]) {
  const view = render(<Places places={places} />);
  await settle();
  return { update: async (next: Place[]) => { view.rerender(<Places places={next} />); await settle(); }, view };
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  globalThis.window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as never;
  Object.assign(state, { log: [], live: 0, most: 0, sockets: [], listing: window7, readOnly: false, unreadable: false, mobile: false, typed: [], notice: null });
  state.listed.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe('the sockets of a terminal', () => {
  it('is one while it is seen, and none while it is not', async () => {
    const { update } = await mount([{ data: byNumber(), isVisible: true }]);
    expect(state.live).toBe(1);
    await update([{ data: byNumber(), isVisible: false }]);
    expect(state.live).toBe(0);
    await update([{ data: byNumber(), isVisible: true }]);
    expect(state.live).toBe(1);
    expect(state.most).toBe(1);
  });

  it('is one for two places of a window (by number and by name, or two tmux panes), and moves with "Show here"', async () => {
    await mount([{ data: byNumber(1), isVisible: true }, { data: byRef, isVisible: true }, { data: byNumber(2), isVisible: true }]);
    expect(state.live).toBe(1);
    const buttons = screen.getAllByRole('button', { name: 'Show here' });
    expect(buttons).toHaveLength(2);
    state.log.length = 0;
    await act(async () => { fireEvent.click(buttons[1]); });
    await settle();
    expect(state.live).toBe(1);
    expect(state.most).toBe(1);
    expect(state.log).toEqual(['close w7.1', 'open w7.2']);
  });

  it.each([['cannot be read', true], ['does not list the name', false]])('keeps a tab by name waiting where the listing %s: it may be the window another shows', async (_name, unreadable) => {
    state.unreadable = unreadable;
    state.listing = [];
    // One after the other: two terminals importing their modules at the very same time get the real ones here.
    const { update } = await mount([{ data: byNumber(), isVisible: true }, { data: byRef, isVisible: false }]);
    await update([{ data: byNumber(), isVisible: true }, { data: byRef, isVisible: true }]);
    expect(screen.getByText('Cannot check')).toBeInTheDocument();
    expect(state.live).toBe(1);

    state.unreadable = false;
    state.listing = window7;
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); await new Promise((resolve) => setTimeout(resolve, 1100)); });
    expect(screen.queryByText('Cannot check')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show here' })).toBeInTheDocument();
    expect(state.most).toBe(1);
  });

  it('asks for nothing and connects to nothing on a read-only device', async () => {
    state.readOnly = true;
    await mount([{ data: byNumber(), isVisible: true }]);
    expect(state.live).toBe(0);
    expect(state.listed).not.toHaveBeenCalled();
  });
});

describe('the keyboard', () => {
  const terminalTextarea = (i: number) => screen.getByTestId(`panel-${i}`).querySelector('textarea')!;
  const sent = () => state.sockets.flatMap((socket) => socket.sent).filter((data) => !data.startsWith('{'));
  async function atTheTerminal() {
    const view = await mount([{ data: byNumber(), isVisible: false }]);
    screen.getByTestId('panel-0').focus();
    await view.update([{ data: byNumber(), isVisible: true }]);
    await opened();
    return view;
  }

  it('stays where the person is typing, however often the terminal connects', async () => {
    const { update } = await mount([{ data: byNumber(), isVisible: false }]);
    screen.getByRole('textbox', { name: 'chat' }).focus();
    await update([{ data: byNumber(), isVisible: true }]);
    await opened();
    await answered();
    expect(screen.getByRole('textbox', { name: 'chat' })).toHaveFocus();
  });

  it('is not taken on a load, when the focus is nowhere', async () => {
    await mount([{ data: byNumber(), isVisible: true }]);
    await opened();
    await answered();
    expect(document.body).toHaveFocus();
  });

  it('goes to the terminal the person is at once it is connected, not before', async () => {
    await atTheTerminal();
    expect(screen.getByTestId('panel-0')).toHaveFocus();
    await answered();
    expect(terminalTextarea(0)).toHaveFocus();
    await type('a');
    expect(sent()).toEqual(['a']);
  });

  it('sends nothing of what was typed before the terminal was connected, nor what follows it', async () => {
    await atTheTerminal();
    await type('r');
    await answered();
    expect(sent()).toEqual([]);
    expect(terminalTextarea(0)).not.toHaveFocus();
  });

  it('lets go of a terminal that was pressed and typed into before it was connected', async () => {
    await atTheTerminal();
    terminalTextarea(0).focus();
    await type('r');
    expect(sent()).toEqual([]);
    await answered();
    expect(terminalTextarea(0)).not.toHaveFocus();
  });

  it.each([
    ['a paste', (textarea: Element) => fireEvent.paste(textarea, { clipboardData: { getData: () => 'rm' } })],
    // An on-screen keyboard names no key in `keydown`.
    ['an on-screen keyboard', (textarea: Element) => fireEvent(textarea, new InputEvent('beforeinput', { bubbles: true, data: 'r' }))],
  ])('counts %s before the terminal was connected as typing', async (_name, put) => {
    await atTheTerminal();
    terminalTextarea(0).focus();
    await act(async () => { put(terminalTextarea(0)); });
    await answered();
    expect(sent()).toEqual([]);
    expect(terminalTextarea(0)).not.toHaveFocus();
  });

  it('sends a key of the phone\'s key bar only once connected, and counts an earlier one as typing', async () => {
    state.mobile = true;
    await atTheTerminal();
    const escape = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Esc' })); });
    await escape();
    expect(sent()).toEqual([]);
    await answered();
    expect(terminalTextarea(0)).not.toHaveFocus();
    await escape();
    expect(sent()).toEqual(['\x1b']);
  });

  it('says that a press lets the person type, only where the keyboard was held back, until the terminal is pressed', async () => {
    await atTheTerminal();
    expect(screen.queryByText('Press to type')).not.toBeInTheDocument();
    await type('r');
    await answered();
    expect(screen.getByText('Press to type')).toBeInTheDocument();
    await act(async () => { terminalTextarea(0).focus(); });
    expect(screen.queryByText('Press to type')).not.toBeInTheDocument();
  });

  it('says nothing of it to a person who is typing elsewhere', async () => {
    await atTheTerminal();
    screen.getByRole('textbox', { name: 'chat' }).focus();
    await act(async () => { fireEvent.keyDown(document.activeElement!, { key: 'a' }); });
    await answered();
    expect(screen.queryByText('Press to type')).not.toBeInTheDocument();
  });

  it('goes to the terminal that was asked for with "Show here"', async () => {
    await mount([{ data: byNumber(1), isVisible: true }, { data: byNumber(2), isVisible: true }]);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show here' })); });
    await settle();
    await opened();
    await answered();
    expect(terminalTextarea(1)).toHaveFocus();
  });
});

describe('what counts as watched', () => {
  it('is a terminal while it is shown, and not after it is hidden', async () => {
    Element.prototype.checkVisibility = () => true;
    const { update } = await mount([{ data: byNumber(), isVisible: true }]);
    expect(isTerminalShown('local', 'main:w', 7)).toBe(true);
    await update([{ data: byNumber(), isVisible: false }]);
    expect(isTerminalShown('local', 'main:w', 7)).toBe(false);
    delete (Element.prototype as { checkVisibility?: unknown }).checkVisibility;
  });
});
