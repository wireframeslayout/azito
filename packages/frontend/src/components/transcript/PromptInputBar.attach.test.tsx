import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PromptInputBar from './PromptInputBar';
import { forgetDrafts, getDraft } from './composerDraftStore';
import { loadAttachments, saveAttachments, saveDraft } from './transcriptDrafts';

const { postFormWithProgress, apiWithStatus, callApiWithStatus } = vi.hoisted(() => ({ postFormWithProgress: vi.fn(), apiWithStatus: vi.fn(), callApiWithStatus: vi.fn() }));
vi.mock('../../hooks/useServerPath', () => ({ useServerPath: () => null }));
vi.mock('../../api/client', () => ({ postFormWithProgress, apiWithStatus }));
// Only what asks for a file's bytes is answered here: a send goes the usual way, through `apiWithStatus`.
vi.mock('../../api/contractClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/contractClient')>();
  return {
    ...actual,
    callApiWithStatus: (...args: Parameters<typeof actual.callApiWithStatus>) => (args[0].includes('media-url') ? callApiWithStatus(...args) : actual.callApiWithStatus(...args)),
  };
});
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key) }),
}));
vi.mock('./useInputCandidates', () => ({ useInputCandidates: () => ({ status: 'ready', candidates: [], reload: vi.fn() }) }));

