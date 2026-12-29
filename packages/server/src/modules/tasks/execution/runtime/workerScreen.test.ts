import { describe, it, expect } from 'vitest';
import { fixture } from './fixtures/readFixture';
import { blockingWorkerDialog, hasUserMessageAbove, detectWorkerDialog, inputHoldsLine, isWorkerBusy, isWorkerScreenReady, readInputBox, screenAboveInput, showsTurnEnd, tuiAgentKindOfWorkerType } from './workerScreen';

it('records indistinguishable Claude suggestion and same-text draft at the start cursor', () => {
  const suggestion = fixture('claude-2.1.319-tmux-ghost.ansi');
  const draft = fixture('claude-2.1.319-tmux-same-draft-start.ansi');
  expect(suggestion).toBe(draft);
  expect(suggestion).toContain('❯ \x1b[7mg\x1b[0mive another tip');
  expect(readInputBox('claude', suggestion)).toEqual({ state: 'filled', text: 'give another tip' });
});

describe('Claude retry notice', () => {
  const NOTICE = 'Send a message to try again';
  const real = fixture('claude-2.1.358-linux-api-error.ansi');
  const rule = '─'.repeat(80);
  const status = '  user@host | …/project | …\n  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← 2 agents';
  const plain = (above: string, input = `❯ ${NOTICE}`): string => `${above}\n${rule}\n${input}\n${rule}\n${status}\n`;
  const error = '∷ API Error: Connection refused — a firewall or proxy may be blocking it\n  (ECONNREFUSED)';
  const hint = '                                        new task? /clear to save 108.8k tokens';
  const ambiguous = { state: 'ambiguous', text: NOTICE };

  it('reads the dim notice of the captured screen as an empty input', () => {
    expect(readInputBox('claude', real)).toEqual({ state: 'empty' });
  });
  it('reads the same words typed by a person as a draft, also right after the failure', () => {
    expect(readInputBox('claude', fixture('claude-2.1.358-linux-api-error-typed.ansi'))).toEqual({ state: 'filled', text: NOTICE });
  });
  it('allows the cursor on the first cell of the notice only', () => {
    const notice = `\x1b[2m${NOTICE}\x1b[0m`;
    expect(readInputBox('claude', real.replace(notice, `\x1b[7mS\x1b[0;2m${NOTICE.slice(1)}\x1b[0m`))).toEqual({ state: 'empty' });
    expect(readInputBox('claude', real.replace(notice, `\x1b[7mS\x1b[0m${NOTICE.slice(1)}`))).toEqual({ state: 'filled', text: NOTICE });
  });
  it('reads a capture without attributes as empty right after a failed request', () => {
    expect(readInputBox('claude', plain(`${error}\n${hint}\n\n                    ◐ medium · /effort`))).toEqual({ state: 'empty' });
  });
  it('cannot tell without attributes when the conversation does not end in a failed request', () => {
    expect(readInputBox('claude', plain(''))).toEqual(ambiguous);
    expect(readInputBox('claude', plain(`${error}\n\n● Done.`))).toEqual(ambiguous);
    expect(readInputBox('claude', plain('❯ API Error: what does it mean?'))).toEqual(ambiguous);
    expect(readInputBox('claude', plain('● The log says\n  API Error: Connection refused'))).toEqual(ambiguous);
  });
  it('reads the notice in the 2.0.x frame', () => {
    const frame = (input: string): string => `${error}\n╭${'─'.repeat(40)}╮\n│ > ${input} │\n╰${'─'.repeat(40)}╯\n  bypass permissions on`;
    expect(readInputBox('claude', frame(NOTICE))).toEqual({ state: 'empty' });
    expect(readInputBox('claude', frame(`\x1b[2m${NOTICE}\x1b[0m`))).toEqual({ state: 'empty' });
    expect(readInputBox('claude', frame(`\x1b[39m${NOTICE}`))).toEqual({ state: 'filled', text: NOTICE });
  });
  it('leaves other words and a longer input as they were', () => {
    expect(readInputBox('claude', plain(error, `❯ ${NOTICE} later`))).toEqual({ state: 'filled', text: `${NOTICE} later` });
    expect(readInputBox('claude', plain(error, `❯ ${NOTICE}\n  `))).toEqual({ state: 'filled', text: NOTICE });
    expect(readInputBox('claude', plain(error, '❯ Try "hello"'))).toEqual({ state: 'ambiguous', text: 'Try "hello"' });
  });
});

