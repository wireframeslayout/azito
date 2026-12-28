import { fixture } from '../tasks/execution/runtime/fixtures/readFixture';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { asPaneHandle } from '@azito/shared';
import type { IMuxClient } from '../tmux/IMuxClient';
import type { ServerConfig } from '../servers/Server';
import { guardChatInput } from './chatInputGuard';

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
});
