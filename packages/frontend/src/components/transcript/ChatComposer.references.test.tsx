// @vitest-environment jsdom
// Naming another chat or window in the input: choosing it with `@`, the chips under the input and Backspace.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConversationDirectoryContext, type ConversationDirectory } from '../../hooks/useConversationDirectory';
import { findByNumber, type DirectoryEntry } from '../../lib/conversationDirectory';
import ChatComposer from './ChatComposer';
import { forgetDrafts } from './composerDraftStore';
import { ReferenceText } from './ReferenceText';
import { loadDraft, saveDraft } from './transcriptDrafts';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, options?: Record<string, unknown>) => (options ? `${key} ${Object.values(options).join(' ')}` : key);
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

afterEach(() => { cleanup(); forgetDrafts(); localStorage.clear(); });

const entry = (number: number, name: string): DirectoryEntry => ({
  kind: 'terminal', number, name, projectId: 1, projectName: 'stock', serverName: 'server-01', state: 'idle', windowId: number, tmuxTarget: 'main:1', recent: 0,
  item: { kind: 'window', id: number, title: name, projectId: 1, projectName: 'stock', fields: [name, `w-${number}`, String(number), 'stock'], identifiers: [`w-${number}`, String(number)], recent: 0, active: false },
});

function directory(entries: DirectoryEntry[] = [entry(41, 'api'), entry(42, 'api')], loaded = true): ConversationDirectory {
  return { entries, loaded, find: (number) => findByNumber(entries, number), open: vi.fn(), lookFor: vi.fn() };
}

const composer = (value: ConversationDirectory) => (
  <ConversationDirectoryContext.Provider value={value}>
    <ChatComposer draftKey="a" self={{ sessionId: 1 }} send={async () => null} upload={vi.fn()} contextHistory={[]} onSent={() => {}} />
  </ConversationDirectoryContext.Provider>
);
const box = () => screen.getByRole('combobox') as HTMLTextAreaElement;

describe('naming a chat or window', () => {
  it('replaces the word with the number of the one chosen, also between two of the same name', async () => {
    const user = userEvent.setup();
    render(composer(directory()));
    await user.type(box(), 'ask @api');
    expect(screen.getAllByRole('option')).toHaveLength(2);
    await user.keyboard('{Enter}');
    expect(box().value).toBe('ask @W-42 ');
    expect(screen.getByRole('list', { name: 'references.label' }).textContent).toContain('W-42api');
  });

  it('takes the whole number with one Backspace right behind it, and one letter elsewhere', async () => {
    const user = userEvent.setup();
    render(composer(directory()));
    await user.type(box(), '@W-41 and @W-42');
    await user.keyboard('{Backspace}');
    expect(box().value).toBe('@W-41 and ');
    await user.keyboard('{Backspace}');
    expect(box().value).toBe('@W-41 and');
  });

  it('deletes one letter while the IME converts', async () => {
    const user = userEvent.setup();
    render(composer(directory()));
    await user.type(box(), '@W-41');
    fireEvent.compositionStart(box());
    await user.keyboard('{Backspace}');
    expect(box().value).toBe('@W-4');
  });

  it('removes every mention of a number with its chip, and keeps the rest of the draft', async () => {
    const user = userEvent.setup();
    saveDraft('a', '@W-41 then @W-42, again @W-41 end');
    render(composer(directory()));
    await user.click(screen.getByRole('button', { name: 'references.remove W-41 api' }));
    expect(box().value).toBe('then @W-42, again end');
    expect(document.activeElement).toBe(box());
    expect(screen.queryByText('W-41')).toBeNull();
  });

  it('says a number names nothing only once the list is read, and asks for it again', () => {
    saveDraft('a', 'to @W-9');
    const unread = directory([], false);
    const view = render(composer(unread));
    expect(screen.queryByText('references.notFound')).toBeNull();
    const read = directory([]);
    view.rerender(composer(read));
    expect(screen.getByText('references.notFound')).toBeTruthy();
    expect(read.lookFor).toHaveBeenCalledWith(9);
  });

  it('keeps the text when a send is refused', async () => {
    const user = userEvent.setup();
    render(
      <ConversationDirectoryContext.Provider value={directory()}>
        <ChatComposer draftKey="a" self={{ sessionId: 1 }} send={async () => 'Not sent: W-9 was not found.'} upload={vi.fn()} contextHistory={[]} onSent={() => {}} />
      </ConversationDirectoryContext.Provider>,
    );
    await user.type(box(), 'to @W-9 ');
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect((await screen.findByRole('alert')).textContent).toContain('W-9');
    expect(box().value).toBe('to @W-9 ');
    expect(loadDraft('a')).toBe('to @W-9 ');
  });
});

describe('a sent message', () => {
  it('draws each reference as what it names and opens it, but not in code', () => {
    const value = directory();
    render(<ConversationDirectoryContext.Provider value={value}><p><ReferenceText text={'ask @W-41 about `@W-42` and @W-9'} /></p></ConversationDirectoryContext.Provider>);
    fireEvent.click(screen.getByRole('button'));
    expect(value.open).toHaveBeenCalledWith(value.entries[0]);
    expect(screen.getByRole('paragraph').textContent).toBe('ask @W-41api about `@W-42` and @W-9references.notFound');
  });
});
