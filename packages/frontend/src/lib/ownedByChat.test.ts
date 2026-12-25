// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { apiWithStatus } from '../api/client';
import { OWNED_BY_CHAT_EVENT } from './ownedByChat';

it('words a refusal for a conversation a chat holds, on whatever screen asked, and says which chat', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"raw","code":"conversation_owned_by_chat","sessionId":4}', { status: 409 })));
  const told = vi.fn();
  window.addEventListener(OWNED_BY_CHAT_EVENT, (event) => told((event as CustomEvent).detail));
  const { body } = await apiWithStatus<{ error: string }>('/windows/1/respawn', { method: 'POST' });
  expect(body.error).not.toBe('raw');
  expect(told).toHaveBeenCalledWith(4);
  vi.unstubAllGlobals();
});
