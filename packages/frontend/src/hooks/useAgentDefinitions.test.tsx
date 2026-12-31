// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useAgentDefinitions } from './useAgentDefinitions';

afterEach(() => vi.unstubAllGlobals());

it('takes a refusal returned as a body for a failure, not for the list', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"boom"}', { status: 500 })));
  const { result } = renderHook(() => useAgentDefinitions('worker'));
  await waitFor(() => expect(result.current.error).toBe('boom'));
  expect(result.current.agents).toEqual([]);
});
