// @vitest-environment jsdom
// What is being written stays: across a remount (StrictMode), another conversation, and leaving the page.
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ChatComposer from './ChatComposer';
import { forgetDrafts, giveBack } from './composerDraftStore';
import { loadDraft, saveAttachments, saveDraft, saveSentPaths } from './transcriptDrafts';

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
    act(() => giveBack('a', ['returned']));
    expect(box().value).toBe('returned\n\nmine');
  });
});

describe('the attachments of a draft', () => {
  const path = '/h/.azito/attachments/g2-s1/1700000000000_0123abcd_a.txt';
  const kept = { path, name: 'a.txt', size: 3, mediaType: 'application/octet-stream' };
  const recalled = '/h/.azito/attachments/g2-s1/1700000000000_0123abcd_old.txt';
  const withHistory = <ChatComposer draftKey="a" self={{ sessionId: 1 }} send={async () => null} upload={vi.fn()} contextHistory={[`before ${recalled}`]} onSent={() => {}} />;
  const names = () => screen.queryAllByRole('listitem').map((item) => item.querySelector('.reference-name')?.textContent);

  it('come back after a reload, and those of another conversation do not', () => {
    saveAttachments('a', [kept]);
    const view = render(composer('a'));
    expect(names()).toEqual(['a.txt']);
    view.rerender(composer('b'));
    expect(names()).toEqual([]);
    view.rerender(composer('a'));
    expect(names()).toEqual(['a.txt']);
  });

  it('reads a text backed up before there were attachments as the text', () => {
    localStorage.setItem('azito.transcript.draft.a', '["not", "a list of files"]');
    render(composer('a'));
    expect(box().value).toBe('["not", "a list of files"]');
    expect(names()).toEqual([]);
  });

  it("leaves another conversation's path of the history in the text", () => {
    const other = recalled.replace('g2-s1', 'g2-w7');
    render(<ChatComposer draftKey="a" self={{ sessionId: 1 }} send={async () => null} upload={vi.fn()} contextHistory={[`see ${other}`]} onSent={() => {}} />);
    fireEvent.keyDown(box(), { key: 'ArrowUp' });
    expect(box().value).toBe(`see ${other}`);
    expect(names()).toEqual([]);
  });

  it('keeps a path the person wrote in the text of a message given back', () => {
    saveSentPaths('a', [recalled]);
    render(composer('a'));
    const written = recalled.replace('g2-s1', 'g2-w7');
    act(() => giveBack('a', [`compare ${written} ${recalled}`]));
    expect(box().value).toBe(`compare ${written}`);
    expect(names()).toEqual(['old.txt']);
  });

  it('shows a backed up path of another form as failed, and does not send it', () => {
    saveAttachments('a', [{ ...kept, path: '/data/azito/attachments/g2-s1/1700000000000_0123abcd_a.txt' }]);
    render(composer('a'));
    expect(screen.getByRole('alert')).toHaveTextContent('promptBar.attach.failed');
    expect(screen.getByRole('button', { name: 'promptBar.sendWithShortcut' })).toBeDisabled();
  });

  it('come back with a message given back, in front of what was attached since', () => {
    saveAttachments('a', [kept]);
    saveSentPaths('a', [recalled]);
    render(composer('a'));
    act(() => giveBack('a', [`one ${recalled}`, 'two']));
    expect(box().value).toBe('one\n\ntwo');
    expect(names()).toEqual(['old.txt', 'a.txt']);
  });

  it('are recalled from the history as attachments, and leave with it', () => {
    render(withHistory);
    fireEvent.keyDown(box(), { key: 'ArrowUp' });
    expect(box().value).toBe('before');
    expect(names()).toEqual(['old.txt']);
    fireEvent.keyDown(box(), { key: 'ArrowDown' });
    expect(box().value).toBe('');
    expect(names()).toEqual([]);
  });

  it('are not replaced by the history when only files are attached', () => {
    saveAttachments('a', [kept]);
    render(withHistory);
    fireEvent.keyDown(box(), { key: 'ArrowUp' });
    expect(box().value).toBe('');
    expect(names()).toEqual(['a.txt']);
  });
});
