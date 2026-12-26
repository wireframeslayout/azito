// @vitest-environment jsdom
// A message written before the input was there (a new conversation's first) is sent once, as if from it.
import { StrictMode } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ChatComposer from './ChatComposer';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

afterEach(() => { cleanup(); localStorage.clear(); });

it('is sent once also where effects run twice, and comes back with the reason when it is refused', async () => {
  localStorage.setItem('azito.transcript.draft.session-1', 'hello');
  const submit = vi.fn(async () => ({ error: 'no room', restore: 'hello' }));
  await act(async () => {
    render(<StrictMode><ChatComposer draftKey="session-1" submit={submit} firstMessage="hello" upload={vi.fn()} commands={[]} contextHistory={[]} onSent={() => {}} /></StrictMode>);
  });
  expect(submit.mock.calls).toEqual([['hello']]);
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('hello');
  expect(screen.getByRole('alert').textContent).toBe('no room');
});
