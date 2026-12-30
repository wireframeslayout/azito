// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { connectOutbox, outgoingOf, resetOutbox } from '../../lib/chatOutbox';
import NewChatForm from './NewChatForm';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});
const confirm = vi.fn(async () => true);
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => confirm }));
const { folders } = vi.hoisted(() => ({ folders: { current: {} as Record<string, unknown> } }));
const LISTED = { loading: false, foldersLoading: false, refusal: null, error: null, refresh: () => {}, servers: [{ serverName: 'local' }], serverName: 'local', folders: [{ cwd: '/p', branch: 'main', isProjectFolder: true }] };
folders.current = LISTED;
vi.mock('./useStartFolders', () => ({
  useStartFolders: () => folders.current,
  folderName: () => 'p',
}));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: () => {} }) }));
vi.mock('../../hooks/useAgentDefinitions', () => ({ useAgentDefinitions: () => ({ agents: [] }) }));

afterEach(() => { vi.unstubAllGlobals(); confirm.mockClear(); localStorage.clear(); resetOutbox(); });
const toSend = (session: number) => outgoingOf(session).map((message) => message.text);

it('asks once whether the folder is trusted, then starts the chat there without prompts by default', async () => {
  const sent: { url: string; body: unknown }[] = [];
  let trusted = false;
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit) => {
    sent.push({ url, body: JSON.parse(options.body as string) });
    if (url === '/api/sessions/trust') { trusted = true; return new Response('{"trusted":true}', { status: 200 }); }
    return trusted
      ? new Response('{"id":1,"title":null}', { status: 201 })
      : new Response('{"error":"no","code":"trust_required","path":"/p"}', { status: 409 });
  }));
  const onCreated = vi.fn();
  render(<NewChatForm projectId={1} onCreated={onCreated} onCancel={() => {}} />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'start' })); });
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(sent.map((r) => r.url)).toEqual(['/api/sessions', '/api/sessions/trust', '/api/sessions']);
  expect(sent[2].body).toEqual({ projectId: 1, serverName: 'local', permissionMode: 'bypassPermissions', requestId: expect.any(String) });
  // The same request as the one refused for the folder.
  expect(sent[2].body).toEqual(sent[0].body);
  expect(onCreated).toHaveBeenCalled();
});

it('opens the chat at once with what was written to be sent there, and remembers the settings', async () => {
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit) => {
    sent.push({ url, body: JSON.parse(options.body as string) });
    return new Response('{"id":5,"title":null}', { status: 201 });
  }));
  const onCreated = vi.fn();
  render(<NewChatForm projectId={1} onCreated={onCreated} onCancel={() => {}} />);
  fireEvent.change(screen.getByRole('textbox', { name: 'firstMessage' }), { target: { value: 'hello' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'permission.label' }), { target: { value: 'default' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'start' })); });
  // Nothing is waited for here: the view of the conversation sends it.
  expect(sent.map((request) => request.url)).toEqual(['/api/sessions']);
  expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: 5 }), 'hello');
  expect(toSend(5)).toEqual(['hello']);
  expect(JSON.parse(localStorage.getItem('azito:chat-defaults')!)).toMatchObject({ permissionMode: 'default' });
});

it('starts once however often start is pressed before the answer', async () => {
  localStorage.clear();
  const sent: string[] = [];
  let answer!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    sent.push(url);
    return new Promise<Response>((resolve) => { answer = resolve; });
  }));
  render(<NewChatForm projectId={1} onCreated={() => {}} onCancel={() => {}} />);
  const box = screen.getByRole('textbox', { name: 'firstMessage' });
  fireEvent.change(box, { target: { value: 'hello' } });
  await act(async () => {
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
  });
  await act(async () => { answer(new Response('{"id":5,"title":null}', { status: 201 })); });
  expect(sent).toEqual(['/api/sessions']);
});