describe('what Claude Code suggests as the next message', () => {
  const real = fixture('claude-2.1.358-linux-suggestion.ansi');
  const suggestion = '\x1b[2mその提案で直して\x1b[0m';
  const typed = (text: string): string => {
    expect(real).toContain(suggestion);
    return real.replace(suggestion, text);
  };

  it('reads the dim suggestion of the captured screen as an empty input, also with the cursor over it or in two rows', () => {
    expect(readInputBox('claude', real)).toEqual({ state: 'empty' });
    expect(readInputBox('claude', typed('\x1b[7mそ\x1b[0;2mの提案で直して\x1b[0m'))).toEqual({ state: 'empty' });
    expect(readInputBox('claude', typed('\x1b[2mその提案で\n  直して\x1b[0m'))).toEqual({ state: 'empty' });
  });
  it('reads what a person typed as a draft, whatever follows it dim', () => {
    expect(readInputBox('claude', typed('その提案で直して'))).toEqual({ state: 'filled', text: 'その提案で直して' });
    expect(readInputBox('claude', typed('/model \x1b[2m[model]\x1b[0m'))).toEqual({ state: 'filled', text: '/model [model]' });
    expect(readInputBox('claude', typed('\x1b[2mその提案で\x1b[0m\n  直して'))).toMatchObject({ state: 'filled' });
    expect(readInputBox('claude', typed('\x1b[7mあ\x1b[0m'))).toEqual({ state: 'filled', text: 'あ' });
  });
  it.each(['Press up to edit queued messages', 'Press up\n  to edit queued messages', 'Taking your message back…', 'Message @reviewer…',
    'Press Enter to edit the selected message, Esc to cancel'])('does not read the hint %j as an empty input', (hint) => {
    expect(readInputBox('claude', typed(`\x1b[2m${hint}\x1b[0m`))).toMatchObject({ state: 'ambiguous' });
  });
  it.each(['listening…', 'listening… · tap to send', '● REC · tap to send', '⏺ REC · tap to send', 'Transcribing…', 'processing…', 'Pasting…', 'Press Ctrl-C again to exit', 'ctrl+d again to exit'])('keeps what is being said to the voice input (%s below it)', (mark) => {
    const said = real.replace('⏵⏵', `${mark} ⏵⏵`);
    expect(said).toContain(mark);
    expect(readInputBox('claude', said)).toEqual({ state: 'filled', text: 'その提案で直して' });
  });
  it.each(['fix/rec-1', 'REC-12', 'fix/listening-port', 'feature/transcribing', 'data-processing'])('is not misled by a branch named %s', (branch) => {
    const named = (screen: string): string => {
      expect(screen).toContain('…/project');
      return screen.replace('…/project', `…/project (${branch})`);
    };
    expect(readInputBox('claude', named(real))).toEqual({ state: 'empty' });
    expect(readInputBox('claude', named(fixture('claude-2.1.358-linux-api-error.ansi')))).toEqual({ state: 'empty' });
  });
});

describe('tuiAgentKindOfWorkerType', () => {
  it('reads the agent from the worker type', () => {
    expect(tuiAgentKindOfWorkerType('claude')).toBe('claude');
    expect(tuiAgentKindOfWorkerType('codex')).toBe('codex');
    expect(tuiAgentKindOfWorkerType('generic')).toBeNull();
    expect(tuiAgentKindOfWorkerType(null)).toBeNull();
  });
});

describe('codex screens', () => {
  const update = [
    '  ✨ Update available! 0.149.1 -> 0.164.0',
    '  Release notes: https://github.com/openai/codex/releases/latest',
    '› 1. Update now (runs `sh -c \'curl -fsSL https://chatgpt.com/codex/install.sh | sh\'`)',
    '  2. Skip',
    '  3. Skip until next version',
    '  Press enter to continue',
  ].join('\n');
  const trust149 = '  You are running Codex in /home/me/wt\n  Do you trust the contents of this directory? Working with untrusted contents comes with higher risk of prompt injection.\n› 1. Yes, continue\n  2. No, quit\n';
  const trust164 = '  Folder access\n  /home/me/wt\n  Trust this folder? Codex can read, edit, and run files here, subject to your permission settings.\n› 1. Trust and continue\n  2. Quit\n  enter continue · esc quit';
  const composer = '› Ask Codex to do anything\n\n  ? for shortcuts                                   100% context left';

  it('knows the update prompt, both trust screens, and the composer', () => {
    expect(detectWorkerDialog('codex', update)).toBe('codex_update_prompt');
    expect(detectWorkerDialog('codex', trust149)).toBe('codex_trust_prompt');
    expect(detectWorkerDialog('codex', trust164)).toBe('codex_trust_prompt');
    expect(detectWorkerDialog('codex', composer)).toBeNull();
  });

  it('is ready only at the composer, never on a dialog or an empty / shell screen', () => {
    expect(isWorkerScreenReady('codex', composer)).toBe(true);
    expect(isWorkerScreenReady('codex', 'working (3s • esc to interrupt)')).toBe(true);
    for (const screen of [update, trust149, trust164, '', 'user@host:~/wt$ ']) expect(isWorkerScreenReady('codex', screen)).toBe(false);
  });

  it('does not take Claude\'s trust screen for a codex one', () => {
    expect(detectWorkerDialog('codex', 'Do you trust this folder?\n1. Yes, proceed\n2. No, exit')).toBeNull();
  });

  it('names a dialog, and an unknown or empty screen is simply not ready (a sender must not go on with it)', () => {
    expect(blockingWorkerDialog('codex', update)).toBe('codex_update_prompt');
    expect(blockingWorkerDialog('codex', composer)).toBeNull();
    for (const screen of ['something unknown', '', '\n\n', 'Welcome to Codex\n› 1. Sign in with ChatGPT\n  2. Provide your own API key']) {
      expect(blockingWorkerDialog('codex', screen)).toBeNull();
      expect(isWorkerScreenReady('codex', screen)).toBe(false);
    }
  });

  // The conversation of a worker that develops AZITO itself quotes these sentences; the live composer below them says it is at its input.
  it('is not stopped by a conversation that quotes a dialog above a live composer (update, trust 0.149, trust 0.164)', () => {
    for (const quoted of [update, trust149, trust164]) {
      const screen = `• Earlier output:\n${quoted}\n\n${composer}`;
      expect(detectWorkerDialog('codex', screen)).toBeNull();
      expect(isWorkerScreenReady('codex', screen)).toBe(true);
      expect(blockingWorkerDialog('codex', screen)).toBeNull();
    }
  });

  it('is not stopped by a single quoted sentence of a dialog (the choices are not all there)', () => {
    for (const sentence of ['The UI says "Update available" in Settings', 'I pressed "Trust and continue" earlier', 'Do you trust the contents of this directory? is asked once']) {
      expect(detectWorkerDialog('codex', sentence)).toBeNull();
    }
  });

  it('is a dialog when it is below an old composer in the scrollback', () => {
    expect(detectWorkerDialog('codex', `${composer}\n\n${update}`)).toBe('codex_update_prompt');
    expect(detectWorkerDialog('codex', `${composer}\n\n${trust164}`)).toBe('codex_trust_prompt');
    expect(isWorkerScreenReady('codex', `${composer}\n\n${update}`)).toBe(false);
  });
});

