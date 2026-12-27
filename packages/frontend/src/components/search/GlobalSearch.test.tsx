import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import { GlobalSearchProvider, useOpenGlobalSearch } from './GlobalSearch';

const mocks = vi.hoisted(() => ({ openTask: vi.fn(), openTerminal: vi.fn(), openChat: vi.fn(), chats: [] as Array<{ id: number; number: number; projectId: number; title: string; untitled: boolean; activity: string }>, navigate: vi.fn(), fetch: vi.fn(), refresh: vi.fn(), catalogError: false, mobile: false, linked: false, taskStatus: 'running', many: false, withWindow: false, muxKind: 'tmux', activity: '' }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, values?: { count?: number; query?: string }) => values?.query ? `${key} ${values.query}` : values?.count == null ? key : `${key} ${values.count}` }) }));
vi.mock('react-router-dom', () => ({ useNavigate: () => mocks.navigate }));
vi.mock('../../hooks/useWorkspaceCatalog', () => ({ useWorkspaceCatalog: () => ({ allProjects: [{ id: 1, name: 'Alpha', windows: mocks.withWindow ? [{ id: 806, muxRef: { kind: mocks.muxKind }, ownerType: 'project', projectId: 1, serverName: 'broken', tmuxTarget: 's:1', isPrimary: true, windowType: 'terminal' }] : [] }], allTasks: [{ id: 371, projectId: 1, title: 'Search task', status: mocks.taskStatus, windows: mocks.linked ? [{ id: 900, ownerType: 'task', taskId: 371, serverName: 'broken', tmuxTarget: 's:2', isPrimary: true, windowType: 'terminal' }] : [] }, ...(mocks.many ? Array.from({ length: 8 }, (_, i) => ({ id: 400 + i, projectId: 1, title: `Many ${i}`, status: 'running', windows: [] })) : [])], loading: false, error: mocks.catalogError ? new Error('failed') : null, refresh: mocks.refresh }) }));
vi.mock('../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openTask: mocks.openTask, openTerminal: mocks.openTerminal, openChat: mocks.openChat }) }));
vi.mock('../../hooks/useSearchChats', () => ({ useSearchChats: () => mocks.chats }));
vi.mock('../../hooks/useNotificationChannel', () => ({ useNotificationChannel: () => {} }));
vi.mock('../../hooks/useRecentTasks', () => ({ useRecentTasks: () => ({ openedAt: { 371: 10, ...(mocks.many ? { 400: 9, 401: 8, 402: 7, 403: 6 } : {}) } }) }));
vi.mock('../../hooks/useProjectRail', () => ({ useProjectRail: () => ({ recentIds: [1], touch: vi.fn() }) }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => mocks.mobile }));
vi.mock('../../hooks/useVirtualKeyboard', () => ({ useVirtualKeyboard: () => false }));
vi.mock('../../hooks/useActiveWindowRows', () => ({ useActiveWindowRows: () => ({ rows: mocks.activity ? [{ status: 'running', activityStatus: mocks.activity, windowId: 806, serverName: 'broken', target: 's:1' }] : [] }) }));
vi.mock('../../lib/fetchServerSessions', () => ({ fetchSessionListing: mocks.fetch, keepUnavailableKinds: (_previous: unknown, listing: { sessions: unknown[] }) => listing.sessions }));
function OpenButton() { const open = useOpenGlobalSearch(); return <button onClick={() => open()}>Open</button>; }
function setup() { return render(<HotkeyProvider><GlobalSearchProvider><OpenButton /></GlobalSearchProvider></HotkeyProvider>); }