it('does not send a first message it could not keep, and keeps it on the screen', async () => {
  localStorage.clear();
  const sent: { url: string; body: string }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit) => {
    sent.push({ url, body: options.body as string });
    return new Response('{"id":5,"title":null}', { status: 201 });
  }));
  const write = Storage.prototype.setItem;
  const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
    if (key.includes('outbox')) throw new Error('quota');
    write.call(this, key, value);
  });
  const created = vi.fn();
  render(<NewChatForm projectId={1} onCreated={created} onCancel={() => {}} />);
  const box = screen.getByRole('textbox', { name: 'firstMessage' });
  fireEvent.change(box, { target: { value: 'hello' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'start' })); });
  expect(sent).toHaveLength(1);
  expect(created).not.toHaveBeenCalled();
  expect(box).toHaveValue('hello');
  expect(screen.getByRole('alert')).toHaveTextContent('errors.cannot_keep');
  full.mockRestore();
  // Pressed again with room: asked with the same ID, for which the hub gives the same conversation.
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'start' })); });
  expect(sent).toEqual([sent[0], sent[0]]);
  expect(toSend(5)).toEqual(['hello']);
});

it('says why the folders could not be listed and offers to read them again', () => {
  const refresh = vi.fn();
  folders.current = { ...LISTED, folders: [], error: 'HTTP 500', refresh };
  render(<NewChatForm projectId={1} onCreated={() => {}} onCancel={() => {}} />);
  expect(screen.getByRole('alert')).toHaveTextContent('HTTP 500');
  fireEvent.click(screen.getByRole('button', { name: 'retry' }));
  expect(refresh).toHaveBeenCalled();
  folders.current = LISTED;
});

it('keeps the choice of server while one of them cannot be used, and says why', () => {
  folders.current = { ...LISTED, servers: [{ serverName: 'local' }, { serverName: 'box' }], serverName: 'box', folders: [], refusal: { error: 'no', code: 'linger_required' } };
  render(<NewChatForm projectId={1} onCreated={() => {}} onCancel={() => {}} />);
  expect(screen.getByRole('alert')).toHaveTextContent('errors.linger_required');
  expect(screen.getByRole('combobox', { name: 'server' })).toHaveValue('box');
  expect(screen.getByRole('button', { name: 'start' })).toBeDisabled();
  folders.current = LISTED;
});

it('keeps what was written before there is a conversation across a reload', () => {
  const first = render(<NewChatForm projectId={3} onCreated={() => {}} onCancel={() => {}} />);
  fireEvent.change(screen.getByRole('textbox', { name: 'firstMessage' }), { target: { value: 'half written' } });
  first.unmount();
  render(<NewChatForm projectId={3} onCreated={() => {}} onCancel={() => {}} />);
  expect(screen.getByRole('textbox', { name: 'firstMessage' })).toHaveValue('half written');
});

it('keeps what was written when the project chosen in its place changes or has no folder, and makes it as told to', async () => {
  const create = vi.fn(async () => ({ session: { id: 7, title: null } as never }));
  const form = (projectId: number) => (
    <NewChatForm projectId={projectId} draftKey="new-thread-1" create={create} place={<select aria-label="project" />} onCreated={() => {}} />
  );
  const view = render(form(1));
  fireEvent.change(screen.getByRole('textbox', { name: 'firstMessage' }), { target: { value: 'kept' } });
  folders.current = { ...LISTED, servers: [], serverName: '', folders: [] };
  view.rerender(form(2));
  expect(screen.getByText('errors.no_project_folder')).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'firstMessage' })).toHaveValue('kept');
  expect(screen.getByRole('button', { name: 'start' })).toBeDisabled();
  expect(screen.getByRole('combobox', { name: 'project' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'common:actions.cancel' })).toBeNull();
  folders.current = LISTED;
  view.rerender(form(3));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'start' })); });
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ projectId: 3 }));
  expect(toSend(7)).toEqual(['kept']);
  expect(localStorage.getItem('azito.transcript.draft.new-thread-1')).toBeNull();
});

