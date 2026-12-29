// @vitest-environment jsdom
import { createRef } from 'react';
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import TranscriptLog, { NO_OLDER_ENTRIES, type TranscriptLogHandle, type TranscriptLogProps } from './TranscriptLog';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  const i18n = { language: 'en' };
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n }) };
});
const { drawn } = vi.hoisted(() => ({ drawn: vi.fn() }));
vi.mock('./styles/BubbleEntry', () => ({ default: () => { drawn(); return <p>entry</p>; } }));

it('does not draw the entries again when only what is below them changes', () => {
  const observe = class { observe() {} disconnect() {} };
  vi.stubGlobal('IntersectionObserver', observe);
  vi.stubGlobal('ResizeObserver', observe);
  const props: TranscriptLogProps = {
    ref: createRef<TranscriptLogHandle>(),
    entries: [{ uuid: 'a', type: 'user', timestamp: null, blocks: [{ kind: 'text', text: 'hi' }] }],
    loading: false, notFound: false, error: null, errorDescription: null, onRetry: () => {},
    older: NO_OLDER_ENTRIES, agentLabel: 'CLAUDE',
  };
  const view = render(<TranscriptLog {...props} footer="one" />);
  const before = drawn.mock.calls.length;
  view.rerender(<TranscriptLog {...props} footer="two" />);
  expect(screen.getByText('two')).toBeInTheDocument();
  expect(drawn).toHaveBeenCalledTimes(before);
  vi.unstubAllGlobals();
});
