import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PromptInputBar, { type WindowEchoTarget } from './PromptInputBar';
import { loadDraft } from './transcriptDrafts';

const { uploadFile, apiWithStatus } = vi.hoisted(() => ({ uploadFile: vi.fn(), apiWithStatus: vi.fn() }));
vi.mock('../../api/client', () => ({ uploadFile, apiWithStatus }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key) }),
}));
vi.mock('./useChatCommands', () => ({ useChatCommands: () => [] }));

function setMobile(matches: boolean): void {
  window.matchMedia = ((query: string) => ({ matches, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
}

const echoTarget = (): WindowEchoTarget => ({
  controller: { echoes: [], begin: vi.fn(() => 'e'), addKnown: vi.fn(), accepted: vi.fn(), refused: vi.fn(), dismiss: vi.fn(), unknown: vi.fn(), reconcile: vi.fn(() => ({ echoes: [], handled: new Set<string>() })), clear: vi.fn() },
  knownKeys: () => null,
});

function renderBar(props: Partial<React.ComponentProps<typeof PromptInputBar>> = {}) {
  const onParentDrop = vi.fn();
  const view = render(
    <div onDrop={onParentDrop} onDragOver={vi.fn()}>
      <PromptInputBar windowId={5} paneId="pane" draftKey="k" agentDetected contextHistory={[]} onSent={vi.fn()} windowEcho={echoTarget()} {...props} />
    </div>,
  );
  const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
  const bar = textarea.closest('.thread-composer') as HTMLElement;
  const picker = view.container.querySelector('input[type="file"]') as HTMLInputElement;
  return { textarea, bar, picker, onParentDrop };
}

const file = (name: string) => new File(['x'], name, { type: 'image/png' });
const stored = (path: string) => ({ path, name: path.split('/').pop(), size: 1 });

describe('PromptInputBar attachments', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    setMobile(false);
  });

  it('uploads a picked file to the window and puts its path at the caret', async () => {
    uploadFile.mockResolvedValue(stored('/tmp/azito-attachments/w5/1_a_a.png'));
    const { textarea, picker } = renderBar();
    fireEvent.change(textarea, { target: { value: 'see  now' } });
    textarea.setSelectionRange(4, 4);
    fireEvent.change(picker, { target: { files: [file('a.png')] } });
    await waitFor(() => expect(textarea.value).toBe('see /tmp/azito-attachments/w5/1_a_a.png now'));
    expect(uploadFile).toHaveBeenCalledWith('/windows/5/attachments', expect.any(File));
    expect(textarea).toHaveFocus();
    expect(textarea.selectionStart).toBe('see /tmp/azito-attachments/w5/1_a_a.png'.length);
  });

  it('inserts several files one after another, separated by spaces, in the order given', async () => {
    uploadFile.mockResolvedValueOnce(stored('/p/one.png')).mockResolvedValueOnce(stored('/p/two.png'));
    const { textarea, picker } = renderBar();
    fireEvent.change(picker, { target: { files: [file('one.png'), file('two.png')] } });
    await waitFor(() => expect(textarea.value).toBe('/p/one.png /p/two.png'));
  });

  it('shows the progress while uploading and clears it afterwards', async () => {
    let finish: (value: unknown) => void = () => {};
    uploadFile.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const { picker } = renderBar();
    fireEvent.change(picker, { target: { files: [file('a.png')] } });
    expect(await screen.findByRole('status')).toHaveTextContent('promptBar.attach.uploading {"done":0,"total":1}');
    finish(stored('/p/a.png'));
    await waitFor(() => expect(screen.getByRole('status')).toBeEmptyDOMElement());
  });

  it('takes a paste that carries files, and leaves a text paste alone', async () => {
    uploadFile.mockResolvedValue(stored('/p/shot.png'));
    const { textarea } = renderBar();
    expect(fireEvent.paste(textarea, { clipboardData: { files: [], getData: () => 'plain' } })).toBe(true);
    expect(uploadFile).not.toHaveBeenCalled();
    expect(fireEvent.paste(textarea, { clipboardData: { files: [file('shot.png')] } })).toBe(false);
    await waitFor(() => expect(textarea.value).toBe('/p/shot.png'));
  });

  it('takes dropped files without letting the drop reach a surrounding drop zone', async () => {
    uploadFile.mockResolvedValue(stored('/p/d.png'));
    const { textarea, bar, onParentDrop } = renderBar();
    const dataTransfer = { types: ['Files'], files: [file('d.png')] };
    fireEvent.dragEnter(bar, { dataTransfer });
    expect(screen.getByText('promptBar.attach.dropHint')).toBeInTheDocument();
    fireEvent.drop(bar, { dataTransfer });
    await waitFor(() => expect(textarea.value).toBe('/p/d.png'));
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
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it('ignores drops on a phone (the button and paste remain)', () => {
    setMobile(true);
    const { bar, onParentDrop } = renderBar();
    fireEvent.drop(bar, { dataTransfer: { types: ['Files'], files: [file('d.png')] } });
    expect(onParentDrop).toHaveBeenCalled();
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it('reports a file that was too large with the limit, and keeps the files that went through', async () => {
    uploadFile.mockResolvedValueOnce({ error: 'too_large', maxBytes: 25 * 1024 * 1024 }).mockResolvedValueOnce(stored('/p/ok.png'));
    const { textarea, picker } = renderBar();
    fireEvent.change(picker, { target: { files: [file('big.bin'), file('ok.png')] } });
    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(textarea.value).toBe('/p/ok.png'));
    expect(alert).toHaveTextContent('big.bin');
    expect(alert).toHaveTextContent('too_large');
    expect(alert).toHaveTextContent('25.0 MB');
    fireEvent.click(screen.getByRole('button', { name: 'promptBar.attach.dismiss' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows the server\'s own reason and a network failure instead of swallowing them', async () => {
    uploadFile.mockResolvedValueOnce({ error: 'tmux is not available on this host' }).mockRejectedValueOnce(new Error('Unauthorized'));
    const { picker } = renderBar();
    fireEvent.change(picker, { target: { files: [file('a.png'), file('b.png')] } });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('tmux is not available on this host'));
    expect(screen.getByRole('alert')).toHaveTextContent('Unauthorized');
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
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it('opens the file picker from the button when enabled', () => {
    const { picker } = renderBar();
    const click = vi.spyOn(picker, 'click');
    const button = screen.getByRole('button', { name: 'promptBar.attach.label' });
    expect(button).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(button);
    expect(click).toHaveBeenCalled();
  });

  describe('an upload that ends while the message is being sent', () => {
    type Sent = { status: number; body: unknown };
    const startSend = (textarea: HTMLTextAreaElement, text: string): { settle: (answer: Sent) => Promise<void> } => {
      let settle: (answer: Sent) => void = () => {};
      apiWithStatus.mockReturnValue(new Promise<Sent>((resolve) => { settle = resolve; }));
      fireEvent.change(textarea, { target: { value: text } });
      fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
      return { settle: async (answer) => { await act(async () => { settle(answer); }); } };
    };
    const startUpload = (picker: HTMLInputElement): { finish: (path: string) => Promise<void> } => {
      let finish: (value: unknown) => void = () => {};
      uploadFile.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      fireEvent.change(picker, { target: { files: [file('a.png')] } });
      return { finish: async (path) => { await act(async () => { finish(stored(path)); }); } };
    };

    it('keeps its path in the input and the draft when the send succeeds', async () => {
      const { textarea, picker } = renderBar();
      const upload = startUpload(picker);
      const send = startSend(textarea, 'look');
      await waitFor(() => expect(apiWithStatus).toHaveBeenCalled());
      expect(textarea.value).toBe(''); // the input clears as soon as the message is sent
      await upload.finish('/p/late.png');
      await waitFor(() => expect(textarea.value).toBe('/p/late.png'));
      await send.settle({ status: 200, body: { ok: true } });
      await waitFor(() => expect(textarea.value).toBe('/p/late.png'));
      expect(JSON.parse(apiWithStatus.mock.calls[0][1].body).text).toBe('look');
      await waitFor(() => expect(loadDraft('k')).toBe('/p/late.png'));
    });

    it('keeps its path after the text that stays when the send fails', async () => {
      const { textarea, picker } = renderBar();
      const upload = startUpload(picker);
      const send = startSend(textarea, 'look');
      await waitFor(() => expect(apiWithStatus).toHaveBeenCalled());
      await upload.finish('/p/late.png');
      await send.settle({ status: 400, body: { error: 'boom' } });
      await waitFor(() => expect(textarea.value).toBe('look\n\n/p/late.png'));
      await waitFor(() => expect(loadDraft('k')).toBe('look\n\n/p/late.png'));
      expect(screen.getByText('boom')).toBeInTheDocument();
    });

    it('puts the paths of several uploads in order', async () => {
      uploadFile.mockResolvedValueOnce(stored('/p/one.png')).mockResolvedValueOnce(stored('/p/two.png'));
      const { textarea, picker } = renderBar();
      const send = startSend(textarea, 'go');
      fireEvent.change(picker, { target: { files: [file('one.png'), file('two.png')] } });
      await waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(2));
      await send.settle({ status: 200, body: { ok: true } });
      await waitFor(() => expect(textarea.value).toBe('/p/one.png /p/two.png'));
    });
  });

  describe('an upload that ends after the bar was left', () => {
    it('puts the path into the draft of the conversation it was started in, and touches nothing of the bar that is gone', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      let finish: (value: unknown) => void = () => {};
      uploadFile.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      const { picker } = renderBar();
      fireEvent.change(picker, { target: { files: [file('a.png')] } });
      cleanup();
      await act(async () => { finish(stored('/p/gone.png')); });
      expect(loadDraft('k')).toBe('/p/gone.png');
      expect(error).not.toHaveBeenCalled();
      error.mockRestore();
    });

    it('puts the path into the new bar of the same conversation when the bar was remounted, and it is not lost on the next draft save', async () => {
      let finish: (value: unknown) => void = () => {};
      uploadFile.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      const first = renderBar();
      fireEvent.change(first.picker, { target: { files: [file('a.png')] } });
      cleanup();

      const second = renderBar();
      fireEvent.change(second.textarea, { target: { value: 'look' } });
      await act(async () => { finish(stored('/p/late.png')); });
      expect(second.textarea.value).toBe('look /p/late.png');
      await waitFor(() => expect(loadDraft('k')).toBe('look /p/late.png'));
    });

    it('does not put the path into the input of another conversation the bar moved to', async () => {
      let finish: (value: unknown) => void = () => {};
      uploadFile.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      const view = render(<PromptInputBar windowId={5} paneId="pane" draftKey="k" agentDetected contextHistory={[]} onSent={vi.fn()} windowEcho={echoTarget()} />);
      const picker = view.container.querySelector('input[type="file"]') as HTMLInputElement;
      fireEvent.change(picker, { target: { files: [file('a.png')] } });
      view.rerender(<PromptInputBar windowId={5} paneId="pane" draftKey="other" agentDetected contextHistory={[]} onSent={vi.fn()} windowEcho={echoTarget()} />);
      await act(async () => { finish(stored('/p/first.png')); });
      expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
      expect(loadDraft('k')).toBe('/p/first.png');
      expect(loadDraft('other')).toBe('');
    });
  });
});
