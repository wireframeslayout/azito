import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BranchInput from './BranchInput';
import BrowserDialog from './BrowserDialog';
import DirectoryInput from './DirectoryInput';
import IssueImportModal from './IssueImportModal';
import IssueListPanel from './IssueListPanel';
import PromptInputBar from './transcript/PromptInputBar';

const echoTarget = () => ({
  controller: { echoes: [], begin: vi.fn(() => 'e'), addKnown: vi.fn(), accepted: vi.fn(), refused: vi.fn(), dismiss: vi.fn(), unknown: vi.fn(), reconcile: vi.fn(() => ({ echoes: [], handled: new Set<string>() })), clear: vi.fn() },
  knownKeys: () => null,
});
import RepositoryCandidateInput from './RepositoryCandidateInput';
import TaskLogView from './TaskLogView';
import InlineNameInput from './files/InlineNameInput';
import { RootSwitcher } from './files/RootSwitcher';
import { DataGrid } from './preview/DataGrid';
import CreateSessionModal from './servers/CreateSessionModal';
import { TagChipInput } from './ui/TagChipInput';
import { HotkeyProvider } from '../hooks/useHotkeys';
import type { Server } from '../hooks/useServerManagement';

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api/client', () => ({ api, apiWithStatus: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'ja' } }),
}));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../hooks/useNotificationChannel', () => ({ useNotificationChannel: () => ({ connected: false }) }));
vi.mock('../hooks/useTerminalTheme', () => ({ useTerminalTheme: () => ({ ansiPalette: {} }) }));
vi.mock('../hooks/useServerPath', () => ({ useServerPath: () => ({ sep: '/', basename: (p: string) => p.split('/').pop() }) }));
vi.mock('../hooks/useMuxKindAvailability', () => ({ useMuxKindAvailability: () => ({}) }));
vi.mock('../lib/muxKindChoice', () => ({ muxKindSelectModel: () => ({ value: 'tmux', options: [] }) }));
vi.mock('./transcript/useChatCommands', () => ({ useChatCommands: () => [] }));
vi.mock('./servers/MuxKindField', () => ({ default: () => null }));

/** The Enter that fixes a Japanese conversion: `isComposing` in most browsers, only keyCode 229 in Safari. */
const IME_ENTERS = [
  ['isComposing', { key: 'Enter', isComposing: true }],
  ['keyCode 229', { key: 'Enter', keyCode: 229 }],
] as const;

/** A suggestion whose matched part is drawn in its own span. */
const wholeText = (text: string) => (_: string, element: Element | null) => element?.tagName === 'DIV' && element.textContent === text;
const callsMatching = (part: string) => api.mock.calls.filter(([path]) => String(path).includes(part));

