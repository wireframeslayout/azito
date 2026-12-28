// @vitest-environment jsdom
// What is being written stays: across a remount (StrictMode), another conversation, and leaving the page.
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ChatComposer from './ChatComposer';
import { forgetDrafts, giveBack } from './composerDraftStore';
import { loadDraft, saveDraft } from './transcriptDrafts';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

afterEach(() => { cleanup(); forgetDrafts(); localStorage.clear(); vi.useRealTimers(); });

const composer = (draftKey: string) => <ChatComposer draftKey={draftKey} send={async () => null} upload={vi.fn()} contextHistory={[]} onSent={() => {}} />;
const box = () => screen.getByRole('combobox') as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });

describe('the draft of a conversation', () => {
  it('is restored, and kept, where effects run twice', () => {
    saveDraft('a', 'half written');
    render(<StrictMode>{composer('a')}</StrictMode>);
    expect(box().value).toBe('half written');
    expect(loadDraft('a')).toBe('half written');
    expect(screen.getByText('promptBar.draftRestored')).toBeTruthy();
  });

  it('stays with its conversation when the input moves to another', () => {
    saveDraft('b', 'of b');
    const view = render(<StrictMode>{composer('a')}</StrictMode>);
    type('of a');
    view.rerender(<StrictMode>{composer('b')}</StrictMode>);
    expect(box().value).toBe('of b');
    expect(loadDraft('a')).toBe('of a');
    view.rerender(<StrictMode>{composer('c')}</StrictMode>);
    expect(box().value).toBe('');
    expect(loadDraft('b')).toBe('of b');
  });

  it.each([
    ['the page is left', () => window.dispatchEvent(new Event('pagehide'))],
    ['the page is hidden', () => {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
    }],
  ])('is written at once when %s, however recent the typing', (_name, leave) => {
    vi.useFakeTimers();
    render(composer('a'));
    type('just typed');
    expect(loadDraft('a')).toBe('');
    leave();
    expect(loadDraft('a')).toBe('just typed');
    vi.restoreAllMocks();
  });

  it('takes a change made from outside into the input that is there', () => {
    render(composer('a'));
    type('mine');
    act(() => giveBack('a', 'returned'));
    expect(box().value).toBe('returned\n\nmine');
  });
});
