// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setReadableRoutes } from '../../../api/readScope';
import { HotkeyProvider } from '../../../hooks/useHotkeys';
import { ConfirmProvider } from '../../../hooks/useConfirm';
import i18n from '../../../i18n';
import { watchClosables, type Closable } from '../../../lib/closeOnBack';
import ExecutionProfilesSection from './ExecutionProfilesSection';

const toast = vi.fn();
vi.mock('../../../hooks/useToast', () => ({ useToast: () => ({ showToast: toast }) }));

const AGENTS = [
  { type: 'claude', label: 'Claude Code', launchable: true, models: [{ id: 'opus', label: 'Opus' }] },
  { type: 'codex', label: 'Codex', launchable: true, models: [{ id: 'gpt', label: 'GPT' }] },
  { type: 'generic', label: 'Generic', launchable: false, models: [] },
];
const SECRET = '--api-key=s3cret';

const profile = (over: Record<string, unknown> = {}) => ({
  id: 1, name: 'main', label: 'Main', harness: 'claude', model: 'opus', effort: null, permissionMode: 'bypassPermissions',
  extraArgs: [], sourceUnitId: null, rev: 1, createdAt: '', updatedAt: '', ...over,
});

type Answer = [status: number, body: unknown] | 'lost' | Promise<[status: number, body: unknown]>;
interface Call { method: string; url: string; body: unknown }

/** An answer the test lets through when it likes. */
function held() {
  let release!: (answer: [number, unknown]) => void;
  return { answer: new Promise<[number, unknown]>((resolve) => { release = resolve; }), release };
}

/** The hub, answering in the shapes of the API: a refusal comes back as a body, not as an exception. */
function hub(list: () => unknown[], change?: (call: Call) => Answer, agents: Answer = [200, AGENTS]) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    const call = { method: options?.method ?? 'GET', url, body: options?.body ? JSON.parse(options.body as string) : undefined };
    calls.push(call);
    const answer = await (url.startsWith('/api/agents') ? agents
      : call.method === 'GET' ? [200, list()] as const : change!(call));
    if (answer === 'lost') throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify(answer[1]), { status: answer[0] });
  }));
  return { calls, sent: () => calls.filter((c) => c.method !== 'GET') };
}

const mount = () => render(<HotkeyProvider><ConfirmProvider><ExecutionProfilesSection /></ConfirmProvider></HotkeyProvider>);
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const field = (name: string | RegExp) => screen.getByRole<HTMLInputElement>('textbox', { name });
const list = (name: string) => screen.getByRole<HTMLSelectElement>('combobox', { name });
const type = (name: string | RegExp, value: string) => fireEvent.change(field(name), { target: { value } });
const press = async (name: string | RegExp) => { await act(async () => { fireEvent.click(button(name)); }); };
const open = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Main' }));
  await waitFor(() => expect(list('Model')).toBeEnabled());
};

