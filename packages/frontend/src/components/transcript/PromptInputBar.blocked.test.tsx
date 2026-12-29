import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ChatComposer from './ChatComposer';
import { endComposing, forgetDrafts, giveBack, startComposing } from './composerDraftStore';
import PromptInputBar from './PromptInputBar';
import { loadDraft } from './transcriptDrafts';

const { postFormWithProgress, apiWithStatus } = vi.hoisted(() => ({ postFormWithProgress: vi.fn(), apiWithStatus: vi.fn() }));
vi.mock('../../hooks/useServerPath', () => ({ useServerPath: () => null }));
vi.mock('../../api/client', () => ({ postFormWithProgress, apiWithStatus }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('./useInputCandidates', () => {
  const model = { trigger: '/', kind: 'command', name: 'model', insert: '/model ', options: [{ value: 'opus', label: 'Opus', insert: '/model opus' }] };
  return { useInputCandidates: () => ({ status: 'ready', candidates: [model], reload: () => {} }) };
});

const SEEN = { text: 'give another tip', truncated: false, fingerprint: 'a'.repeat(64) };
const CHANGED = { text: 'run the tests', truncated: false, fingerprint: 'b'.repeat(64) };
const refused = (input: typeof SEEN) => ({ status: 409, body: { error: 'x', code: 'input_not_empty', input } });
const OK = { status: 200, body: { ok: true } };

const onSent = vi.fn();
const element = (props: Partial<React.ComponentProps<typeof PromptInputBar>> = {}) => (
  <PromptInputBar windowId={5} serverName="srv" paneId="pane" draftKey="k" agentDetected agentType="claude" contextHistory={[]} onSent={onSent} {...props} />
);

function renderBar() {
  const view = render(element());
  return { ...view, textarea: screen.getByRole('combobox') as HTMLTextAreaElement };
}

const sentBodies = () => apiWithStatus.mock.calls.map(([, init]) => JSON.parse((init as { body: string }).body) as Record<string, unknown>);
const anyway = () => screen.queryByRole('button', { name: 'promptBar.blocked.sendAnyway' });
const send = () => fireEvent.click(screen.getByRole('button', { name: 'promptBar.sendWithShortcut' }));

async function sendRefused(textarea: HTMLTextAreaElement, value = 'hello') {
  apiWithStatus.mockResolvedValueOnce(refused(SEEN));
  fireEvent.change(textarea, { target: { value } });
  send();
  await screen.findByRole('alert');
}

describe('PromptInputBar over text in the agent input', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    forgetDrafts();
    localStorage.clear();
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  });
  afterEach(cleanup);

  it('shows the seen text and sends the refused message over it, then behaves like an ordinary send', async () => {
    const { textarea } = renderBar();
    await sendRefused(textarea);
    expect(screen.getByTestId('blocked-input-text').textContent).toBe(SEEN.text);
    expect(screen.getByRole('alert').textContent).toContain('promptBar.blocked.title');
    expect(textarea.value).toBe('hello');

    apiWithStatus.mockResolvedValueOnce(OK);
    fireEvent.click(anyway()!);

    await waitFor(() => expect(textarea.value).toBe(''));
    expect(sentBodies()[1]).toEqual({ windowId: 5, paneId: 'pane', text: 'hello', overInput: SEEN.fingerprint });
    expect(anyway()).toBeNull();
    expect(onSent).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(textarea);
    await waitFor(() => expect(loadDraft('k')).toBe(''));
  });

  it('keeps the notice with a loading button while sending', async () => {
    const { textarea } = renderBar();
    await sendRefused(textarea);
    let resolve!: (value: unknown) => void;
    apiWithStatus.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    fireEvent.click(anyway()!);
    const button = screen.getByRole('button', { name: 'actions.processing' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    await act(async () => { resolve(OK); });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the new text when the input has changed', async () => {
    const { textarea } = renderBar();
    await sendRefused(textarea);
    apiWithStatus.mockResolvedValueOnce(refused(CHANGED));
    fireEvent.click(anyway()!);
    await waitFor(() => expect(screen.getByTestId('blocked-input-text').textContent).toBe(CHANGED.text));
    expect(screen.getByRole('alert').textContent).toContain('promptBar.blocked.changed');

    apiWithStatus.mockResolvedValueOnce(OK);
    fireEvent.click(anyway()!);
    await waitFor(() => expect(textarea.value).toBe(''));
    expect(sentBodies()[2]).toMatchObject({ text: 'hello', overInput: CHANGED.fingerprint });
  });

  it('marks a cut text', async () => {
    const { textarea } = renderBar();
    apiWithStatus.mockResolvedValueOnce(refused({ ...SEEN, truncated: true }));
    fireEvent.change(textarea, { target: { value: 'hello' } });
    send();
    expect((await screen.findByTestId('blocked-input-text')).textContent).toBe(`${SEEN.text}…`);
  });

  it('drops the button and gives the reason when sending anyway is refused for another reason', async () => {
    const { textarea } = renderBar();
    await sendRefused(textarea);
    apiWithStatus.mockResolvedValueOnce({ status: 409, body: { error: 'x', code: 'trust_dialog' } });
    fireEvent.click(anyway()!);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('promptBar.reject.trust_dialog'));
    expect(anyway()).toBeNull();
    expect(textarea.value).toBe('hello');
  });

  it.each([['input_unreadable'], ['input_not_empty']])('offers no button for %s without the seen text', async (code) => {
    const { textarea } = renderBar();
    apiWithStatus.mockResolvedValueOnce({ status: 409, body: { error: 'x', code } });
    fireEvent.change(textarea, { target: { value: 'hello' } });
    send();
    expect((await screen.findByRole('alert')).textContent).toBe(`promptBar.reject.${code}`);
    expect(anyway()).toBeNull();
  });

  it('does not retry when the connection is lost', async () => {
    const { textarea } = renderBar();
    await sendRefused(textarea);
    apiWithStatus.mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(anyway()!);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('promptBar.outcomeUnknown'));
    expect(anyway()).toBeNull();
    expect(apiWithStatus).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['the message', (view: ReturnType<typeof renderBar>) => fireEvent.change(view.textarea, { target: { value: 'hello!' } })],
    ['the pane', (view: ReturnType<typeof renderBar>) => view.rerender(element({ paneId: 'other' }))],
    ['the conversation', (view: ReturnType<typeof renderBar>) => view.rerender(element({ draftKey: 'other' }))],
    ['being read-only', (view: ReturnType<typeof renderBar>) => view.rerender(element({ readOnlyReason: 'read only' }))],
  ])('drops the button when %s changes', async (_name, change) => {
    const view = renderBar();
    await sendRefused(view.textarea);
    act(() => { change(view); });
    expect(anyway()).toBeNull();
  });

  it('gives only the reason when a file is attached during the send, until the next send', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:a');
    URL.revokeObjectURL = vi.fn();
    const { textarea, container } = renderBar();
    let resolveSend!: (value: unknown) => void;
    let resolveUpload!: (value: unknown) => void;
    apiWithStatus.mockReturnValueOnce(new Promise((r) => { resolveSend = r; }));
    postFormWithProgress.mockReturnValueOnce(new Promise((r) => { resolveUpload = r; }));
    fireEvent.change(textarea, { target: { value: 'hello' } });
    send();
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File(['x'], 'a.png')] } });
    await act(async () => { resolveUpload({ status: 200, body: { path: '/h/.azito/attachments/g2-w5/1700000000000_0123abcd_a.png', name: 'a.png', size: 1 } }); });
    await act(async () => { resolveSend(refused(SEEN)); });
    expect(textarea.value).toBe('hello');
    expect(screen.getByRole('img', { name: 'a.png' })).toBeInTheDocument();
    expect(anyway()).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe('promptBar.reject.input_not_empty');

    apiWithStatus.mockResolvedValueOnce(OK);
    await act(async () => { send(); });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('never sends overInput on an ordinary send, also by Ctrl+Enter and after a refusal', async () => {
    const { textarea } = renderBar();
    await sendRefused(textarea);
    apiWithStatus.mockResolvedValue(refused(SEEN));
    await act(async () => { fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true }); });
    await act(async () => { send(); });
    expect(apiWithStatus).toHaveBeenCalledTimes(3);
    for (const body of sentBodies()) expect(body).not.toHaveProperty('overInput');
    expect(screen.getByRole('alert').textContent).toContain('promptBar.blocked.title');
  });

  it('tells the view what was accepted, and that it went over text in the input', async () => {
    const onAccepted = vi.fn();
    render(element({ recordOffset: () => 3, onAccepted }));
    const textarea = screen.getByRole('combobox') as HTMLTextAreaElement;
    await sendRefused(textarea);
    expect(onAccepted).not.toHaveBeenCalled();
    apiWithStatus.mockResolvedValueOnce(OK);
    await act(async () => { fireEvent.click(anyway()!); });
    apiWithStatus.mockResolvedValueOnce(OK);
    fireEvent.change(textarea, { target: { value: 'next' } });
    await act(async () => { send(); });
    expect(onAccepted.mock.calls).toEqual([['hello', 3, true], ['next', 3, false]]);
  });

  it.each([
    ['was lost on the way', () => apiWithStatus.mockRejectedValueOnce(new Error('offline')), 'promptBar.outcomeUnknown'],
    ['got through', () => apiWithStatus.mockResolvedValueOnce(OK), null],
  ])('drops the offer of one place once the same message, sent from another, %s', async (_name, answer, reason) => {
    render(<>{element()}{element()}</>);
    const [first, second] = screen.getAllByRole('combobox') as HTMLTextAreaElement[];
    apiWithStatus.mockResolvedValueOnce(refused(SEEN));
    fireEvent.change(first, { target: { value: 'hello' } });
    await act(async () => { fireEvent.keyDown(first, { key: 'Enter', ctrlKey: true }); });
    expect(anyway()).not.toBeNull();

    answer();
    await act(async () => { fireEvent.keyDown(second, { key: 'Enter', ctrlKey: true }); });
    expect(anyway()).toBeNull();
    if (reason !== null) {
      for (const alert of screen.getAllByRole('alert')) expect(alert.textContent).toBe(reason);
      expect(screen.getAllByRole('alert')).toHaveLength(2);
      return;
    }
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(first, { target: { value: 'hello' } });
    expect(anyway()).toBeNull();
  });

  it.each([
    ['the message', (view: ReturnType<typeof renderBar>) => fireEvent.change(view.textarea, { target: { value: 'hello!' } }),
      (view: ReturnType<typeof renderBar>) => fireEvent.change(view.textarea, { target: { value: 'hello' } })],
    ['the pane', (view: ReturnType<typeof renderBar>) => view.rerender(element({ paneId: 'other' })),
      (view: ReturnType<typeof renderBar>) => view.rerender(element())],
    ['the conversation', (view: ReturnType<typeof renderBar>) => view.rerender(element({ draftKey: 'other' })),
      (view: ReturnType<typeof renderBar>) => view.rerender(element())],
  ])('does not bring the button back when %s returns to what it was', async (_name, change, restore) => {
    const view = renderBar();
    await sendRefused(view.textarea);
    act(() => { change(view); });
    act(() => { restore(view); });
    expect(view.textarea.value).toBe('hello');
    expect(anyway()).toBeNull();
  });

  it('leaves the offer of the conversation shown now alone when an answer for another arrives', async () => {
    const view = renderBar();
    let resolve!: (value: unknown) => void;
    apiWithStatus.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    fireEvent.change(view.textarea, { target: { value: 'first' } });
    send();
    view.rerender(element({ draftKey: 'other' }));
    await sendRefused(view.textarea, 'second');
    await act(async () => { resolve(refused(CHANGED)); });
    expect(anyway()).not.toBeNull();
    expect(screen.getByTestId('blocked-input-text').textContent).toBe(SEEN.text);
  });

  it('types nothing when a change that waited would alter the refused message', async () => {
    const { textarea } = renderBar();
    await sendRefused(textarea);
    // A message given back during a conversion goes in as the send starts, before the button is gone.
    act(() => {
      startComposing('k');
      giveBack('k', ['late']);
      endComposing('k');
    });
    fireEvent.click(anyway()!);
    expect(apiWithStatus).toHaveBeenCalledTimes(1);
    expect(textarea.value).toBe('late\n\nhello');
    expect(anyway()).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe('promptBar.reject.input_not_empty');
  });

  it('sends once when the same input is open in two places', async () => {
    render(<>{element()}{element()}</>);
    const [first] = screen.getAllByRole('combobox') as HTMLTextAreaElement[];
    apiWithStatus.mockResolvedValueOnce(refused(SEEN));
    fireEvent.change(first, { target: { value: 'hello' } });
    await act(async () => { fireEvent.keyDown(first, { key: 'Enter', ctrlKey: true }); });
    let resolve!: (value: unknown) => void;
    apiWithStatus.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    fireEvent.click(anyway()!);
    for (const button of screen.getAllByRole('button', { name: 'promptBar.sendWithShortcut' })) fireEvent.click(button);
    expect(apiWithStatus).toHaveBeenCalledTimes(2);
    await act(async () => { resolve(OK); });
    expect(first.value).toBe('');
  });

  it('offers nothing where messages are submitted without waiting', async () => {
    const submit = vi.fn(async () => ({ error: 'refused', restore: ['hello'] }));
    render(<ChatComposer draftKey="k" submit={submit} upload={vi.fn()} contextHistory={[]} onSent={onSent} />);
    const textarea = screen.getByRole('combobox') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'hello' } });
    await act(async () => { send(); });
    expect(screen.getByRole('alert').textContent).toBe('refused');
    expect(anyway()).toBeNull();
  });

  it('sends the refused command option over the input, not the text in the bar', async () => {
    const { textarea } = renderBar();
    fireEvent.change(textarea, { target: { value: '/model' } });
    textarea.setSelectionRange(6, 6);
    fireEvent.select(textarea);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    apiWithStatus.mockResolvedValueOnce(refused(SEEN));
    await act(async () => { fireEvent.keyDown(textarea, { key: 'Enter' }); });
    apiWithStatus.mockResolvedValueOnce(OK);
    await act(async () => { fireEvent.click(anyway()!); });
    expect(sentBodies().map((body) => [body.text, body.overInput])).toEqual([['/model opus', undefined], ['/model opus', SEEN.fingerprint]]);
    expect(textarea.value).toBe('');
  });
});
