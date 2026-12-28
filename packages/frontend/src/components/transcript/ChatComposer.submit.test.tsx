// @vitest-environment jsdom
// The input of a conversation that shows what is on its way (`submit`): it is free at once, and takes back what was not sent.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Submitted } from '../../lib/chatOutbox';
import { HostedComposer as ChatComposer } from './testing/draftHosts';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

afterEach(() => { cleanup(); localStorage.clear(); });

function composer() {
  let answer!: (outcome: Submitted) => void;
  const submit = vi.fn(() => new Promise<Submitted>((resolve) => { answer = resolve; }));
  const view = render(<ChatComposer draftKey="session-1" submit={submit} upload={vi.fn()} contextHistory={[]} onSent={() => {}} />);
  const box = screen.getByRole('combobox') as HTMLTextAreaElement;
  const type = (value: string) => fireEvent.change(box, { target: { value } });
  const send = () => fireEvent.click(screen.getByRole('button', { name: 'promptBar.sendWithShortcut' }));
  return { view, box, type, send, submit, answer: (outcome: Submitted) => act(async () => answer(outcome)) };
}

describe('sending with what is on its way shown by the view', () => {
  it('empties the input at once, which can be written in and sent from before the answer', () => {
    const { box, type, send, submit } = composer();
    type('one');
    send();
    expect(box.value).toBe('');
    expect(box.disabled).toBe(false);
    type('two');
    send();
    expect(submit.mock.calls).toEqual([['one'], ['two']]);
  });

  it('puts a refused message back in front of what was written since, with the reason', async () => {
    const { box, type, send, answer } = composer();
    type('one');
    send();
    type('being written');
    await answer({ error: 'refused', restore: 'one' });
    expect(box.value).toBe('one\n\nbeing written');
    expect(screen.getByRole('alert').textContent).toBe('refused');
  });

  it('keeps it in the draft when the input is gone by then', async () => {
    const { view, type, send, answer } = composer();
    type('one');
    send();
    view.unmount();
    await answer({ error: 'refused', restore: 'one' });
    expect(localStorage.getItem('azito.transcript.draft.session-1')).toBe('one');
  });
});