function setMobile(matches: boolean): void {
  window.matchMedia = ((query: string) => ({ matches, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
}

const element = (props: Partial<React.ComponentProps<typeof PromptInputBar>> = {}) => (
  <PromptInputBar windowId={5} serverName="srv" paneId="pane" draftKey="k" agentDetected contextHistory={[]} onSent={vi.fn()} {...props} />
);

function renderBar(props: Partial<React.ComponentProps<typeof PromptInputBar>> = {}) {
  const onParentDrop = vi.fn();
  const view = render(<div onDrop={onParentDrop} onDragOver={vi.fn()}>{element(props)}</div>);
  const textarea = screen.getByRole('combobox') as HTMLTextAreaElement;
  const bar = textarea.closest('.thread-composer') as HTMLElement;
  const picker = view.container.querySelector('input[type="file"]') as HTMLInputElement;
  return { textarea, bar, picker, onParentDrop };
}

const file = (name: string) => new File(['x'], name);
const pathOf = (name: string) => `/h/.azito/attachments/g2-w5/1700000000000_0123abcd_${name}`;
const answer = (name: string) => ({ status: 200, body: { path: pathOf(name), name, size: 1 } });
const pick = (picker: HTMLInputElement, ...names: string[]) => fireEvent.change(picker, { target: { files: names.map(file) } });
const list = () => screen.getByRole('list', { name: 'promptBar.attach.list' });
const sendButton = () => screen.getByRole('button', { name: 'promptBar.sendWithShortcut' });
const sentTexts = () => apiWithStatus.mock.calls.map(([, init]) => JSON.parse(init.body).text as string);
const remove = (name: string) => screen.getByRole('button', { name: `promptBar.attach.remove {"name":"${name}"}` });

/** An upload that is answered when the test says. */
function held() {
  let finish!: (value: unknown) => void;
  let progress!: (fraction: number) => void;
  let signal!: AbortSignal;
  postFormWithProgress.mockImplementationOnce((_path: string, _form: FormData, options: { onProgress: (fraction: number) => void; signal: AbortSignal }) => {
    progress = options.onProgress;
    signal = options.signal;
    return new Promise((resolve, reject) => {
      finish = resolve;
      options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    });
  });
  return {
    finish: async (name: string) => { await act(async () => { finish(answer(name)); }); },
    progress: (fraction: number) => act(() => { progress(fraction); }),
    aborted: () => signal.aborted,
  };
}

describe('PromptInputBar attachments', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    postFormWithProgress.mockReset();
    localStorage.clear();
    setMobile(false);
    URL.createObjectURL = vi.fn((blob) => `blob:${(blob as File).name ?? 'read'}`);
    URL.revokeObjectURL = vi.fn();
    apiWithStatus.mockResolvedValue({ status: 200, body: { ok: true } });
  });
  afterEach(() => { cleanup(); forgetDrafts(); });

  it('shows what was picked under the input, leaves the text alone, and sends the paths behind it', async () => {
    postFormWithProgress.mockResolvedValueOnce(answer('a.png')).mockResolvedValueOnce(answer('b.txt'));
    const { textarea, picker } = renderBar();
    fireEvent.change(textarea, { target: { value: 'see' } });
    pick(picker, 'a.png', 'b.txt');
    await waitFor(() => expect(within(list()).getByText('1 B')).toBeInTheDocument());
    expect(within(list()).getByRole('img', { name: 'a.png' })).toHaveAttribute('src', 'blob:a.png');
    expect(textarea.value).toBe('see');
    expect(postFormWithProgress.mock.calls[0][0]).toBe('/windows/5/attachments');
    await act(async () => { fireEvent.click(sendButton()); });
    expect(sentTexts()).toEqual([`see ${pathOf('a.png')} ${pathOf('b.txt')}`]);
    expect(screen.queryByRole('list', { name: 'promptBar.attach.list' })).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:a.png');
    expect(loadAttachments('k')).toEqual([]);
  });

  it('sends attachments with no text', async () => {
    postFormWithProgress.mockResolvedValueOnce(answer('a.png'));
    const { picker } = renderBar();
    expect(sendButton()).toBeDisabled();
    pick(picker, 'a.png');
    await waitFor(() => expect(sendButton()).toBeEnabled());
    await act(async () => { fireEvent.click(sendButton()); });
    expect(sentTexts()).toEqual([pathOf('a.png')]);
  });

  it('shows the progress and does not send until the upload is over, saying why', async () => {
    const upload = held();
    const { textarea, picker } = renderBar();
    fireEvent.change(textarea, { target: { value: 'see' } });
    pick(picker, 'a.txt');
    upload.progress(0.4);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40');
    expect(sendButton()).toBeDisabled();
    expect(sendButton()).toHaveAccessibleDescription('promptBar.attach.blocked.uploading');
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    expect(apiWithStatus).not.toHaveBeenCalled();
    await upload.finish('a.txt');
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(sendButton()).toBeEnabled();
  });

  it('ends the upload of a removed file, and goes on with the next', async () => {
    const first = held();
    postFormWithProgress.mockResolvedValueOnce(answer('b.txt'));
    const { picker } = renderBar();
    pick(picker, 'a.txt', 'b.txt');
    await act(async () => { fireEvent.click(remove('a.txt')); });
    expect(first.aborted()).toBe(true);
    await waitFor(() => expect(within(list()).getByText('1 B')).toBeInTheDocument());
    expect(within(list()).queryByText('a.txt')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps a failed file with its reason, sends without it, and lets it be removed', async () => {
    postFormWithProgress.mockResolvedValueOnce({ status: 413, body: { error: 'too_large', maxBytes: 25 * 1024 * 1024 } })
      .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(answer('ok.txt'));
    const { textarea, picker } = renderBar();
    pick(picker, 'big.bin', 'lost.bin', 'ok.txt');
    await waitFor(() => expect(within(list()).getByText('1 B')).toBeInTheDocument());
    const [tooLarge, offline] = screen.getAllByRole('alert');
    expect(tooLarge).toHaveTextContent('25.0 MB');
    expect(offline).toHaveTextContent('offline');
    fireEvent.change(textarea, { target: { value: 'go' } });
    await act(async () => { fireEvent.click(sendButton()); });
    expect(sentTexts()).toEqual([`go ${pathOf('ok.txt')}`]);
    expect(screen.getAllByRole('alert')).toHaveLength(2);
    fireEvent.click(remove('big.bin'));
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('keeps the text and the attachments of a send whose outcome is not known', async () => {
    postFormWithProgress.mockResolvedValueOnce(answer('a.txt'));
    apiWithStatus.mockResolvedValue({ status: 500, body: { error: 'boom' } });
    const { textarea, picker } = renderBar();
    fireEvent.change(textarea, { target: { value: 'look' } });
    pick(picker, 'a.txt');
    await waitFor(() => expect(sendButton()).toBeEnabled());
    await act(async () => { fireEvent.click(sendButton()); });
    expect(textarea.value).toBe('look');
    expect(within(list()).getByText('a.txt')).toBeInTheDocument();
    expect(screen.getByText('promptBar.outcomeUnknown')).toBeInTheDocument();
  });

  it('takes a paste that carries files, and leaves a text paste alone', async () => {
    postFormWithProgress.mockResolvedValueOnce(answer('shot.png'));
    const { textarea } = renderBar();
    expect(fireEvent.paste(textarea, { clipboardData: { files: [], getData: () => 'plain' } })).toBe(true);
    expect(postFormWithProgress).not.toHaveBeenCalled();
    expect(fireEvent.paste(textarea, { clipboardData: { files: [file('shot.png')] } })).toBe(false);
    await waitFor(() => expect(loadAttachments('k').map((item) => item.path)).toEqual([pathOf('shot.png')]));
  });

  it('takes dropped files without letting the drop reach a surrounding drop zone', async () => {
    postFormWithProgress.mockResolvedValueOnce(answer('d.png'));
    const { bar, onParentDrop } = renderBar();
    const dataTransfer = { types: ['Files'], files: [file('d.png')] };
    fireEvent.dragEnter(bar, { dataTransfer });
    expect(screen.getByText('promptBar.attach.dropHint')).toBeInTheDocument();
    fireEvent.drop(bar, { dataTransfer });
    expect(await screen.findByRole('img', { name: 'd.png' })).toBeInTheDocument();
    expect(onParentDrop).not.toHaveBeenCalled();
    expect(screen.queryByText('promptBar.attach.dropHint')).not.toBeInTheDocument();
  });

  it('does not take the drag of a tab', () => {
    const { bar, onParentDrop } = renderBar();
    const dataTransfer = { types: ['Files', 'application/x-azito-tab'], files: [] };
    fireEvent.dragEnter(bar, { dataTransfer });
    expect(screen.queryByText('promptBar.attach.dropHint')).not.toBeInTheDocument();
    fireEvent.drop(bar, { dataTransfer });
    expect(onParentDrop).toHaveBeenCalled();
    expect(postFormWithProgress).not.toHaveBeenCalled();
  });

  it('ignores drops on a phone (the button and paste remain)', () => {
    setMobile(true);
    const { bar, onParentDrop } = renderBar();
    fireEvent.drop(bar, { dataTransfer: { types: ['Files'], files: [file('d.png')] } });
    expect(onParentDrop).toHaveBeenCalled();
    expect(postFormWithProgress).not.toHaveBeenCalled();
  });

  it('is disabled with its reason when the bar is read-only, and takes nothing', () => {
    const { picker, bar, onParentDrop } = renderBar({ readOnlyReason: 'read only here' });
    const button = screen.getByRole('button', { name: 'promptBar.attach.label' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveAttribute('title', 'read only here');
    const click = vi.spyOn(picker, 'click');
    fireEvent.click(button);
    expect(click).not.toHaveBeenCalled();
    fireEvent.drop(bar, { dataTransfer: { types: ['Files'], files: [file('d.png')] } });
    expect(onParentDrop).toHaveBeenCalled();
    expect(postFormWithProgress).not.toHaveBeenCalled();
  });

  it('opens the file picker from the button when enabled', () => {
    const { picker } = renderBar();
    const click = vi.spyOn(picker, 'click');
    const button = screen.getByRole('button', { name: 'promptBar.attach.label' });
    expect(button).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(button);
    expect(click).toHaveBeenCalled();
  });

  it('adds an upload that ends after the bar was left to the draft it was started in', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const upload = held();
    const view = render(element());
    pick(view.container.querySelector('input[type="file"]') as HTMLInputElement, 'a.txt');
    view.rerender(element({ draftKey: 'other' }));
    expect(screen.queryByRole('list', { name: 'promptBar.attach.list' })).toBeNull();
    cleanup();
    await upload.finish('a.txt');
    expect(loadAttachments('k').map((item) => item.name)).toEqual(['a.txt']);
    expect(loadAttachments('other')).toEqual([]);
    render(element());
    expect(within(list()).getByText('a.txt')).toBeInTheDocument();
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('does not bring back what another tab sent after the input was closed, and frees the picture', async () => {
    postFormWithProgress.mockResolvedValueOnce(answer('a.png'));
    const view = render(element());
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'see' } });
    pick(view.container.querySelector('input[type="file"]') as HTMLInputElement, 'a.png');
    await waitFor(() => expect(sendButton()).toBeEnabled());
    await act(async () => { view.unmount(); });
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:a.png');
    // The other tab sends it: the backup is emptied.
    saveDraft('k', '');
    saveAttachments('k', []);
    render(element());
    expect((screen.getByRole('combobox') as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByRole('list', { name: 'promptBar.attach.list' })).toBeNull();
  });

  it('still shows a failure of an upload that ended with the input closed', async () => {
    let fail!: (err: Error) => void;
    postFormWithProgress.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    const view = render(element());
    pick(view.container.querySelector('input[type="file"]') as HTMLInputElement, 'a.txt');
    await act(async () => { view.unmount(); });
    await act(async () => { fail(new Error('offline')); });
    render(element());
    expect(screen.getByRole('alert')).toHaveTextContent('offline');
  });

  it('shows a stored path of another form as a failed file, without breaking the screen', async () => {
    postFormWithProgress.mockResolvedValueOnce({ status: 200, body: { path: '/data/azito/attachments/g2-w5/1700000000000_0123abcd_a.png', name: 'a.png', size: 1 } });
    const { picker, textarea } = renderBar();
    pick(picker, 'a.png');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('promptBar.attach.error.bad_path'));
    expect(textarea).toBeInTheDocument();
    expect(sendButton()).toBeDisabled();
    expect(loadAttachments('k')).toEqual([]);
  });

  it('shows a kept path of another form as one failed file, however often the input is opened', async () => {
    localStorage.setItem('azito.transcript.attachments.k', JSON.stringify([{ path: '/data/a.png', name: 'a.png', size: 1, mediaType: 'image/png' }]));
    for (let opened = 0; opened < 3; opened += 1) {
      const view = render(element());
      expect(screen.getAllByText('a.png')).toHaveLength(1);
      await act(async () => { view.unmount(); });
    }
  });

  it('shows the same attachments in both inputs of a draft', async () => {
    postFormWithProgress.mockResolvedValueOnce(answer('a.txt'));
    const view = render(<>{element()}{element()}</>);
    pick(view.container.querySelector('input[type="file"]') as HTMLInputElement, 'a.txt');
    await waitFor(() => expect(screen.getAllByText('1 B')).toHaveLength(2));
    fireEvent.click(screen.getAllByRole('button', { name: 'promptBar.attach.remove {"name":"a.txt"}' })[0]);
    expect(screen.queryAllByRole('list', { name: 'promptBar.attach.list' })).toHaveLength(0);
  });

  describe('attachments read from the backup', () => {
    const backup = (name: string) => saveAttachments('k', [{ path: pathOf(name), name, size: 1, mediaType: 'application/octet-stream' }]);
    const issued = (status: number, body: unknown) => callApiWithStatus.mockResolvedValue({ status, body });
    beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async () => new Response('x'))); });
    afterEach(() => { vi.unstubAllGlobals(); });

    it('are asked for by their ID only, and can be sent once they are there', async () => {
      backup('a.txt');
      issued(200, { url: '/api/media/signed' });
      renderBar();
      await waitFor(() => expect(sendButton()).toBeEnabled());
      expect(callApiWithStatus).toHaveBeenCalledWith('GET /api/windows/:id/media-url', { params: { id: '5' }, query: { mediaId: 'att:g2-w5/1700000000000_0123abcd_a.txt' } });
      await act(async () => { fireEvent.click(sendButton()); });
      expect(sentTexts()).toEqual([pathOf('a.txt')]);
    });

    it('stop the send while they are asked about', () => {
      backup('a.txt');
      callApiWithStatus.mockReturnValue(new Promise(() => {}));
      renderBar();
      expect(sendButton()).toBeDisabled();
      expect(sendButton()).toHaveAccessibleDescription('promptBar.attach.blocked.checking');
    });

    it('stop the send until one that is gone is removed', async () => {
      backup('a.txt');
      issued(404, { error: 'media_gone' });
      const { textarea } = renderBar();
      fireEvent.change(textarea, { target: { value: 'go' } });
      await waitFor(() => expect(screen.getByText('promptBar.attach.unavailable')).toBeInTheDocument());
      expect(sendButton()).toBeDisabled();
      fireEvent.click(remove('a.txt'));
      expect(sendButton()).toBeEnabled();
    });

    it('do not stop the send when the host cannot be reached, and say so', async () => {
      backup('a.txt');
      issued(503, { error: 'agent_unreachable' });
      renderBar();
      await waitFor(() => expect(screen.getByText('promptBar.attach.unconfirmed')).toBeInTheDocument());
      expect(screen.getByText('promptBar.attach.blocked.unconfirmed')).toBeInTheDocument();
      expect(sendButton()).toBeEnabled();
      issued(200, { url: '/api/media/signed' });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'media.retry' })); });
      await waitFor(() => expect(screen.queryByText('promptBar.attach.unconfirmed')).toBeNull());
      expect(getDraft('k').attachments).toMatchObject([{ check: 'ok' }]);
    });
  });

  it('keeps both the text and the attachments, without the button, when sending anyway has no known outcome', async () => {
    postFormWithProgress.mockResolvedValueOnce(answer('a.txt'));
    const input = { text: 'typed there', truncated: false, fingerprint: 'f' };
    apiWithStatus.mockResolvedValueOnce({ status: 409, body: { error: 'busy', code: 'input_not_empty', input } })
      .mockResolvedValueOnce({ status: 500, body: { error: 'boom' } });
    const { textarea, picker } = renderBar();
    fireEvent.change(textarea, { target: { value: 'hello' } });
    pick(picker, 'a.txt');
    await waitFor(() => expect(sendButton()).toBeEnabled());
    await act(async () => { fireEvent.click(sendButton()); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'promptBar.blocked.sendAnyway' })); });
    expect(sentTexts()).toEqual([`hello ${pathOf('a.txt')}`, `hello ${pathOf('a.txt')}`]);
    expect(textarea.value).toBe('hello');
    expect(within(list()).getByText('a.txt')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'promptBar.blocked.sendAnyway' })).toBeNull();
  });
});
