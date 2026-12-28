// @vitest-environment jsdom
// The `@` file search of a terminal window's chat, through the real composer and the real candidate fetch.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HostedPromptInputBar as PromptInputBar } from './testing/draftHosts';
import { serverPathApi } from '../../lib/serverPath';

const { apiWithStatus, platform } = vi.hoisted(() => ({ apiWithStatus: vi.fn(), platform: { current: 'linux' as 'linux' | 'win32' } }));
vi.mock('../../api/client', () => ({ uploadFile: vi.fn(), api: vi.fn(), apiWithStatus }));
vi.mock('../../hooks/useServerPath', () => ({ useServerPath: () => serverPathApi(platform.current) }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'ja' } }),
}));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

type Answer = { status: number; body: unknown };

/** The hub's answers: the candidates of the window, the file search, and an accepted input. */
function answer({ candidates = 'ready', files }: { candidates?: 'ready' | 'unavailable'; files: Answer }): void {
  apiWithStatus.mockImplementation((url: string) => {
    if (url.startsWith('/input-candidates')) return Promise.resolve({ status: 200, body: { candidates: [], state: candidates } });
    if (url.startsWith('/windows/5/files')) return Promise.resolve(files);
    return Promise.resolve({ status: 200, body: { ok: true } });
  });
}

const box = () => screen.getByRole('combobox') as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value, selectionStart: value.length, selectionEnd: value.length } });
const fileRequests = () => apiWithStatus.mock.calls.filter(([url]) => String(url).startsWith('/windows/5/files'));

async function renderBar(props: { agentType?: string } = { agentType: 'claude' }): Promise<void> {
  render(<PromptInputBar windowId={5} serverName="srv" paneId="pane" {...props} agentDetected contextHistory={[]} onSent={vi.fn()} />);
  await act(async () => { await Promise.resolve(); });
}

/** Past the pause the search waits for after a key. */
async function search(value: string): Promise<void> {
  type(value);
  await act(async () => { await vi.advanceTimersByTimeAsync(150); });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  localStorage.clear();
  platform.current = 'linux';
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('PromptInputBar: @ files', () => {
  it.each([
    ['linux', '@src/alpha.ts '],
    ['win32', '@src\\alpha.ts '],
  ] as const)("offers the files of the window's folder and puts the chosen one in, in the form of a %s host", async (host, inserted) => {
    platform.current = host;
    answer({ files: { status: 200, body: { files: ['src/alpha.ts'] } } });
    await renderBar();
    await search('@al');
    expect(fileRequests()[0][0]).toBe('/windows/5/files?q=al');
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(box().value).toBe(inserted);
  });

  it('shows nothing for @ in a window whose folder cannot be checked, and still sends', async () => {
    answer({ candidates: 'unavailable', files: { status: 409, body: { error: 'x', code: 'outside_project' } } });
    await renderBar();
    await search('@al');
    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => { fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true }); });
    expect(apiWithStatus).toHaveBeenCalledWith('/transcripts/window-input', expect.objectContaining({ method: 'POST' }));
    expect(box().value).toBe('');
  });

  it('does not search for a sentence written after an @ with no space', async () => {
    answer({ files: { status: 400, body: { error: 'invalid' } } });
    await renderBar();
    await search(`@${'あ'.repeat(201)}`);
    expect(fileRequests()).toEqual([]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('reports a search that could not be made', async () => {
    answer({ files: { status: 503, body: { error: 'agent_unreachable' } } });
    await renderBar();
    await search('@al');
    expect(screen.getByRole('alert')).toHaveTextContent('promptBar.fileSearchFailed');
  });

  it('does not search while the agent of the window is not known', async () => {
    answer({ files: { status: 200, body: { files: ['src/alpha.ts'] } } });
    await renderBar({});
    await search('@al');
    expect(fileRequests()).toEqual([]);
  });
});
