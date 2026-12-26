// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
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
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../hooks/useAgentDefinitions', () => ({ useAgentDefinitions: () => ({ agents: [] }) }));

afterEach(() => { vi.unstubAllGlobals(); confirm.mockClear(); });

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
  expect(sent[2].body).toEqual({ projectId: 1, serverName: 'local', permissionMode: 'bypassPermissions' });
  expect(onCreated).toHaveBeenCalled();
});

it('sends what was written on the start screen as the first message, and remembers the settings', async () => {
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit) => {
    sent.push({ url, body: JSON.parse(options.body as string) });
    return url === '/api/sessions' ? new Response('{"id":5,"title":null}', { status: 201 }) : new Response('{"turn":{}}', { status: 202 });
  }));
  render(<NewChatForm projectId={1} onCreated={() => {}} onCancel={() => {}} />);
  fireEvent.change(screen.getByRole('textbox', { name: 'firstMessage' }), { target: { value: 'hello' } });
  await act(async () => { fireEvent.click(screen.getByRole('tab', { name: 'permission.default' })); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'start' })); });
  expect(sent[1]).toMatchObject({ url: '/api/sessions/5/turns', body: { text: 'hello' } });
  expect(JSON.parse(localStorage.getItem('azito:chat-defaults')!)).toMatchObject({ permissionMode: 'default' });
});

it('starts once however often start is pressed before the answer', async () => {
  localStorage.clear();
  const sent: string[] = [];
  let answer!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    sent.push(url);
    return url === '/api/sessions' ? new Promise<Response>((resolve) => { answer = resolve; }) : Promise.resolve(new Response('{"turn":{}}', { status: 202 }));
  }));
  render(<NewChatForm projectId={1} onCreated={() => {}} onCancel={() => {}} />);
  const box = screen.getByRole('textbox', { name: 'firstMessage' });
  fireEvent.change(box, { target: { value: 'hello' } });
  await act(async () => {
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
  });
  await act(async () => { answer(new Response('{"id":5,"title":null}', { status: 201 })); });
  expect(sent).toEqual(['/api/sessions', '/api/sessions/5/turns']);
});

it('does not send a first message it could not keep, and keeps it on the screen', async () => {
  localStorage.clear();
  const sent: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { sent.push(url); return new Response('{"id":5,"title":null}', { status: 201 }); }));
  const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  const created = vi.fn();
  render(<NewChatForm projectId={1} onCreated={created} onCancel={() => {}} />);
  const box = screen.getByRole('textbox', { name: 'firstMessage' });
  fireEvent.change(box, { target: { value: 'hello' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'start' })); });
  expect(sent).toEqual(['/api/sessions']);
  expect(created).not.toHaveBeenCalled();
  expect(box).toHaveValue('hello');
  expect(screen.getByRole('alert')).toHaveTextContent('errors.cannot_keep');
  full.mockRestore();
  // Pressed again with room: the same conversation, not another one.
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'start' })); });
  expect(sent).toEqual(['/api/sessions', '/api/sessions/5/turns']);
});

it('sends nothing when only the ID could be kept, not the text to go back to', async () => {
  const sent: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { sent.push(url); return new Response('{"id":6,"title":null}', { status: 201 }); }));
  const write = Storage.prototype.setItem;
  const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
    if (key.includes('draft')) throw new Error('quota');
    write.call(this, key, value);
  });
  const created = vi.fn();
  render(<NewChatForm projectId={1} onCreated={created} onCancel={() => {}} />);
  const box = screen.getByRole('textbox', { name: 'firstMessage' });
  fireEvent.change(box, { target: { value: 'hello' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'start' })); });
  full.mockRestore();
  expect(sent).toEqual(['/api/sessions']);
  expect(created).not.toHaveBeenCalled();
  expect(box).toHaveValue('hello');
  expect(localStorage.getItem('azito:chat-pending:6')).toBeNull();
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
