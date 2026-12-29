// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { createRef, useState } from 'react';
import { afterEach, expect, it } from 'vitest';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import ChatSurface from './ChatSurface';
import type { TranscriptLogProps } from './TranscriptLog';

const log: TranscriptLogProps = {
  entries: [], loading: false, notFound: false, error: null,
  older: { loadingOlder: false, retryVersion: 0, hasOlder: () => false, inFlight: () => false, resetEmptyStreak: () => {}, load: async () => {} },
  agentLabel: '',
};

afterEach(cleanup);

it('keeps the composer DOM and its draft when the conversation identity changes', () => {
  const inputRef = createRef<HTMLInputElement>();
  function Composer() {
    const [text, setText] = useState('draft');
    return <input ref={inputRef} value={text} onChange={(event) => setText(event.target.value)} />;
  }
  const view = render(<HotkeyProvider><ChatSurface conversationKey="one" log={log} composer={<Composer />} /></HotkeyProvider>);
  const original = screen.getByRole('textbox');
  original.focus();
  view.rerender(<HotkeyProvider><ChatSurface conversationKey="two" log={log} composer={<Composer />} /></HotkeyProvider>);
  expect(screen.getByRole('textbox')).toBe(original);
  expect(original).toHaveValue('draft');
  expect(original).toHaveFocus();
});