it('asks with the same ID again when no answer came, and with another one for another folder', async () => {
  const sent: string[] = [];
  const create = vi.fn(async (input: { requestId: string }) => {
    sent.push(input.requestId);
    if (sent.length < 3) throw new TypeError('lost');
    return { session: { id: 8, title: null } as never };
  });
  const onCreated = vi.fn();
  folders.current = { ...LISTED, folders: [...LISTED.folders, { cwd: '/q', branch: 'other', isProjectFolder: false }] };
  render(<NewChatForm projectId={1} create={create} onCreated={onCreated} />);
  const start = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'start' })); });
  await start();
  await start();
  expect(sent[1]).toBe(sent[0]);
  fireEvent.change(screen.getByRole('combobox', { name: 'folder' }), { target: { value: '/q' } });
  await start();
  expect(sent[2]).not.toBe(sent[0]);
  expect(onCreated).toHaveBeenCalledTimes(1);
  folders.current = LISTED;
});

it('asks once more with a new ID when the conversation of the ID is archived, and keeps what was written', async () => {
  const sent: string[] = [];
  const archived = { refusal: { error: 'archived', code: 'request_archived' } };
  const create = vi.fn(async (input: { requestId: string }) => {
    sent.push(input.requestId);
    return sent.length === 2 ? { session: { id: 12, title: null } as never } : archived;
  });
  const onCreated = vi.fn();
  const view = render(<NewChatForm projectId={1} create={create} onCreated={onCreated} />);
  fireEvent.change(screen.getByRole('textbox', { name: 'firstMessage' }), { target: { value: 'again' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'start' })); });
  expect(sent).toHaveLength(2);
  expect(sent[1]).not.toBe(sent[0]);
  expect(toSend(12)).toEqual(['again']);
  view.unmount();

  // Refused again: no third try, and the text stays.
  sent.length = 0;
  create.mockImplementation(async (input) => { sent.push(input.requestId); return archived; });
  render(<NewChatForm projectId={1} create={create} onCreated={onCreated} />);
  fireEvent.change(screen.getByRole('textbox', { name: 'firstMessage' }), { target: { value: 'kept' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'start' })); });
  expect(sent).toHaveLength(2);
  expect(screen.getByRole('textbox', { name: 'firstMessage' })).toHaveValue('kept');
});

const textbox = () => screen.getByRole('textbox', { name: 'firstMessage' });
const writeText = (value: string) => act(async () => { fireEvent.change(textbox(), { target: { value } }); });

it('comes back with the server, the folder and the permissions chosen for what was written', async () => {
  folders.current = { ...LISTED, servers: [{ serverName: 'local' }, { serverName: 'other' }], folders: [...LISTED.folders, { cwd: '/w', branch: 'b', isProjectFolder: false }] };
  const first = render(<NewChatForm projectId={1} onCreated={() => {}} />);
  await writeText('there');
  await act(async () => {
    fireEvent.change(screen.getByRole('combobox', { name: 'folder' }), { target: { value: '/w' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'permission.label' }), { target: { value: 'default' } });
  });
  first.unmount();
  render(<NewChatForm projectId={1} onCreated={() => {}} />);
  expect(screen.getByRole('combobox', { name: 'folder' })).toHaveValue('/w');
  expect(screen.getByRole('combobox', { name: 'permission.label' })).toHaveValue('default');
  // Emptied: nothing of the draft is left.
  await writeText('');
  expect(localStorage.getItem('azito.transcript.draftChoices.new-1')).toBeNull();
  folders.current = LISTED;
});

