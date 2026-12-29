import { fixture } from '../tasks/execution/runtime/fixtures/readFixture';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { asPaneHandle } from '@azito/shared';
import type { IMuxClient } from '../tmux/IMuxClient';
import type { ServerConfig } from '../servers/Server';
import { guardChatInput } from './chatInputGuard';
import { isCodexComposer } from './codexComposerFooter';

const server = {} as ServerConfig;
const pane = asPaneHandle('%1');
const ready = '──────────────\n❯\n──────────────\nbypass permissions on';
function driver(command: string | null, screen: string, code = 0): IMuxClient {
  return { paneCommandByHandle: vi.fn().mockResolvedValue(command), captureScreen: vi.fn().mockResolvedValue({ stdout: screen, stderr: '', code }) } as unknown as IMuxClient;
}
describe('guardChatInput', () => {
  it('reports a queued message as not ready', async () => {
    const screen = ready.replace('❯', '❯ Press up to edit queued messages');
    expect(await guardChatInput(driver('node', screen), server, pane, 'claude', 'hello', null)).toMatchObject({ code: 'not_ready' });
  });
  it('sends over the captured retry notice, and refuses the same words typed by a person', async () => {
    expect(await guardChatInput(driver('node', fixture('claude-2.1.358-linux-api-error.ansi')), server, pane, 'claude', 'hello', null)).toBeNull();
    expect(await guardChatInput(driver('node', fixture('claude-2.1.358-linux-api-error-typed.ansi')), server, pane, 'claude', 'hello', null)).toMatchObject({ code: 'input_not_empty' });
  });
  it('currently rejects the captured Claude suggestion', async () => {
    const screen = fixture('claude-2.1.319-tmux-ghost.ansi');
    expect(await guardChatInput(driver('node', screen), server, pane, 'claude', 'hello', null)).toMatchObject({ code: 'input_not_empty' });
  });
  it('currently rejects a synthetic suggestion rendered as text in the Claude input', async () => {
    // Synthetic text-only screen: this reproduces the old classification, not an observed ghost's attributes.
    const screen = ready.replace('❯', '❯ suggested next message');
    expect(await guardChatInput(driver('node', screen), server, pane, 'claude', 'hello', null)).toMatchObject({ code: 'input_not_empty' });
  });
  it('accepts an empty Claude input', async () => {
    expect(await guardChatInput(driver('node', ready), server, pane, 'claude', 'hello', null)).toBeNull();
  });
  it('rejects Claude placeholder text, which may instead be a draft', async () => {
    expect(await guardChatInput(driver('node', ready.replace('❯', '❯ Try "hello"')), server, pane, 'claude', 'hello', null)).toMatchObject({ code: 'input_not_empty' });
  });
  it('accepts the captured named input and rejects a modified draft', async () => {
    const screen = fixture('claude-2.1.317-named-empty.txt');
    expect(await guardChatInput(driver('node', screen), server, pane, 'claude', 'hello', null)).toBeNull();
    expect(await guardChatInput(driver('node', screen.replace('❯ \n', '❯ draft\n')), server, pane, 'claude', 'hello', null)).toMatchObject({ code: 'input_not_empty' });
  });
  it('accepts an empty Codex input', async () => {
    const screen = '› Ask Codex to do anything\n\n? for shortcuts';
    expect(await guardChatInput(driver('codex', screen), server, pane, 'codex', 'hello', null)).toBeNull();
  });
  it('rejects a Codex draft that starts with the placeholder text', async () => {
    const screen = '› Ask Codex to do anything else\n\n? for shortcuts';
    expect(await guardChatInput(driver('codex', screen), server, pane, 'codex', 'hello', null)).toMatchObject({ code: 'input_not_empty' });
  });
  it('rejects a wrapped Codex draft that extends the placeholder text', async () => {
    const screen = '› Ask Codex to do anything\n  else\n\n? for shortcuts';
    expect(await guardChatInput(driver('codex', screen), server, pane, 'codex', 'hello', null)).toMatchObject({ code: 'input_not_empty' });
  });
  it('accepts a tab', async () => {
    expect(await guardChatInput(driver('node', ready), server, pane, 'claude', 'a\tb', null)).toBeNull();
  });
  it.each([
    ['shell', driver('bash', ready), 'claude', 'hello', 'worker_exited_to_shell'],
    ['dialog', driver('node', 'Do you trust this folder?'), 'claude', 'hello', 'trust_dialog'],
    ['codex update', driver('codex', 'Update available Update now Skip until next version'), 'codex', 'hello', 'codex_update_prompt'],
    ['codex trust', driver('codex', 'Trust this folder? Trust and continue Quit'), 'codex', 'hello', 'codex_trust_prompt'],
    ['bypass', driver('node', 'WARNING: Claude Code running in Bypass Permissions mode Yes, I accept No, exit'), 'claude', 'hello', 'bypass_permissions_dialog'],
    ['capture failure', driver('node', ready, 1), 'claude', 'hello', 'screen_unavailable'],
    ['unknown worker', driver('node', ready), 'generic', 'hello', 'unsupported_worker'],
    ['not ready', driver('node', 'loading'), 'claude', 'hello', 'not_ready'],
    ['draft', driver('node', ready.replace('❯', '❯ draft')), 'claude', 'hello', 'input_not_empty'],
    ['escape', driver('node', ready), 'claude', 'hello\x1b[201~', 'invalid_control_character'],
  ])('rejects %s', async (_name, mux, kind, text, code) => {
    expect(await guardChatInput(mux, server, pane, kind, text, null)).toMatchObject({ code });
  });
  it('propagates capture errors', async () => {
    const mux = driver('node', ready);
    vi.mocked(mux.captureScreen).mockRejectedValue(new Error('capture failed'));
    await expect(guardChatInput(mux, server, pane, 'claude', 'hello', null)).rejects.toThrow('capture failed');
  });

});