describe('claude screens', () => {
  it('keeps the existing rules: a ready status line wins over a quoted dialog sentence', () => {
    const screen = 'Earlier we discussed: Do you trust this folder?\nbypass permissions on (shift+tab to cycle)';
    expect(isWorkerScreenReady('claude', screen)).toBe(true);
    expect(blockingWorkerDialog('claude', screen)).toBeNull();
  });
  const bypassDialog = [
    '╭──────────────────────────────────────────────╮',
    '│ WARNING: Claude Code running in Bypass Permissions mode',
    '│ By proceeding, you accept all responsibility for actions taken while running in Bypass Permissions mode.',
    '│ ❯ 1. No, exit',
    '│   2. Yes, I accept',
    '╰──────────────────────────────────────────────╯',
  ].join('\n');

  it('is not stopped by a conversation that quotes the whole Bypass Permissions dialog above the live status line or the working line', () => {
    for (const live of ['bypass permissions on (shift+tab to cycle)', 'Working (12s · esc to interrupt)']) {
      const screen = `● The dialog looked like this:\n${bypassDialog}\n\n${live}`;
      expect(detectWorkerDialog('claude', screen)).toBeNull();
      expect(isWorkerScreenReady('claude', screen)).toBe(true);
      expect(blockingWorkerDialog('claude', screen)).toBeNull();
    }
  });

  it('is stopped by the Bypass Permissions dialog itself, also under an old status line in the scrollback', () => {
    expect(blockingWorkerDialog('claude', bypassDialog)).toBe('bypass_permissions_dialog');
    const old = `bypass permissions on (shift+tab to cycle)\n\n${bypassDialog}`;
    expect(isWorkerScreenReady('claude', old)).toBe(false);
    expect(blockingWorkerDialog('claude', old)).toBe('bypass_permissions_dialog');
  });

  it('is not stopped by a quoted trust dialog above the live status line, and is by the dialog itself', () => {
    const trust = 'Do you trust this folder?\n❯ 1. Yes, proceed\n  2. No, exit';
    expect(blockingWorkerDialog('claude', `● Earlier:\n${trust}\n\nbypass permissions on (shift+tab to cycle)`)).toBeNull();
    expect(blockingWorkerDialog('claude', trust)).toBe('trust_dialog');
    expect(blockingWorkerDialog('claude', `bypass permissions on (shift+tab to cycle)\n${trust}`)).toBe('trust_dialog');
  });

  it('stops on the trust dialog', () => {
    expect(blockingWorkerDialog('claude', 'Do you trust this folder?')).toBe('trust_dialog');
  });
});