it.each([
  ['empties a form that was not written in since', 'sent', ''],
  ['keeps what was written in it since', 'sent and more', 'sent and more'],
])('when another tab of the browser has sent the draft, %s', async (_what, inThisForm, left) => {
  localStorage.setItem('azito.transcript.draft.new-1', 'sent');
  render(<NewChatForm projectId={1} onCreated={() => {}} />);
  if (inThisForm !== 'sent') await writeText(inThisForm);
  localStorage.removeItem('azito.transcript.draft.new-1');
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'azito.transcript.draft.new-1', oldValue: 'sent', newValue: null }));
  });
  expect(textbox()).toHaveValue(left);
});

/** Answers of `POST /api/sessions`, given when told to; `asked` are the IDs it was asked with. */
function slowSessions() {
  const asked: string[] = [];
  const answers: (() => Promise<void>)[] = [];
  vi.stubGlobal('fetch', vi.fn((_url: string, options: RequestInit) => new Promise<Response>((resolve) => {
    asked.push((JSON.parse(options.body as string) as { requestId: string }).requestId);
    answers.push(() => act(async () => { resolve(new Response('{"id":5,"title":null}', { status: 201 })); }));
  })));
  return { asked, answers };
}
const press = () => act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'start' }).at(-1)!); });
/** As another tab of the browser emptying or sending the draft is seen here. */
const removedElsewhere = (key: string) => act(async () => {
  const name = `azito.transcript.draft.${key}`;
  const oldValue = localStorage.getItem(name) ?? 'go';
  localStorage.removeItem(name);
  localStorage.removeItem(`azito.transcript.newRequest.${key}`);
  window.dispatchEvent(new StorageEvent('storage', { key: name, oldValue, newValue: null }));
});

it('sends the first message under its ID although the draft was emptied in another tab meanwhile', async () => {
  const hub = slowSessions();
  const onCreated = vi.fn();
  render(<NewChatForm projectId={1} onCreated={onCreated} />);
  await writeText('go');
  await press();
  await removedElsewhere('new-1');
  await hub.answers[0]!();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(outgoingOf(5).map(({ id, text }) => [id, text])).toEqual([[hub.asked[0], 'go']]);
  expect(onCreated).toHaveBeenCalled();
});

it('says nothing wrong in the second of two tabs that send the same draft at once', async () => {
  const hub = slowSessions();
  const onCreated = vi.fn();
  localStorage.setItem('azito.transcript.draft.new-1', 'go');
  // Both are up before either sends, as two pages are.
  render(<><NewChatForm projectId={1} onCreated={onCreated} /><NewChatForm projectId={1} onCreated={onCreated} /></>);
  for (const button of screen.getAllByRole('button', { name: 'start' })) await act(async () => { fireEvent.click(button); });
  await hub.answers[0]!();
  await removedElsewhere('new-1');
  await hub.answers[1]!();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getAllByRole('textbox').map((box) => (box as HTMLTextAreaElement).value)).toEqual(['', '']);
  expect(onCreated).toHaveBeenCalledTimes(2);
  expect(hub.asked[1]).toBe(hub.asked[0]);
  expect(outgoingOf(5).map((message) => message.id)).toEqual([hub.asked[0]]);
});

it('keeps nothing of the request once a send that was asked for anew has succeeded', async () => {
  let answered = 0;
  vi.stubGlobal('fetch', vi.fn(async () => (answered++ === 0
    ? new Response('{"error":"archived","code":"request_archived"}', { status: 409 })
    : new Response('{"id":6,"title":null}', { status: 201 }))));
  render(<NewChatForm projectId={1} onCreated={() => {}} />);
  await writeText('go');
  await press();
  expect(localStorage.getItem('azito.transcript.newRequest.new-1')).toBeNull();
});

it('starts sending at once where a view of the conversation is out already', async () => {
  const post = vi.fn(async () => ({ accepted: true as const }));
  await connectOutbox(7, { post, refused: () => {} });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"id":7,"title":null}', { status: 201 })));
  render(<NewChatForm projectId={1} onCreated={() => {}} />);
  await writeText('go');
  await press();
  expect(post).toHaveBeenCalledTimes(1);
});