const fingerprintOf = (text: string): string => createHash('sha256').update(text).digest('hex');
const claudeInput = (text: string): string => ready.replace('❯', `❯ ${text}`);
const guard = (mux: IMuxClient, kind: string, overInput: string | null, text = 'hello') => guardChatInput(mux, server, pane, kind, text, overInput);

describe('guardChatInput over the input the person saw', () => {
  it.each([
    ['the captured Claude suggestion', 'claude', fixture('claude-2.1.319-tmux-ghost.ansi'), 'give another tip'],
    ['a Claude draft', 'claude', claudeInput('draft'), 'draft'],
    ['the Claude Try hint', 'claude', claudeInput('Try "fix lint errors"'), 'Try "fix lint errors"'],
    ['a Codex draft', 'codex', fixture('codex-0.163-linux-working-draft.txt'), 'second message draft'],
  ])('passes %s with its fingerprint, and refuses it with another one', async (_name, kind, screen, seen) => {
    const mux = driver('node', screen);
    expect(await guard(mux, kind, fingerprintOf(seen))).toBeNull();
    for (const overInput of [fingerprintOf('something else'), null]) {
      expect(await guard(mux, kind, overInput)).toMatchObject({ code: 'input_not_empty', input: { text: seen, truncated: false, fingerprint: fingerprintOf(seen) } });
    }
  });

  it('passes an input that has become empty', async () => {
    expect(await guard(driver('node', ready), 'claude', fingerprintOf('draft'))).toBeNull();
  });

  it.each([
    ['a control character', driver('node', claudeInput('draft')), 'claude', 'a\x1b', 'invalid_control_character'],
    ['an unknown pane process', driver(null, claudeInput('draft')), 'claude', 'hello', 'pane_unavailable'],
    ['a shell', driver('bash', claudeInput('draft')), 'claude', 'hello', 'worker_exited_to_shell'],
    ['an unknown worker', driver('node', claudeInput('draft')), 'generic', 'hello', 'unsupported_worker'],
    ['an unreadable screen', driver('node', claudeInput('draft'), 1), 'claude', 'hello', 'screen_unavailable'],
    ['a dialog', driver('node', 'Do you trust this folder?\n❯ draft'), 'claude', 'hello', 'trust_dialog'],
    ['a screen that waits for no input', driver('node', '──────────────\n❯ draft\n──────────────'), 'claude', 'hello', 'not_ready'],
    ['a queued message', driver('node', claudeInput('Press up to edit queued messages')), 'claude', 'hello', 'not_ready'],
  ])('refuses %s even with the matching fingerprint', async (_name, mux, kind, text, code) => {
    for (const seen of ['draft', 'Press up to edit queued messages']) {
      const rejection = await guard(mux, kind, fingerprintOf(seen), text);
      expect(rejection).toMatchObject({ code });
      expect(rejection).not.toHaveProperty('input');
    }
  });

  it.each([
    ['unknown', 'claude', 'bypass permissions on (shift+tab to cycle)'],
    ['disabled', 'codex', '› Input disabled for this session\n\n? for shortcuts'],
  ])('reports an %s input as unreadable, without the text', async (_name, kind, screen) => {
    const rejection = await guard(driver('node', screen), kind, fingerprintOf('Input disabled for this session'));
    expect(rejection).toMatchObject({ code: 'input_unreadable' });
    expect(rejection).not.toHaveProperty('input');
  });

  it('shows the first 200 characters, counted without splitting an emoji', async () => {
    const whole = `${'a'.repeat(199)}😀`;
    expect((await guard(driver('node', claudeInput(whole)), 'claude', null))?.input).toMatchObject({ text: whole, truncated: false });
    expect((await guard(driver('node', claudeInput(`${whole}b`)), 'claude', null))?.input).toMatchObject({ text: whole, truncated: true });
  });

  it('tells apart inputs that differ only past the shown part', async () => {
    const head = 'a'.repeat(200);
    const rejection = await guard(driver('node', claudeInput(`${head}y`)), 'claude', fingerprintOf(`${head}x`));
    expect(rejection).toMatchObject({ code: 'input_not_empty', input: { text: head, fingerprint: fingerprintOf(`${head}y`) } });
  });

  it.each(['model', 'permissions', 'approve'])('never types into the Codex %s screen, whatever the history above it shows', async (name) => {
    const screen = fixture(`codex-0.164-linux-${name}.ansi`);
    // The text the input box reading would take without the picker guard: the choice under the cursor and the rows that follow it.
    const lines = screen.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').split('\n');
    const rows = lines.slice(lines.map((line) => line.startsWith('›')).lastIndexOf(true));
    const choices = rows.slice(0, rows.findIndex((line) => line.trim() === '')).map((line, i) => (i === 0 ? line.replace(/^›\s?/, '') : line).trim()).join('');
    for (const [shown, code] of [[screen, 'not_ready'], [`? for shortcuts\n${screen}`, 'input_unreadable']]) {
      const rejection = await guard(driver('codex', shown), 'codex', fingerprintOf(choices));
      expect(rejection).toMatchObject({ code });
      expect(rejection).not.toHaveProperty('input');
    }
  });

  // Synthetic screens: the rows and hints of codex 0.164.0's menus, cut to the lines that matter.
  const menu = (choice: string, ...tail: string[]): string => [`  Menu`, '', `› ${choice}`, '  2. Other', '', ...tail].join('\n');
  it.each([
    ['the second step of /model', menu('1. High', '  enter default · s session · esc back')],
    ['/skills', menu('[x] deploy', '  space/enter toggle · esc close')],
    ['a list to open', menu('List skills', '  enter open · esc back')],
    ['a screen to continue', menu('Continue', '  enter continue · esc back')],
    ['an unnumbered choice', menu('Reset all memories', '  enter select · esc back')],
    ['a question to the person', menu('1. Yes', '  tab to add notes | enter to submit answer | esc to interrupt')],
    ['rebound keys', menu('1. High', '  f3 select · f2 back')],
    ['a policy stop', menu('Continue in a new chat', '  Chat stopped as a precaution (misalignment_policy_violation)')],
    ['a paused chat', menu('Wait', '  Chat paused as a precaution')],
    ['the daemon recovery menu', menu('Restart the daemon', '  daemon_recovery_menu')],
    ['the notification test of /config', menu('Test notification     Send in 5s', '  left/right group · / search · enter test · esc clear search/close')],
    ['a sub-agent that takes no input', '› Viewing sub-agent — direct input is disabled\n\n  GPT-6.1-Sol default · ~/repo'],
    ['hints right under the choice', '› Menu item\n  enter select\n\n  GPT-6.1-Sol default · ~/repo'],
    ['hints behind a folder', menu('Pick', '  yesterday · ~/work/app   enter resume')],
    ['a picker that lists folders', menu('yesterday · ~/work/app', '  enter resume · esc back')],
  ])('refuses %s under a leftover footer, even with the matching fingerprint', async (_name, screen) => {
    const [, after] = screen.split('› ');
    const read = after.split('\n\n')[0].split('\n').map((line) => line.trim()).join('');
    for (const leftover of ['? for shortcuts', '• Working (3s • esc to interrupt)']) {
      const rejection = await guard(driver('codex', `${leftover}\n${screen}`), 'codex', fingerprintOf(read));
      expect(rejection).toMatchObject({ code: 'input_unreadable' });
      expect(rejection).not.toHaveProperty('input');
    }
  });

  const composer = (draft: string, ...footer: string[]): string => [`• esc to interrupt`, '', `› ${draft}`, '', ...footer].join('\n');
  it.each([
    ['the model line', 'please check the logs', composer('please check the logs', '  GPT-6.1-Sol default · ~\\repo')],
    ['a model whose name ends in a version', 'continue', composer('continue', '  GPT-5.5 default · ~/repo')],
    ['a narrow footer', 'open the pull request', composer('open the pull request', '  tab to queue          98% context left')],
    ['a scrolled history', 'close the issue', composer('close the issue', '  esc latest            ⚠ 1 warning · f2 to view')],
    ['new activity below', 'select the branch', composer('select the branch', '  New activity · esc latest')],
    ['a pane of 40 columns', 'run the tests and then tell me the result', composer('run the tests and then tell me the\n  result', '  gpt-6 high · /tmp/claud…')],
    ['a wrapped row that names a key', 'add thea search box and a default value', composer('add the\n  a search box and a default value', '  GPT-6.1-Sol default · ~/repo')],
    ['a folder that reads like a hint', 'go on', composer('go on', '  GPT-6.1-Sol default · ~/work/f1 open/x select')],
    ['a shared folder', 'go on', composer('go on', '  GPT-6.1-Sol default · \\\\srv\\share')],
  ])('passes a draft above %s with its fingerprint', async (_name, seen, screen) => {
    const read = seen === 'run the tests and then tell me the result' ? 'run the tests and then tell me theresult' : seen;
    expect(await guard(driver('codex', screen), 'codex', fingerprintOf(read))).toBeNull();
    expect(await guard(driver('codex', screen), 'codex', null)).toMatchObject({ code: 'input_not_empty', input: { text: read } });
  });

  it.each([
    'codex-0.163-linux-working-draft.txt', 'codex-0.163-linux-working-typed-line.txt', 'codex-0.164-win-draft.txt', 'codex-0.164-win-pending.txt',
  ])('offers to send over the captured draft %s, and does', async (name) => {
    const screen = fixture(name);
    expect(isCodexComposer(screen)).toBe(true);
    const refused = await guard(driver('codex', screen), 'codex', null);
    expect(refused).toMatchObject({ code: 'input_not_empty' });
    expect(await guard(driver('codex', screen), 'codex', refused!.input!.fingerprint)).toBeNull();
  });

  it('does not ask about the footer for an empty input', async () => {
    const screen = '• esc to interrupt\n\n› Ask Codex to do anything\n\n  enter select · esc back';
    expect(await guard(driver('codex', screen), 'codex', null)).toBeNull();
  });
});
