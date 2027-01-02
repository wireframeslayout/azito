// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import RequestCards from './RequestCards';
import { ShownCardsContext } from './shownCards';
import type { SessionRequest } from '../sessionTypes';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

let sent: { url: string; body: unknown }[];
let status: number;
beforeEach(() => {
  sent = [];
  status = 200;
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit) => {
    sent.push({ url, body: JSON.parse(options.body as string) });
    return new Response(status === 200 ? '{"request":{}}' : '{"error":"taken","code":"already_answered"}', { status });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const request = (over: Partial<SessionRequest>): SessionRequest => ({ id: 3, turnId: 1, kind: 'permission', tool: 'Bash', input: { command: 'rm -r build', dangerouslyDisableSandbox: true }, state: 'open', reason: null, canAllowForSession: true, sessionAllowance: [{ type: 'accept_edits' }], createdAt: '', answeredAt: null, ...over });
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const cards = (r: SessionRequest, turnId = 1, running = true) => <RequestCards sessionId={7} requests={[r]} latestTurnId={turnId} running={running} onScreen onSettled={() => {}} />;

it('shows all of what a permission request would do, and sends the chosen scope', async () => {
  render(cards(request({})));
  expect(screen.getByText('rm -r build')).toBeInTheDocument();
  expect(screen.getByText(/dangerouslyDisableSandbox/)).toBeInTheDocument();
  await press('request.allowSession');
  expect(sent).toEqual([{ url: '/api/sessions/7/requests/3/answer', body: { action: 'allow', scope: 'session' } }]);
  expect(screen.getByText('request.sent')).toBeInTheDocument();
});

it('answers several questions in order, with one’s own words', async () => {
  render(cards(request({ kind: 'question', tool: 'AskUserQuestion', input: { questions: [
    { question: 'Which?', header: 'A', multiSelect: false, options: [{ label: 'x' }, { label: 'y', preview: 'PREVIEW' }] },
    { question: 'Also?', header: 'B', multiSelect: true, options: [{ label: 'p' }, { label: 'q' }] },
  ] } })));
  fireEvent.click(screen.getByRole('radio', { name: 'y' }));
  expect(screen.getByText('PREVIEW')).toBeInTheDocument();
  await press('request.send');
  expect(sent).toEqual([]);
  fireEvent.click(screen.getByRole('checkbox', { name: 'q' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'p' }));
  fireEvent.change(screen.getAllByRole('textbox')[1], { target: { value: ' and r ' } });
  await press('request.send');
  expect(sent[0].body).toEqual({ action: 'answer', answers: [{ selected: ['y'] }, { selected: ['p', 'q'], text: 'and r' }] });
});

it('says when another screen answered first, and what became of a request that closed here', async () => {
  status = 409;
  const view = render(cards(request({})));
  await press('request.allowOnce');
  expect(screen.getByText('request.elsewhere')).toBeInTheDocument();
  view.rerender(cards(request({ state: 'expired', reason: 'runner_lost', input: null })));
  expect(screen.getByText('request.expired.runner_lost')).toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});

it('does not bring up requests that were closed before the screen was opened', () => {
  const { container } = render(cards(request({ state: 'delivered', input: null })));
  expect(container).toBeEmptyDOMElement();
});

it('takes a closed request off the screen once a later message is the one being dealt with', () => {
  const view = render(cards(request({})));
  view.rerender(cards(request({ state: 'delivered', input: null })));
  expect(screen.getByText('request.elsewhere')).toBeInTheDocument();
  view.rerender(cards(request({ state: 'delivered', input: null }), 2));
  expect(view.container).toBeEmptyDOMElement();
});

it('looks as after loading the screen again once the message that asked has been dealt with', async () => {
  const view = render(cards(request({})));
  await press('request.allowOnce');
  view.rerender(cards(request({ state: 'delivered', input: null })));
  expect(screen.getByText('request.delivered')).toBeInTheDocument();
  view.rerender(cards(request({ state: 'delivered', input: null }), 1, false));
  const reloaded = render(cards(request({ state: 'delivered', input: null }), 1, false));
  expect(view.container.innerHTML).toBe(reloaded.container.innerHTML);
});

it.each(['delivery_unknown', 'runner_lost'])('keeps the card of an answer that did not arrive for certain (%s)', (reason) => {
  const view = render(cards(request({})));
  view.rerender(cards(request({ state: 'expired', reason, input: null }), 1, false));
  expect(screen.getByText(`request.expired.${reason}`)).toBeInTheDocument();
});

it('shows every field of a tool input under its name, beside the parts it lays out', () => {
  render(cards(request({ tool: 'MultiEdit', input: { file_path: '/a', edits: [{ old_string: 'x', new_string: 'y', replace_all: true, path: '/other' }], extra: 1 } })));
  const shown = screen.getByRole('region').textContent!;
  for (const part of ['file_path', '/a', 'replace_all', 'true', '/other', 'extra']) expect(shown).toContain(part);
});

it('shows the whole input where it does not know the tool or the form', () => {
  render(cards(request({ tool: 'mcp__x__send', input: { file_path: '/a', content: 'body', to: 'someone' } })));
  expect(screen.getByRole('region').querySelector('pre')!.textContent).toBe(JSON.stringify({ file_path: '/a', content: 'body', to: 'someone' }, null, 2));
});

it('shows invisible and direction-changing characters as their code, not as themselves', () => {
  render(cards(request({ input: { command: 'rm \u202eexe.txt\u200b\u00a0x' } })));
  const shown = screen.getByRole('region').textContent!;
  for (const code of ['U+202E', 'U+200B', 'U+00A0']) expect(shown).toContain(code);
  expect(shown).not.toMatch(/[\u202e\u200b\u00a0]/);
});

it('shows a line break or a tab as its code where the text stands on one line, and keeps the lines of a command', () => {
  render(cards(request({ tool: 'Write', input: { file_path: '/p/a\nb\tc', content: 'one\ntwo' } })));
  const region = screen.getByRole('region');
  expect(region.querySelector('.chat-request-path')!.textContent).toBe('/p/aU+000AbU+0009c');
  expect(region.querySelector('pre')!.textContent).toBe('+ one\n+ two\n');
});

it('offers "for this chat" only with what it would allow written beside it', async () => {
  const view = render(cards(request({ sessionAllowance: [{ type: 'rule', tool: 'Bash', content: 'npm test:*' }, { type: 'directory', path: '/w' }] })));
  expect(screen.getByRole('button', { name: 'request.allowSession' })).toHaveAccessibleDescription(/request\.allowance\.prefix.*request\.allowance\.directory/);
  view.unmount();
  render(cards(request({ canAllowForSession: true, sessionAllowance: null })));
  expect(screen.queryByRole('button', { name: 'request.allowSession' })).not.toBeInTheDocument();
});

it('shares what is chosen and being sent between two views of one conversation', async () => {
  let answer: (response: Response) => void = () => {};
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })));
  const question = request({ kind: 'question', tool: 'AskUserQuestion', input: { questions: [{ question: 'Which?', header: 'A', multiSelect: false, options: [{ label: 'x' }, { label: 'y' }] }] } });
  render(<><div data-testid="left">{cards(question)}</div><div data-testid="right">{cards(question)}</div></>);
  const left = within(screen.getByTestId('left'));
  const right = within(screen.getByTestId('right'));
  fireEvent.click(left.getByRole('radio', { name: 'y' }));
  expect(right.getByRole('radio', { name: 'y' })).toBeChecked();
  fireEvent.change(right.getByRole('textbox'), { target: { value: 'own' } });
  expect(left.getByRole('textbox')).toHaveValue('own');
  await act(async () => { fireEvent.click(left.getByRole('button', { name: 'request.send' })); });
  expect(right.getByText('request.sending')).toBeInTheDocument();
  expect(right.queryByRole('button', { name: 'request.send' })).not.toBeInTheDocument();
  await act(async () => { answer(new Response('{"request":{}}', { status: 200 })); });
  expect(right.getByText('request.sent')).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('tells what holds the conversation which cards it draws, while the conversation is seen', () => {
  const withdrawn = vi.fn();
  const report = vi.fn(() => withdrawn);
  const drawn = (onScreen: boolean, running = true) => (
    <ShownCardsContext.Provider value={report}>
      <RequestCards sessionId={7} requests={[request({})]} latestTurnId={1} running={running} onScreen={onScreen} onSettled={() => {}} />
    </ShownCardsContext.Provider>
  );
  const view = render(drawn(false));
  expect(report).not.toHaveBeenCalled();
  view.rerender(drawn(true));
  expect(report).toHaveBeenCalledWith([3]);
  view.rerender(drawn(false));
  expect(withdrawn).toHaveBeenCalled();
});