describe('readInputBox on the screens of real panes (#532)', () => {
  const LINE = 'AZITO prompt file. Read the file named at the end of this line and carry out every instruction in it exactly: C:/Users/SERVER~1/AppData/Local/Temp/azito-prompt-99-0123456789abcdef.md';

  describe('codex 0.164.0', () => {
    it('an empty composer is empty, also after a reply and right after a submit (the echo above it is history)', () => {
      expect(readInputBox('codex', fixture('codex-0.164-win-idle.txt'))).toEqual({ state: 'empty' });
      expect(readInputBox('codex', fixture('codex-0.164-win-after-reply.txt'))).toEqual({ state: 'empty' });
      expect(readInputBox('codex', fixture('codex-0.164-win-just-submitted.txt'))).toEqual({ state: 'empty' });
    });

    it('a person\'s draft is filled', () => {
      expect(readInputBox('codex', fixture('codex-0.164-win-draft.txt'))).toEqual({ state: 'filled', text: 'please check the logs' });
    });

    it('our line left in the input is filled, wrapped over three lines, and is told from other text by its file name', () => {
      const box = readInputBox('codex', fixture('codex-0.164-win-pending.txt'));
      expect(box.state).toBe('filled');
      expect(inputHoldsLine(box, LINE)).toBe(true);
      expect(inputHoldsLine(box, LINE.replace('0123456789abcdef', 'fedcba9876543210'))).toBe(false);
      expect(inputHoldsLine(readInputBox('codex', fixture('codex-0.164-win-draft.txt')), LINE)).toBe(false);
    });

    it('is ready when the composer is empty and not ready while our line sits in it (the footer is gone then)', () => {
      expect(isWorkerScreenReady('codex', fixture('codex-0.164-win-idle.txt'))).toBe(true);
      expect(isWorkerScreenReady('codex', fixture('codex-0.164-win-just-submitted.txt'))).toBe(true);
      expect(isWorkerScreenReady('codex', fixture('codex-0.164-win-pending.txt'))).toBe(false);
    });

    it('an overlay in place of the input is unknown: the `›` of the history (our echo) is not the input', () => {
      const screen = fixture('codex-0.163-locked-overlay.txt');
      expect(screen).toContain('› AZITO prompt file.');
      expect(screen).toContain('This conversation is open in another app');
      expect(readInputBox('codex', screen)).toEqual({ state: 'unknown' });
      expect(isWorkerScreenReady('codex', screen)).toBe(false);
    });

    it('a `›` message in the history above a real composer is not taken for the input', () => {
      expect(readInputBox('codex', fixture('codex-0.164-win-after-reply.txt'))).toEqual({ state: 'empty' });
    });

    it('knows "Input disabled", and an unknown screen is unknown, not empty', () => {
      expect(readInputBox('codex', '› Input disabled while the agent works\n\n  ? for shortcuts')).toEqual({ state: 'disabled' });
      expect(readInputBox('codex', 'some screen without a composer\nat all')).toEqual({ state: 'unknown' });
      expect(readInputBox('codex', '')).toEqual({ state: 'unknown' });
    });
  });

  describe('synthetic Codex composer with and without a named rule (not a real screen)', () => {
    it.each([false, true])('reads empty and filled input with named rule: %s', (named) => {
      const prefix = named ? `${'─'.repeat(40)} session name ─\n` : '';
      expect(readInputBox('codex', `${prefix}› Ask Codex to do anything\n\n? for shortcuts`)).toEqual({ state: 'empty' });
      expect(readInputBox('codex', `${prefix}› draft\n\n? for shortcuts`)).toEqual({ state: 'filled', text: 'draft' });
    });
  });

  describe('Claude Code 2.1.317 named input', () => {
    const captured = fixture('claude-2.1.317-named-empty.txt');
    const rule = '─'.repeat(40);
    const named = `${rule} session name ─`;
    it('reads the captured empty input and its modified draft', () => {
      expect(readInputBox('claude', captured)).toEqual({ state: 'empty' });
      expect(readInputBox('claude', captured.replace('❯ \n', '❯ draft\n'))).toEqual({ state: 'filled', text: 'draft' });
      expect(screenAboveInput('claude', captured)).toContain('Worked for 13s');
      expect(screenAboveInput('claude', captured)).not.toContain('rc3-chat の挨拶応答 ─');
    });
    it.each(['long session name', '長いセッション名'])('rejects a narrow named rule with fewer than ten left strokes: %s', (name) => {
      expect(readInputBox('claude', `${'─'.repeat(9)} ${name} ─\n❯\n${rule}\nbypass permissions on`)).toEqual({ state: 'unknown' });
    });
    it('rejects incomplete, old and ambiguous frames, including rules inside a draft', () => {
      for (const screen of [
        `${named}\n❯ draft\n${rule.slice(0, 20)} ${rule.slice(20)}\nbypass permissions on`,
        `${named}\n❯\n${rule}\n● reply\n${named}\n❯ draft\nbypass permissions on`,
        `${named}\n❯ draft\n${named}\n❯ fake\n${rule}\nbypass permissions on`,
        `${named}\n❯ draft\n${rule}\n${rule}\nbypass permissions on`,
      ]) expect(readInputBox('claude', screen)).toEqual({ state: 'unknown' });
    });
    it('does not confuse a named rule in history with the current input', () => {
      expect(readInputBox('claude', `● conversation\n${named}\nmore text\n${rule}\n❯\n${rule}\nbypass permissions on`)).toEqual({ state: 'empty' });
      expect(readInputBox('claude', `${named}\n❯ first\n  second\n${rule}\nbypass permissions on`)).toEqual({ state: 'filled', text: 'firstsecond' });
    });
    it.each([
      ['a plain rule', rule],
      ['a named rule', named],
    ])('reads the current input below %s followed by an earlier message and its reply', (_label, historyRule) => {
      const history = `${historyRule}\n\n❯ an earlier message\n  second line\n\n● reply\n  more reply\n\n`;
      const screen = (input: string): string => `${history}${named}\n${input}\n${rule}\n  bypass permissions on`;
      expect(readInputBox('claude', screen('❯ '))).toEqual({ state: 'empty' });
      expect(readInputBox('claude', screen('❯ draft'))).toEqual({ state: 'filled', text: 'draft' });
      expect(screenAboveInput('claude', screen('❯ '))).toContain('● reply');
      expect(isWorkerBusy('claude', `${history}✽ Spinning…\n\n${named}\n❯ \n${rule}\n  bypass permissions on`)).toBe(true);
    });
    it('reads the captured input with a rule, a message and a reply scrolled above it', () => {
      expect(readInputBox('claude', `${rule}\n● text\n\n❯ earlier\n\n● reply\n\n${captured}`)).toEqual({ state: 'empty' });
      expect(readInputBox('claude', `${rule}\n❯ earlier\n\n● reply\n\n${captured}`)).toEqual({ state: 'empty' });
    });
    it('still rejects a frame whose upper rule may be text of a draft: nothing but the prompt and its indented continuation lie above it', () => {
      expect(readInputBox('claude', `${named}\n❯ draft\n  more draft\n${named}\n❯ \n${rule}\nbypass permissions on`)).toEqual({ state: 'unknown' });
      expect(readInputBox('claude', `${rule}\n❯ draft\n${rule}\n❯ \n${rule}\nbypass permissions on`)).toEqual({ state: 'unknown' });
    });
    it.each([
      ['two rules with text between them', `❯ a\n  ${rule}\n  b\n  ${rule}\n  ❯`],
      ['two adjacent rules', `❯ a\n  ${rule}\n  ${rule}\n  ❯`],
      ['a prompt line between the rules', `❯ a\n  ${rule}\n  ❯ b\n  ${rule}\n  ❯`],
      ['blank lines between the lines', `❯ a\n\n  ${rule}\n\n  b\n\n  ${rule}\n\n  ❯`],
    ])('does not read a draft as empty when it holds %s and ends in a bare prompt', (_label, draft) => {
      expect(readInputBox('claude', `${named}\n${draft}\n${rule}\nbypass permissions on`)).toEqual({ state: 'unknown' });
    });
    it.each([
      ['a prompt at the start', `❯ draft line\n  ${rule}\n  >`],
      ['only indented continuation visible', `  draft line\n  ${rule}\n  >`],
    ])('rejects a clipped draft with %s', (_label, draft) => {
      const screen = `${draft}\n${'  continuation\n'.repeat(45)}${rule}\nbypass permissions on\n`;
      expect(screen.split('\n').length - 1).toBe(50);
      expect(readInputBox('claude', screen)).toEqual({ state: 'unknown' });
    });
    it('reads short screens with an upper rule at the first line', () => {
      for (const ending of ['', '\n']) {
        expect(readInputBox('claude', `${rule}\n❯\n${rule}\nbypass permissions on${ending}`)).toEqual({ state: 'empty' });
        expect(readInputBox('claude', `${rule}\n❯ draft\n${rule}\nbypass permissions on${ending}`)).toEqual({ state: 'filled', text: 'draft' });
      }
    });
    it('reads the current input below a reply whose text holds rules', () => {
      expect(readInputBox('claude', `❯ earlier\n\n● reply\n  ${rule}\n  more\n  ${rule}\n\n${named}\n❯ \n${rule}\nbypass permissions on`)).toEqual({ state: 'empty' });
    });
  });

  describe('Claude Code 2.1.310', () => {
    it('the box between the last two rules is empty at rest, while working, and after it finished (a long history above it)', () => {
      for (const name of ['claude-2.1.310-win-idle-after-done.txt', 'claude-2.1.310-linux-working.txt', 'claude-2.1.310-linux-done.txt', 'claude-2.1.310-linux-after-submit.txt', 'claude-2.1.310-linux-just-submitted.txt']) {
        expect(readInputBox('claude', fixture(name)), name).toEqual({ state: 'empty' });
      }
    });

    it('the echo of a submitted message (it starts with ❯ too) is history, not the input', () => {
      const after = fixture('claude-2.1.310-linux-after-submit.txt');
      expect(after).toContain('❯ AZITO prompt file.');
      expect(readInputBox('claude', after)).toEqual({ state: 'empty' });
    });

    it('our line typed and not submitted is filled', () => {
      const box = readInputBox('claude', fixture('claude-2.1.310-linux-typed-not-submitted.txt'));
      expect(box.state).toBe('filled');
      expect(inputHoldsLine(box, 'AZITO prompt file. x: /tmp/azito-prompt-4-0123456789abcdef.md')).toBe(true);
    });

    it('a hint that could also be a draft is unknown, a draft is filled, and a screen without a box is unknown', () => {
      const rule = '─'.repeat(60);
      expect(readInputBox('claude', `${rule}\n❯ Try "fix lint errors"\n${rule}\n  bypass permissions on (shift+tab to cycle)`)).toEqual({ state: 'ambiguous', text: 'Try "fix lint errors"' });
      expect(readInputBox('claude', `${rule}\n❯ check the logs\n${rule}\n  bypass permissions on (shift+tab to cycle)`)).toEqual({ state: 'filled', text: 'check the logs' });
      expect(readInputBox('claude', 'bypass permissions on (shift+tab to cycle)')).toEqual({ state: 'unknown' });
      expect(readInputBox('claude', '')).toEqual({ state: 'unknown' });
    });

    it('the queued-message placeholder cannot be distinguished from a draft', () => {
      const screen = fixture('claude-2.1.310-linux-queued-placeholder.txt');
      expect(screen).toContain('Press up to edit queued messages');
      expect(readInputBox('claude', screen)).toEqual({ state: 'ambiguous', text: 'Press up to edit queued messages' });
    });

    it('an old empty frame in the history is not the input when the current input below it cannot be read', () => {
      const oldFrame = '╭────────╮\n│ >        │\n╰────────╯';
      // the current input has our line and a lower rule that is not one long run of ─
      const current = `❯ AZITO prompt file. x: /tmp/azito-prompt-4-0123456789abcdef.md\n${'─'.repeat(20)} ${'─'.repeat(20)}\n  bypass permissions on (shift+tab to cycle)`;
      expect(readInputBox('claude', `${oldFrame}\n\n● reply\n\n${current}`)).toEqual({ state: 'unknown' });
      expect(readInputBox('claude', `${oldFrame}\n\n● reply\n\n${'─'.repeat(40)}\n❯ \n${'─'.repeat(20)} ${'─'.repeat(20)}\n  bypass permissions on (shift+tab to cycle)`)).toEqual({ state: 'unknown' });
    });

    it('reads Claude Code 2.0.x\'s framed box', () => {
      expect(readInputBox('claude', '╭────────╮\n│ >        │\n╰────────╯\n  bypass permissions on')).toEqual({ state: 'empty' });
      expect(readInputBox('claude', '╭────────╮\n│ > hello  │\n╰────────╯\n  bypass permissions on')).toEqual({ state: 'filled', text: 'hello' });
    });
  });
});