beforeEach(async () => { localStorage.clear(); toast.mockClear(); await i18n.changeLanguage('en'); });
afterEach(() => { cleanup(); setReadableRoutes(null); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('list', () => {
  it('shows what each profile runs, and the arguments only as a count', async () => {
    hub(() => [profile({ effort: 'high', extraArgs: [SECRET] }), profile({ id: 2, name: 'other', label: 'Other', harness: 'codex', model: null, permissionMode: 'default' })]);
    mount();
    expect(await screen.findByText('Model: Opus')).toBeInTheDocument();
    for (const text of ['main', 'Claude Code', 'Effort: high']) expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.getByText('With arguments (1)')).toBeInTheDocument();
    expect(screen.getAllByText('Not usable in workflows yet')).toHaveLength(2);
    expect(document.body.innerHTML).not.toContain('s3cret');
  });

  it('shows a failure with a way to try again', async () => {
    let fail = true;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.startsWith('/api/agents') ? new Response(JSON.stringify(AGENTS))
      : fail ? new Response('{"error":"boom"}', { status: 500 }) : new Response('[]')));
    mount();
    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
    fail = false;
    await press('Retry');
    expect(await screen.findByText('No execution profiles yet')).toBeInTheDocument();
  });

  it('opens the first profile with ordinary values, the permission notice before the save button', async () => {
    const { sent } = hub(() => [], () => [201, profile()]);
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Create the first profile' }));
    expect(field('Name').value).toBe('default');
    expect(field('Display name').value).toBe('Standard');
    const notice = screen.getByText('The agent changes files and runs commands without asking.', { exact: false });
    expect(notice.compareDocumentPosition(button('Save')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await press('Save');
    expect(sent()[0].body).toEqual({ name: 'default', label: 'Standard', harness: 'claude', model: null, effort: null, permissionMode: 'bypassPermissions', extraArgs: [] });
  });

  it('asks nothing of the hub for a read-only device', async () => {
    const { calls } = hub(() => []);
    setReadableRoutes([]);
    mount();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(calls.filter((c) => c.url.includes('execution-profiles'))).toEqual([]);
  });

  it('deletes after asking, and says when it was already gone', async () => {
    let items = [profile()];
    const { sent } = hub(() => items, () => { items = []; return [404, { error: 'Execution profile not found', code: 'not_found' }]; });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Main' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('does not affect runs in progress');
    expect(sent()).toEqual([]);
    await press('Delete');
    await waitFor(() => expect(toast).toHaveBeenCalledWith('It no longer exists.', { error: true }));
    expect(sent()[0]).toMatchObject({ method: 'DELETE', url: '/api/execution-profiles/main' });
    expect(button('Add')).toHaveFocus();
  });

  it('does not open the row that came under the finger', async () => {
    let items = [profile(), profile({ id: 2, name: 'second', label: 'Second' })];
    hub(() => items);
    mount();
    const first = await screen.findByRole('button', { name: 'Edit Main' });
    fireEvent.pointerDown(first, { pointerId: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'Edit Second' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    items = [];
  });
});

describe('dialog', () => {
  const save = async (answer: Answer) => {
    const served = hub(() => [profile()], () => answer);
    mount();
    await open();
    type('Display name', 'Mine');
    await press('Save');
    return served;
  };

  it('keeps the name read-only when editing and sends only what changed', async () => {
    const { sent } = await save([200, profile({ label: 'Mine', rev: 2 })]);
    expect(sent()[0].body).toEqual({ id: 1, rev: 1, label: 'Mine' });
  });

  it('shows a taken name at the name field and keeps the input', async () => {
    hub(() => [profile()], () => [409, { error: 'An execution profile with this name already exists', code: 'name_taken' }]);
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
    type('Name', 'main');
    type('Display name', 'Again');
    await press('Save');
    expect(field('Name')).toHaveAccessibleDescription('A profile with this name already exists.');
    expect(field('Display name').value).toBe('Again');
  });

  it('words a 400 of the schema by field', async () => {
    await save([400, { error: 'Invalid request', code: 'invalid_request', issues: [{ path: 'body.label', code: 'custom' }] }]);
    expect(field('Display name')).toHaveAccessibleDescription('Enter one line of 1 to 200 characters.');
    expect(field('Display name')).toHaveFocus();
  });

  it('names a refused argument and why at the arguments, without its value', async () => {
    const log = vi.spyOn(console, 'error');
    hub(() => [profile()], () => [400, { error: 'is set by the profile', code: 'invalid_extra_args', argument: '--model', reason: 'is set by the profile' }]);
    mount();
    await open();
    await press('Add argument');
    expect(field('Argument 1')).toHaveFocus();
    type('Argument 1', '--model=s3cret');
    await press('Save');
    const group = screen.getByRole('group', { name: 'Extra launch arguments' });
    expect(within(group).getByRole('alert')).toHaveTextContent('"--model" cannot be used: is set by the profile');
    expect(within(group).getByRole('alert')).not.toHaveTextContent('s3cret');
    expect(log).not.toHaveBeenCalled();
  });

  it('shows both sides of a stale save and overwrites only when asked', async () => {
    const current = profile({ rev: 2, label: 'Theirs', effort: 'low' });
    let first = true;
    const { sent } = hub(() => [profile()], () => {
      if (!first) return [200, current];
      first = false;
      return [409, { error: 'changed', code: 'stale', current }];
    });
    mount();
    await open();
    type('Display name', 'Mine');
    await press('Save');
    const table = screen.getByRole('table');
    expect(table).toHaveTextContent('Theirs');
    expect(table).toHaveTextContent('Mine');
    expect(sent()).toHaveLength(1);
    await press('Save mine');
    expect(sent()[1].body).toEqual({ id: 1, rev: 2, label: 'Mine' });
  });

  it('takes the current profile when asked to', async () => {
    await save([409, { error: 'changed', code: 'stale', current: profile({ rev: 2, label: 'Theirs' }) }]);
    expect(screen.getByRole('table').closest('[data-focus]')).toHaveFocus();
    await press('Use the current one');
    expect(field('Display name').value).toBe('Theirs');
    expect(field('Display name')).toHaveFocus();
  });

  it('keeps the input of a profile deleted elsewhere and can create it anew', async () => {
    const { sent } = await save([404, { error: 'Execution profile not found', code: 'not_found' }]);
    expect(screen.getByText('This execution profile no longer exists.')).toBeInTheDocument();
    await press('Create it anew');
    expect(field('Display name').value).toBe('Mine');
    expect(field('Name')).toHaveFocus();
    await press('Save');
    expect(sent()[1]).toMatchObject({ method: 'POST', body: { name: 'main', label: 'Mine' } });
  });

  it.each([['lost', 'lost' as const], ['a 502', [502, { error: 'bad gateway' }] as Answer]])('does not claim to know after %s, and reads again', async (_name, answer) => {
    let items = [profile()];
    hub(() => items, () => answer);
    mount();
    await open();
    type('Display name', 'Mine');
    await press('Save');
    expect(screen.getByText('Could not tell whether it was saved.')).toBeInTheDocument();
    items = [profile({ label: 'Mine', rev: 2 })];
    await press('Reload');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(toast).toHaveBeenCalledWith('It had been saved.');
  });

  it('leaves an unlisted model as it is', async () => {
    const { sent } = hub(() => [profile({ model: 'my-model' })], () => [200, profile()]);
    mount();
    await open();
    expect(field('Custom model ID').value).toBe('my-model');
    type('Display name', 'Mine');
    await press('Save');
    expect(sent()[0].body).toEqual({ id: 1, rev: 1, label: 'Mine' });
  });

  it('has a model chosen again when the harness does not have it', async () => {
    const { sent } = hub(() => [profile()], () => [200, profile()]);
    mount();
    await open();
    fireEvent.change(list('Harness'), { target: { value: 'codex' } });
    expect(screen.getByText('Model "opus" cannot be used with Codex. Choose again.')).toBeInTheDocument();
    expect(screen.getByText('Not usable in workflows yet', { selector: 'div' })).toBeInTheDocument();
    expect(button('Save')).toBeDisabled();
    fireEvent.change(list('Harness'), { target: { value: 'claude' } });
    expect(list('Model').value).toBe('opus');
    fireEvent.change(list('Harness'), { target: { value: 'codex' } });
    await press('Use the default model');
    await press('Save');
    expect(sent()[0].body).toEqual({ id: 1, rev: 1, harness: 'codex', model: null });
  });

  it('does not save the model from before while the typed name is empty or cannot be used', async () => {
    hub(() => [profile()]);
    mount();
    await open();
    fireEvent.change(list('Model'), { target: { value: '__custom__' } });
    expect(button('Save')).toBeDisabled();
    type('Custom model ID', 'a b');
    expect(button('Save')).toBeDisabled();
    type('Custom model ID', 'claude-x-1');
    expect(button('Save')).toBeEnabled();
  });

  it('keeps a model typed for the newly chosen harness through a stale save', async () => {
    const { sent } = await (async () => {
      let first = true;
      const current = profile({ rev: 2, label: 'Theirs' });
      const served = hub(() => [profile()], () => (first ? (first = false, [409, { error: 'changed', code: 'stale', current }]) : [200, current]));
      mount();
      await open();
      fireEvent.change(list('Harness'), { target: { value: 'codex' } });
      fireEvent.change(list('Model'), { target: { value: '__custom__' } });
      type('Custom model ID', 'my-codex');
      await press('Save');
      return served;
    })();
    await press('Save mine');
    expect(sent()[1].body).toEqual({ id: 1, rev: 2, harness: 'codex', model: 'my-codex' });
  });

  it('takes a typed model name when the list cannot be read', async () => {
    const { sent } = hub(() => [profile()], () => [200, profile()], [500, { error: 'no agents' }]);
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Main' }));
    expect(await screen.findByText('Could not load the model list. You can type a model name.')).toBeInTheDocument();
    type('Model', 'claude-x-1');
    await press('Save');
    expect(sent()[0].body).toEqual({ id: 1, rev: 1, model: 'claude-x-1' });
  });

  it('cannot be written to while saving or reading again, and keeps the focus', async () => {
    const first = held();
    hub(() => [profile()], () => first.answer);
    mount();
    await open();
    type('Display name', 'Mine');
    await press('Add argument');
    field('Display name').focus();
    await press('Save');
    expect(field('Display name')).toHaveFocus();
    expect(button('Saving...')).toBeEnabled();
    type('Display name', 'Typed meanwhile');
    type('Argument 1', '--late');
    fireEvent.change(list('Harness'), { target: { value: 'codex' } });
    fireEvent.change(list('Effort'), { target: { value: 'max' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Ask first' }));
    fireEvent.click(button('Add argument'));
    fireEvent.click(button('Remove argument 1'));
    expect([field('Display name').value, field('Argument 1').value, list('Harness').value, list('Effort').value]).toEqual(['Mine', '', 'claude', '']);
    expect(screen.queryByRole('textbox', { name: 'Argument 2' })).toBeNull();
    for (const control of [field('Display name'), field('Argument 1')]) expect(control).toHaveAttribute('readonly');
    for (const control of [list('Harness'), list('Model'), list('Effort')]) expect(control).toBeEnabled();
    await act(async () => { first.release([409, { error: 'changed', code: 'stale', current: profile({ rev: 2, label: 'Theirs' }) }]); });
    expect(field('Display name').value).toBe('Mine');
    expect(field('Display name')).not.toHaveAttribute('readonly');
  });

  it('keeps what was changed here through a second stale save, also what matched the first', async () => {
    const answers: [number, unknown][] = [
      [409, { error: 'changed', code: 'stale', current: profile({ rev: 2, label: 'Mine', effort: 'low' }) }],
      [409, { error: 'changed', code: 'stale', current: profile({ rev: 3, label: 'Third', effort: 'low' }) }],
      [200, profile()],
    ];
    const { sent } = hub(() => [profile()], () => answers.shift()!);
    mount();
    await open();
    type('Display name', 'Mine');
    fireEvent.change(list('Effort'), { target: { value: 'max' } });
    await press('Save');
    await press('Save mine');
    expect(field('Display name').value).toBe('Mine');
    await press('Save mine');
    expect(sent()[2].body).toEqual({ id: 1, rev: 3, label: 'Mine', effort: 'max' });
  });

  it('gives an unlisted model back when the harness is changed back', async () => {
    hub(() => [profile({ model: 'my-model' })]);
    mount();
    await open();
    fireEvent.change(list('Harness'), { target: { value: 'codex' } });
    expect(button('Save')).toBeDisabled();
    fireEvent.change(list('Harness'), { target: { value: 'claude' } });
    expect(field('Custom model ID').value).toBe('my-model');
    expect(button('Save')).toBeEnabled();
  });

  it('cannot be renamed into a second profile while a create is unanswered', async () => {
    let items: unknown[] = [];
    const { sent } = hub(() => items, () => 'lost');
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
    type('Name', 'main');
    type('Display name', 'Main');
    await press('Save');
    expect(button('Reload')).toHaveFocus();
    type('Name', 'other');
    expect(field('Name').value).toBe('main');
    expect(field('Name')).toHaveAttribute('readonly');
    items = [profile({ label: 'Main', model: null })];
    await press('Reload');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(toast).toHaveBeenCalledWith('It had been saved.');
    expect(sent()).toHaveLength(1);
  });

  it('says it was not saved, and takes input again, when the name is not there', async () => {
    hub(() => [], () => 'lost');
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
    type('Name', 'main');
    type('Display name', 'Main');
    await press('Save');
    await press('Reload');
    expect(screen.getByText('It was not saved. You can save again.')).toBeInTheDocument();
    expect(field('Name')).not.toHaveAttribute('readonly');
  });

  it('moves the focus to the list after the first profile is made, once it is read', async () => {
    let items: unknown[] = [];
    hub(() => items, () => { items = [profile()]; return [201, profile()]; });
    mount();
    const first = await screen.findByRole('button', { name: 'Create the first profile' });
    first.focus();
    fireEvent.click(first);
    await press('Save');
    await waitFor(() => expect(button('Add')).toHaveFocus());
  });

  it('asks before discarding input, and stays in place for "back"', async () => {
    const closables: Closable[] = [];
    const stop = watchClosables({ opened: (item) => closables.push(item), closed: () => {} });
    hub(() => [profile()]);
    mount();
    await open();
    type('Display name', 'Mine');
    let answered: boolean | void;
    await act(async () => { answered = closables[0].close(); });
    expect(answered!).toBe(false);
    // "back" again, on the question: it is taken back, and the input is still there.
    await act(async () => { closables.at(-1)!.close(); });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(field('Display name').value).toBe('Mine');
    await press('Cancel');
    await press('Discard');
    expect(screen.queryByRole('dialog')).toBeNull();
    stop();
  });
});