beforeEach(() => {
  localStorage.clear();
  api.mockReset();
  api.mockImplementation(async (path: string) => {
    if (path.includes('/branches')) return { branches: ['main-branch'] };
    if (path.includes('/directories')) return ['/srv/app'];
    if (path.includes('/repository-candidates')) return { candidates: [], providers: [] };
    if (path.includes('/git/worktrees')) return { worktrees: [{ path: '/srv/app', branch: 'main', head: 'a', isMain: true, locked: false, taskId: null, taskTitle: null, taskStatus: null, orphaned: false, changedCount: null }] };
    if (path.includes('/remote-')) return { issues: [], pullRequests: [], hasMore: false };
    return [];
  });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => vi.useRealTimers());

describe.each(IME_ENTERS)('an IME conversion Enter (%s) does not submit', (_name, ime) => {
  it('the task log follow-up', async () => {
    api.mockImplementation(async () => []);
    render(<TaskLogView taskId={1} unitId={2} taskStatus="review" />);
    const box = await screen.findByPlaceholderText('log.followUpPlaceholder');
    fireEvent.change(box, { target: { value: 'にほんご' } });
    fireEvent.keyDown(box, ime);
    expect(callsMatching('follow-up')).toHaveLength(0);
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
    expect(callsMatching('follow-up')).toHaveLength(1);
  });

  it('the issue search in the list panel', () => {
    render(<IssueListPanel projectId={1} repository={{ id: 1, url: 'u' }} onOpenIssue={vi.fn()} onImportIssue={vi.fn()} />);
    const box = screen.getByPlaceholderText('issues.searchPlaceholder');
    fireEvent.change(box, { target: { value: 'にほんご' } });
    fireEvent.keyDown(box, ime);
    expect(callsMatching('/search')).toHaveLength(0);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(callsMatching('/search')).toHaveLength(1);
  });

  it('the issue search in the import dialog', async () => {
    render(<HotkeyProvider><IssueImportModal open onClose={vi.fn()} projectId={1} repositories={[{ id: 1, provider: 'github' }]} onSelect={vi.fn()} /></HotkeyProvider>);
    const box = await screen.findByPlaceholderText('issues.import.searchPlaceholder');
    fireEvent.change(box, { target: { value: 'にほんご' } });
    fireEvent.keyDown(box, ime);
    expect(callsMatching('/search')).toHaveLength(0);
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
    expect(callsMatching('/search')).toHaveLength(1);
  });

  it('the new session name', async () => {
    const onCreate = vi.fn().mockResolvedValue(null);
    render(<HotkeyProvider><CreateSessionModal server={{ name: 'local' } as Server} onClose={vi.fn()} onCreate={onCreate} /></HotkeyProvider>);
    const box = screen.getByRole('textbox');
    fireEvent.change(box, { target: { value: 'にほんご' } });
    fireEvent.keyDown(box, ime);
    expect(onCreate).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('a tag', () => {
    const onChange = vi.fn();
    render(<TagChipInput value={[]} onChange={onChange} aria-label="tags" />);
    const box = screen.getByRole('textbox');
    fireEvent.change(box, { target: { value: 'にほんご' } });
    fireEvent.keyDown(box, ime);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith(['にほんご']);
  });

  it.each(['prompt', 'auth'] as const)('the browser %s dialog', (type) => {
    const onResponse = vi.fn();
    const onAuthResponse = vi.fn();
    render(<BrowserDialog dialog={{ type, message: 'm', defaultValue: '' }} onResponse={onResponse} onAuthResponse={onAuthResponse} />);
    const boxes = type === 'prompt'
      ? [screen.getByLabelText('dialog.inputAriaLabel')]
      : [screen.getByLabelText('dialog.username'), screen.getByLabelText('dialog.password')];
    for (const box of boxes) fireEvent.keyDown(box, ime);
    expect(onResponse).not.toHaveBeenCalled();
    expect(onAuthResponse).not.toHaveBeenCalled();
  });

  it('a branch suggestion', async () => {
    const onChange = vi.fn();
    render(<BranchInput value="ma" onChange={onChange} serverName="local" projectId={1} />);
    const box = screen.getByRole('textbox');
    fireEvent.focus(box);
    await screen.findAllByText(wholeText('main-branch'), undefined, { timeout: 2000 });
    fireEvent.keyDown(box, ime);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('main-branch');
  });

  it('a directory suggestion', async () => {
    const onChange = vi.fn();
    render(<DirectoryInput value="/srv/" onChange={onChange} serverName="local" />);
    const box = screen.getByRole('textbox');
    fireEvent.focus(box);
    await screen.findAllByText(wholeText('/srv/app'), undefined, { timeout: 2000 });
    fireEvent.keyDown(box, ime);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('a repository candidate', async () => {
    api.mockImplementation(async () => ({ candidates: [{ source: 'provider', provider: 'github', owner: 'o', repoName: 'repo', httpsUrl: 'https://example.test/o/repo.git', defaultBranch: 'main', private: false, updatedAt: null, hasToken: false }], truncated: false, providerErrors: [] }));
    const onSelect = vi.fn();
    render(<RepositoryCandidateInput value="" onChange={vi.fn()} onSelectCandidate={onSelect} ariaLabel="repo" />);
    const box = screen.getByRole('combobox');
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: 're' } });
    await screen.findByRole('option', undefined, { timeout: 2000 });
    fireEvent.keyDown(box, ime);
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('a worktree filter', async () => {
    const onSelect = vi.fn();
    render(<RootSwitcher serverName="local" projectId={1} selectedPath={null} onSelect={onSelect} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { expanded: false })); });
    const box = screen.getByRole('textbox');
    fireEvent.keyDown(box, ime);
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('a CSV cell (focus stays)', () => {
    render(<DataGrid rows={[['a'], ['b']]} rowOffset={0} columns={1} disabled={false} onSelect={vi.fn()} onChange={vi.fn()} onCellMenu={vi.fn()} />);
    const [first, second] = screen.getAllByRole('textbox');
    first.focus();
    fireEvent.keyDown(first, ime);
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: 'Enter' });
    expect(second).toHaveFocus();
  });

  it('a file name', () => {
    const onCommit = vi.fn();
    render(<InlineNameInput initialValue="にほんご" kind="file" siblingNames={[]} onCommit={onCommit} onCancel={vi.fn()} depth={0} />);
    fireEvent.keyDown(screen.getByRole('textbox'), ime);
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    expect(onCommit).toHaveBeenCalled();
  });

  it('the chat input history (the arrow keys belong to the conversion too)', () => {
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
    render(<PromptInputBar windowId={1} paneId="p" draftKey="ime" agentDetected contextHistory={['earlier']} onSent={vi.fn()} windowEcho={echoTarget()} />);
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.keyDown(box, { ...ime, key: 'ArrowUp' });
    expect(box.value).toBe('');
    fireEvent.keyDown(box, { key: 'ArrowUp' });
    expect(box.value).toBe('earlier');
  });

  it('the chat input does not send on Ctrl/Cmd+Enter while the conversion is going on', () => {
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
    render(<PromptInputBar windowId={1} paneId="p" draftKey="ime-send" agentDetected contextHistory={[]} onSent={vi.fn()} windowEcho={echoTarget()} />);
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'にほんご' } });
    expect(fireEvent.keyDown(box, { ...ime, ctrlKey: true })).toBe(true);
    expect(box.value).toBe('にほんご');
  });
});