describe('a turn that is still running (#532)', () => {
  const LINE = 'AZITO prompt file. Read the file named at the end of this line and carry out every instruction in it exactly: /tmp/azr5/azito-prompt-9-83de1b3fccacce11.md';

  it('codex: the composer of a running turn is empty, a line typed into it is filled and ours (the hint row "tab to queue message" is part of the footer)', () => {
    expect(readInputBox('codex', fixture('codex-0.163-linux-working-empty.txt'))).toEqual({ state: 'empty' });
    expect(readInputBox('codex', fixture('codex-0.163-linux-working-queued.txt'))).toEqual({ state: 'empty' });
    expect(readInputBox('codex', fixture('codex-0.163-linux-working-draft.txt'))).toEqual({ state: 'filled', text: 'second message draft' });
    const typed = readInputBox('codex', fixture('codex-0.163-linux-working-typed-line.txt'));
    expect(typed.state).toBe('filled');
    expect(inputHoldsLine(typed, LINE)).toBe(true);
  });

  it('is busy while codex shows its working line above the composer, and not at rest, after the reply, or with a quoted line', () => {
    expect(isWorkerBusy('codex', fixture('codex-0.163-linux-working-empty.txt'))).toBe(true);
    expect(isWorkerBusy('codex', fixture('codex-0.163-linux-working-queued.txt'))).toBe(true);
    expect(isWorkerBusy('codex', fixture('codex-0.163-linux-working-typed-line.txt'))).toBe(true);
    expect(isWorkerBusy('codex', fixture('codex-0.164-win-idle.txt'))).toBe(false);
    expect(isWorkerBusy('codex', fixture('codex-0.164-win-after-reply.txt'))).toBe(false);
    expect(isWorkerBusy('codex', '• The worker prints "esc to interrupt" in a long answer\n' + Array.from({ length: 12 }, (_, i) => `  line ${i}`).join('\n') + '\n\n› Ask Codex to do anything\n\n  ? for shortcuts')).toBe(false);
  });

  it('a sentence of an answer that says "esc to interrupt" is not the status line, for codex or for Claude', () => {
    const answer = 'The status says "esc to interrupt" while a turn runs.';
    expect(isWorkerBusy('codex', `${answer}\n\n› Ask Codex to do anything\n\n  ? for shortcuts`)).toBe(false);
    expect(isWorkerBusy('codex', `  Worked for 5s • 8:24 AM\n${answer}\n\n› Ask Codex to do anything\n\n  ? for shortcuts`)).toBe(false);
    const rule = '─'.repeat(60);
    expect(isWorkerBusy('claude', `● ${answer}\n\n${rule}\n❯ \n${rule}\n  bypass permissions on (shift+tab to cycle)`)).toBe(false);
  });

  it('the status line is told by its shape: `Working (` after a bullet, and the glyph + word + … of Claude (also ✳)', () => {
    expect(isWorkerBusy('codex', '◦ Working (5s • esc to interrupt)\n\n› Ask Codex to do anything\n\n  ? for shortcuts')).toBe(true);
    const rule = '─'.repeat(60);
    for (const glyph of ['·', '✢', '✳', '✶', '✻', '✽', '*']) {
      expect(isWorkerBusy('claude', `${glyph} Wrangling… (5s · ↓ 77 tokens)\n\n${rule}\n❯ \n${rule}\n  bypass permissions on (shift+tab to cycle)`), glyph).toBe(true);
    }
  });

  it('codex hides the status line while it streams the final answer and between tool calls: such a screen is not busy by its shape, and shows no turn end', () => {
    for (const name of ['codex-0.163-linux-streaming-final-answer.txt', 'codex-0.163-linux-between-tools-1.txt', 'codex-0.163-linux-between-tools-2.txt']) {
      expect(isWorkerBusy('codex', fixture(name)), name).toBe(false);
      expect(showsTurnEnd('codex', fixture(name)), name).toBe(false);
    }
    // a "Worked for" line of the turn before, far above, is not the end of this one
    expect(showsTurnEnd('codex', fixture('codex-0.163-linux-between-tools-1.txt'))).toBe(false);
  });

  it('a session that has just started has no message of the user in its history; a screen after a prompt has', () => {
    expect(hasUserMessageAbove('codex', fixture('codex-0.164-win-just-started.txt'))).toBe(false);
    expect(hasUserMessageAbove('codex', fixture('codex-0.163-linux-streaming-final-answer.txt'))).toBe(true);
    expect(hasUserMessageAbove('codex', fixture('codex-0.164-win-after-reply.txt'))).toBe(true);
  });

  it('"Worked for" counts only on the line right above the input (a background terminal note may follow it), not above the next prompt just sent', () => {
    const over = fixture('codex-0.163-linux-next-prompt-just-sent.txt');
    expect(over).toContain('Worked for 25s');
    expect(showsTurnEnd('codex', over)).toBe(false);
    const withNote = '  Worked for 6s • 9:44 AM\n  1 background terminal running · /ps to view · /stop to close\n\n› Ask Codex to do anything\n\n  ? for shortcuts';
    expect(showsTurnEnd('codex', withNote)).toBe(true);
    expect(showsTurnEnd('codex', `  Worked for 6s • 9:44 AM\n› Run something\n\n› Ask Codex to do anything\n\n  ? for shortcuts`)).toBe(false);
  });

  it('codex writes a "■" line when a turn ends with Esc or with an error (also when the error wraps), right above the input', () => {
    const esc = fixture('codex-0.163-linux-after-esc.txt');
    const error = fixture('codex-0.163-linux-error-turn.txt');
    expect(esc).toContain('■ Conversation interrupted');
    expect(error).toContain('■ {"type":"error"');
    expect(showsTurnEnd('codex', esc)).toBe(true);
    expect(showsTurnEnd('codex', error)).toBe(true);
    expect(isWorkerBusy('codex', esc)).toBe(false);
    expect(readInputBox('codex', esc)).toEqual({ state: 'empty' });
    expect(readInputBox('codex', error)).toEqual({ state: 'empty' });
    // a prompt or a bullet after it: a later turn has begun
    expect(showsTurnEnd('codex', '■ Conversation interrupted\n› next prompt\n\n› Ask Codex to do anything\n\n  ? for shortcuts')).toBe(false);
    expect(showsTurnEnd('codex', '■ Conversation interrupted\n• Working on it\n\n› Ask Codex to do anything\n\n  ? for shortcuts')).toBe(false);
  });

  it('a "■" at column 0 ends the turn however far the error wraps (a narrow pane); an indented "■" is a heading of an answer being written', () => {
    const narrow = fixture('codex-0.163-linux-error-turn-44col.txt');
    expect(narrow).toContain('■ {"type":"error"');
    expect(showsTurnEnd('codex', narrow)).toBe(true);
    expect(readInputBox('codex', narrow)).toEqual({ state: 'empty' });
    const headings = fixture('codex-0.163-linux-answer-square-headings-midturn.txt');
    expect(headings).toMatch(/^ +■ /m);
    expect(showsTurnEnd('codex', headings)).toBe(false);
    expect(isWorkerBusy('codex', headings)).toBe(false);
    // synthetic: a long wrap, then an indented heading in a later answer
    expect(showsTurnEnd('codex', `■ {"type":"error"\n${'x'.repeat(40)}\n${'y'.repeat(40)}\n${'z'.repeat(40)}\n${'w'.repeat(40)}\n${'v'.repeat(40)}\n\n› Ask Codex to do anything\n\n  ? for shortcuts`)).toBe(true);
    expect(showsTurnEnd('codex', `■ Conversation interrupted\n› again\n• answer\n  ■ Heading\n  text\n\n› Ask Codex to do anything\n\n  ? for shortcuts`)).toBe(false);
  });

  it('on a pane 38 columns wide or less the "■" of an error is alone on its line, and still ends the turn', () => {
    const narrow = fixture('codex-0.163-linux-error-turn-38col.txt');
    expect(narrow).toMatch(/^■$/m);
    expect(showsTurnEnd('codex', narrow)).toBe(true);
    expect(readInputBox('codex', narrow)).toEqual({ state: 'empty' });
    // an indented lone ■ is still not one
    expect(showsTurnEnd('codex', '• answer\n  ■\n  text\n\n› Ask Codex to do anything\n\n  ? for shortcuts')).toBe(false);
  });

  it('a path with the word "warning" in a wrapped line of the input is the input, not the footer', () => {
    const line = 'AZITO prompt file. Read the file named at the end of this line and carry out every instruction in it exactly: C:/Users/warning/AppData/Local/Temp/azito-prompt-99-0123456789abcdef.md';
    const wrap = (text: string, width: number) => text.match(new RegExp(`.{1,${width}}`, 'g'))!;
    const [first, ...rest] = wrap(line, 100);
    const screen = `› ${first}\n${rest.map((r) => `  ${r}`).join('\n')}\n\n  GPT-6.1-Sol default · ~\\repo\n  ? for shortcuts      ⚠ 1 warning · f2 to view`;
    const box = readInputBox('codex', screen);
    expect(box.state).toBe('filled');
    expect(inputHoldsLine(box, line)).toBe(true);
    // the real warning row still is the footer
    expect(readInputBox('codex', '› Ask Codex to do anything\n\n  ? for shortcuts      ⚠ 3 warnings · f2 to view')).toEqual({ state: 'empty' });
  });

  it('an answer that stalls in the middle of a sentence shows no status line and no turn end', () => {
    for (const name of ['codex-0.163-linux-answer-stalled-mid-sentence-1.txt', 'codex-0.163-linux-answer-stalled-mid-sentence-2.txt']) {
      expect(isWorkerBusy('codex', fixture(name)), name).toBe(false);
      expect(showsTurnEnd('codex', fixture(name)), name).toBe(false);
      expect(readInputBox('codex', fixture(name)), name).toEqual({ state: 'empty' });
    }
  });

  it('codex writes "Worked for ..." right above the input when the turn is over', () => {
    expect(showsTurnEnd('codex', fixture('codex-0.164-win-after-reply.txt'))).toBe(true);
    expect(showsTurnEnd('claude', fixture('claude-2.1.310-linux-done.txt'))).toBe(true);
  });

  it('is busy while Claude shows its spinner above the input (it has no "esc to interrupt" in 2.1.310), and not when the turn is done', () => {
    expect(isWorkerBusy('claude', fixture('claude-2.1.310-linux-working.txt'))).toBe(true);
    expect(isWorkerBusy('claude', fixture('claude-2.1.310-linux-queued-placeholder.txt'))).toBe(true);
    expect(isWorkerBusy('claude', fixture('claude-2.1.310-linux-after-submit.txt'))).toBe(true);
    expect(isWorkerBusy('claude', fixture('claude-2.1.310-linux-done.txt'))).toBe(false);
    expect(isWorkerBusy('claude', fixture('claude-2.1.310-win-idle-after-done.txt'))).toBe(false);
    expect(isWorkerBusy('claude', fixture('claude-2.1.310-linux-narrow-typed-wrapped.txt'))).toBe(false);
  });

  it('Claude: a lower rule that is not one clean run makes the pair unreadable (unknown), not a pair of the history', () => {
    const rule = '─'.repeat(60);
    const screen = `${rule}\n❯ an earlier message\n${rule}\n\n● reply\n\n${rule}\n❯ ${LINE}\n${'─'.repeat(25)} ${'─'.repeat(25)}\n  bypass permissions on (shift+tab to cycle)`;
    expect(readInputBox('claude', screen)).toEqual({ state: 'unknown' });
    expect(readInputBox('claude', fixture('claude-2.1.310-linux-typed-not-submitted.txt')).state).toBe('filled');
  });

  it('Claude: the wrapped line of a narrow pane is one input, and one Ctrl+U leaves its first lines', () => {
    const typed = readInputBox('claude', fixture('claude-2.1.310-linux-narrow-typed-wrapped.txt'));
    expect(typed.state).toBe('filled');
    expect(readInputBox('claude', fixture('claude-2.1.310-linux-narrow-after-one-ctrl-u.txt')).state).toBe('filled');
  });
});
