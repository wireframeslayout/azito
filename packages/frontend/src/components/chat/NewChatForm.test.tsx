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
vi.mock('./useStartFolders', () => ({
  useStartFolders: () => ({ loading: false, servers: [{ serverName: 'local' }], serverName: 'local', folders: [{ cwd: '/p', branch: 'main', isProjectFolder: true }] }),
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
