// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { apiWithStatus } from '../api/client';
import { CONVERSATION_HELD_EVENT } from './conversationHeld';

it('words a refusal for a held conversation, on whatever screen asked, and says who holds it', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"raw","code":"conversation_held","holder":"cli","sessionId":4}', { status: 409 })));
  const told = vi.fn();
  window.addEventListener(CONVERSATION_HELD_EVENT, (event) => told((event as CustomEvent).detail));
  const { body } = await apiWithStatus<{ error: string }>('/windows/1/respawn', { method: 'POST' });
  expect(body.error).not.toBe('raw');
  expect(told).toHaveBeenCalledWith({ sessionId: 4, holder: 'cli' });
  vi.unstubAllGlobals();
});
