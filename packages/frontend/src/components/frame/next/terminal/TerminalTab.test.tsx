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
  sockets: [] as { url: string; sent: string[]; readyState: number; onopen: (() => void) | null }[],
  listing: [] as unknown[],
  readOnly: false,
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
    get element() { return this.textarea; }
    onData() { return { dispose() {} }; }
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
  fetchSessionListing: async (name: string) => { state.listed(name); return { sessions: state.listing, unavailable: [] }; },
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
vi.mock('../../../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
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
            setData={vi.fn()} setTitle={vi.fn()} setDirty={vi.fn()} setWatched={vi.fn()} />
        </div>
      ))}
    </HotkeyProvider>
  );
}

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const opened = () => act(async () => { // A socket that was closed never says it opened.
  state.sockets.filter((s) => s.readyState === 1 && s.onopen).forEach((s) => s.onopen!()); });
async function mount(places: Place[]) {
  const view = render(<Places places={places} />);
  await settle();
  return { update: async (next: Place[]) => { view.rerender(<Places places={next} />); await settle(); }, view };
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  globalThis.window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as never;
  Object.assign(state, { log: [], live: 0, most: 0, sockets: [], listing: window7, readOnly: false, notice: null });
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

  it('closes the one before the next opens when the window turns out to be the same as another', async () => {
    state.listing = [];
    // One after the other: two terminals importing their modules at the very same time get the real ones here.
    const { update } = await mount([{ data: byNumber(), isVisible: true }, { data: byRef, isVisible: false }]);
    await update([{ data: byNumber(), isVisible: true }, { data: byRef, isVisible: true }]);
    expect(state.live).toBe(2);
    await opened();
    // The person is typing into the one that will give way.
    const typingAt = screen.getByTestId('panel-1').querySelector('textarea')!;
    typingAt.focus();
    state.listing = window7;
    await act(async () => { state.notice!('local'); await new Promise((resolve) => setTimeout(resolve, 1100)); });
    await update([{ data: byNumber(), isVisible: true }, { data: byRef, isVisible: true }]);
    await opened();
    expect(state.live).toBe(1);
    // What is typed on goes nowhere: not into the terminal that is left.
    expect(document.body).toHaveFocus();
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

  it('stays where the person is typing, however often the terminal connects', async () => {
    const { update } = await mount([{ data: byNumber(), isVisible: false }]);
    screen.getByRole('textbox', { name: 'chat' }).focus();
    await update([{ data: byNumber(), isVisible: true }]);
    await opened();
    expect(screen.getByRole('textbox', { name: 'chat' })).toHaveFocus();
  });

  it('is not taken on a load, when the focus is nowhere', async () => {
    await mount([{ data: byNumber(), isVisible: true }]);
    await opened();
    expect(document.body).toHaveFocus();
  });

  it('goes to the terminal the person is at', async () => {
    const { update } = await mount([{ data: byNumber(), isVisible: false }]);
    screen.getByTestId('panel-0').focus();
    await update([{ data: byNumber(), isVisible: true }]);
    await opened();
    expect(terminalTextarea(0)).toHaveFocus();
  });
});

describe('the keyboard after "Show here"', () => {
  it('goes to the terminal that was asked for', async () => {
    await mount([{ data: byNumber(1), isVisible: true }, { data: byNumber(2), isVisible: true }]);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show here' })); });
    await settle();
    await opened();
    expect(screen.getByTestId('panel-1').querySelector('textarea')).toHaveFocus();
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