describe('global search', () => {
  beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); mocks.catalogError = false; mocks.withWindow = false; mocks.mobile = false; mocks.linked = false; mocks.taskStatus = 'running'; mocks.many = false; mocks.muxKind = 'tmux'; mocks.activity = ''; mocks.chats = []; });
  it('searches tasks and opens a result using the keyboard', async () => {
    setup(); fireEvent.click(screen.getByText('Open'));
    const input = screen.getByRole('combobox');
    await waitFor(() => expect(screen.getByText('Search task')).toBeTruthy());
    fireEvent.change(input, { target: { value: '#371' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(mocks.openTask).toHaveBeenCalledWith(371);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
  it('retains results and offers retry when a server listing fails', async () => {
    mocks.withWindow = true;
    mocks.fetch.mockRejectedValue(new Error('unavailable'));
    setup(); fireEvent.click(screen.getByText('Open'));
    await waitFor(() => expect(screen.getByText('globalSearch.failed')).toBeInTheDocument());
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '806' } });
    expect(screen.getByRole('option')).toHaveTextContent('globalSearch.offline');
    mocks.fetch.mockResolvedValue({ sessions: [], unavailable: [] });
    fireEvent.click(screen.getByText('globalSearch.retry'));
    await waitFor(() => expect(screen.queryByText('globalSearch.failed')).toBeNull());
  });
  it('keeps windows of a listed mux online when only another mux is unavailable', async () => {
    mocks.withWindow = true;
    mocks.fetch.mockResolvedValue({ sessions: [{ name: 's', kind: 'tmux', windows: [{ index: 1, name: 'one', panes: [], ref: '', windowId: null }] }], unavailable: [{ kind: 'misao', reason: 'daemon_unreachable' }] });
    setup(); fireEvent.click(screen.getByText('Open'));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalled());
    expect(screen.queryByText('globalSearch.failed')).toBeNull();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '806' } });
    expect(screen.getByRole('option')).not.toHaveTextContent('globalSearch.offline');
  });
  it('warns when an unavailable mux has registered windows', async () => {
    mocks.withWindow = true; mocks.muxKind = 'misao';
    mocks.fetch.mockResolvedValue({ sessions: [], unavailable: [{ kind: 'misao', reason: 'daemon_unreachable' }] });
    setup(); fireEvent.click(screen.getByText('Open'));
    await waitFor(() => expect(screen.getByText('globalSearch.failed')).toBeInTheDocument());
  });
  it('shows blocked activity on windows without a linked task', async () => {
    mocks.withWindow = true; mocks.activity = 'blocked';
    mocks.fetch.mockResolvedValue({ sessions: [], unavailable: [] });
    setup(); fireEvent.click(screen.getByText('Open'));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '806' } });
    expect(screen.getByRole('option')).toHaveTextContent('workspace:activeWindows.planReview');
  });
  it('says that a window waits when its task does', async () => {
    mocks.linked = true; mocks.taskStatus = 'waiting_input';
    mocks.fetch.mockResolvedValue({ sessions: [], unavailable: [] });
    setup(); fireEvent.click(screen.getByText('Open'));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'W-900' } });
    expect(document.querySelector('#search-window-900 .global-search-waiting')).toHaveTextContent(/^common:status\./);
  });
  it('does not close when two spaces are typed into the search input', async () => {
    setup(); fireEvent.click(screen.getByText('Open'));
    const input = screen.getByRole('combobox');
    fireEvent.keyDown(input, { key: ' ' }); fireEvent.keyDown(input, { key: ' ' });
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
  it('includes the missing query in the empty state', () => {
    setup(); fireEvent.click(screen.getByText('Open'));
    const input = screen.getByRole('combobox');
    expect(input).toHaveAttribute('enterkeyhint', 'search');
    fireEvent.change(input, { target: { value: 'missing-term' } });
    expect(screen.getByText(/missing-term/)).toBeTruthy();
  });
  it('opens a window in its project and a project by navigating, with Shift+Enter behaving like Enter', () => {
    mocks.withWindow = true;
    mocks.fetch.mockResolvedValue({ sessions: [], unavailable: [] });
    setup(); fireEvent.click(screen.getByText('Open'));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'W-806' } });
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter', shiftKey: true });
    expect(mocks.openTerminal).toHaveBeenCalledWith({ serverName: 'broken', target: 's:1', windowId: 806 }, 1);
    fireEvent.click(screen.getByText('Open'));
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Tab', shiftKey: true });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Alpha' } });
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    expect(mocks.navigate).toHaveBeenCalledWith('/workspace/1');
  });
  it.each([{ isComposing: true }, { keyCode: 229 }])('does not decide while the IME is composing (%o)', (composing) => {
    setup(); fireEvent.click(screen.getByText('Open'));
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: '#371' } });
    fireEvent.keyDown(input, { key: 'Enter', ...composing });
    expect(mocks.openTask).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
  it('focuses the fallback when nothing but the body had focus', async () => {
    const fallback = document.body.appendChild(document.createElement('button'));
    function OpenWithFallback() { const open = useOpenGlobalSearch(); return <button onClick={() => open(fallback)}>Fallback</button>; }
    render(<HotkeyProvider><GlobalSearchProvider><OpenWithFallback /></GlobalSearchProvider></HotkeyProvider>);
    fireEvent.click(screen.getByText('Fallback'));
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape', code: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(fallback));
    fallback.remove();
  });
  it('reloads the catalog when it opens', () => {
    setup();
    expect(mocks.refresh).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Open'));
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });
  it('opens with the chord from the body, ignores it on a button, and restores focus', async () => {
    localStorage.setItem('azito-hotkeys', JSON.stringify({ 'search.open': { text: 'Space Space' } }));
    setup();
    const opener = screen.getByText('Open'); opener.focus();
    fireEvent.keyDown(opener, { key: ' ', code: 'Space' }); fireEvent.keyDown(opener, { key: ' ', code: 'Space' });
    expect(screen.queryByRole('dialog')).toBeNull();
    const holder = document.body.appendChild(document.createElement('div')); holder.tabIndex = 0; holder.focus();
    fireEvent.keyDown(holder, { key: ' ', code: 'Space' }); fireEvent.keyDown(holder, { key: ' ', code: 'Space' });
    const input = await screen.findByRole('combobox');
    fireEvent.keyDown(input, { key: 'Escape', code: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(holder));
    holder.remove();
  });
  it('opens the task for #number although its window matches too', () => {
    mocks.withWindow = true; mocks.linked = true;
    mocks.fetch.mockResolvedValue({ sessions: [], unavailable: [] });
    setup(); fireEvent.click(screen.getByText('Open'));
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: '#371' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(mocks.openTask).toHaveBeenCalledWith(371);
    expect(mocks.openTerminal).not.toHaveBeenCalled();
  });
  it.each([['371', 'task'], ['Alpha', 'project']])('lists the kind that %s names above the windows', (query, kind) => {
    mocks.withWindow = true; mocks.linked = true;
    mocks.fetch.mockResolvedValue({ sessions: [], unavailable: [] });
    setup(); fireEvent.click(screen.getByText('Open'));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: query } });
    expect(screen.getAllByRole('option')[0].id).toMatch(new RegExp(`^search-${kind}-`));
  });
  it('narrows to a kind with Tab, says so in the field, and stops with Backspace or the button', () => {
    setup(); fireEvent.click(screen.getByText('Open'));
    const input = screen.getByRole('combobox');
    const chip = () => screen.queryByRole('button', { name: 'globalSearch.clearCategory' });
    fireEvent.keyDown(input, { key: 'Tab', shiftKey: true });
    expect(chip()).toHaveTextContent('globalSearch.project');
    expect(screen.getAllByRole('option').every(option => option.id.startsWith('search-project-'))).toBe(true);
    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(chip()).toBeNull();
    fireEvent.keyDown(input, { key: 'Tab' });
    chip()!.focus(); fireEvent.click(chip()!);
    expect(chip()).toBeNull();
    expect(document.activeElement).toBe(input);
  });
  it('shows five of a kind, and all of them from the last row', () => {
    mocks.many = true;
    setup(); fireEvent.click(screen.getByText('Open'));
    const input = screen.getByRole('combobox');
    expect(screen.getByText('globalSearch.showAll.task 5')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'many' } });
    expect(screen.getAllByRole('option')).toHaveLength(6);
    for (let i = 0; i < 5; i++) fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getByText('globalSearch.showAll.task 8')).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getAllByRole('option')).toHaveLength(8);
    expect(mocks.openTask).not.toHaveBeenCalled();
  });
  it('shows one line per result: the number only when it was searched for, no key guidance', () => {
    mocks.withWindow = true;
    mocks.fetch.mockResolvedValue({ sessions: [], unavailable: [] });
    setup(); fireEvent.click(screen.getByText('Open'));
    const input = screen.getByRole('combobox');
    expect(document.querySelector('kbd')).toBeNull();
    fireEvent.change(input, { target: { value: 'Alpha' } });
    const row = document.getElementById('search-window-806')!;
    expect(row.querySelector('.global-search-meta')).toHaveTextContent(/^Alpha$/);
    expect(row).toHaveAttribute('title', expect.stringContaining('W-806 · broken'));
    fireEvent.change(input, { target: { value: '806' } });
    expect(document.querySelector('#search-window-806 .global-search-meta')).toHaveTextContent('W-806 · Alpha');
  });
  it('finds a chat by its W-number and opens it', async () => {
    mocks.chats = [{ id: 5, number: 1025, projectId: 1, title: 'Chat W-1025', untitled: true, activity: 'idle' }];
    setup(); fireEvent.click(screen.getByText('Open'));
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'Ｗ－１０２５' } });
    expect(document.querySelector('#search-chat-5 .global-search-meta')).toHaveTextContent(/^Alpha$/);
    const row = document.getElementById('search-chat-5')!;
    expect(row).toHaveTextContent('Chat W-1025');
    expect(row.textContent?.match(/W-1025/g) ?? []).toHaveLength(1);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(mocks.openChat).toHaveBeenCalledWith(1, 5, 'Chat W-1025');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
  it('offers a visible close button on a phone', () => {
    mocks.mobile = true;
    setup(); fireEvent.click(screen.getByText('Open'));
    fireEvent.click(screen.getByRole('button', { name: 'globalSearch.close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
