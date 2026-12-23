import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyQuestionScreen, splitAtKeyHint } from './questionScreen';

const FIXTURE_DIR = path.resolve(__dirname, '../../../../shared/src/__fixtures__/claude-2.1.263');
const fixture = (name: string): string => fs.readFileSync(path.join(FIXTURE_DIR, name), 'utf8');

/** The fixture's last line (the key hint) broken at word boundaries into lines no wider than `width`. */
function withWrappedHint(screen: string, width: number): string {
  const rows = screen.replace(/\s+$/, '').split('\n');
  const hint = rows.pop() as string;
  const wrapped: string[] = [];
  let current = '';
  for (const word of hint.trim().split(/\s+/)) {
    if (current !== '' && `${current} ${word}`.length > width) { wrapped.push(current); current = word; } else current = current === '' ? word : `${current} ${word}`;
  }
  return [...rows, ...wrapped, current].join('\n');
}

describe('classifyQuestionScreen', () => {
  it.each(['blocked-ask-80x24.txt', 'blocked-ask-120x50.txt'])('is picker for the real AskUserQuestion screen %s', (name) => {
    expect(classifyQuestionScreen(fixture(name))).toBe('picker');
  });

  it.each(['blocked-perm-80x24.txt', 'blocked-perm-120x50.txt', 'idle-80x24.txt', 'idle-120x50.txt', 'working-80x24.txt', 'working-120x50.txt'])('is not_picker for %s', (name) => {
    expect(classifyQuestionScreen(fixture(name))).toBe('not_picker');
  });

  it.each([30, 20, 14])('is still picker when the key hint is wrapped to %i columns (the hint breaks between "Esc to" and "cancel")', (width) => {
    const wrapped = withWrappedHint(fixture('blocked-ask-80x24.txt'), width);
    expect(wrapped.split('\n').length).toBeGreaterThan(fixture('blocked-ask-80x24.txt').replace(/\s+$/, '').split('\n').length);
    expect(classifyQuestionScreen(wrapped)).toBe('picker');
  });

  it('is picker for a Japanese picker whose hint is wrapped', () => {
    const screen = [
      '────────────────────────────────',
      '☐ 進め方',
      '',
      'どちらで進めますか？',
      '',
      '❯ 1. 案A',
      '     速い',
      '  2. 案B',
      '     安全',
      '',
      'Enter to select · ↑/↓ to navigate · Esc to',
      'cancel',
    ].join('\n');
    expect(classifyQuestionScreen(screen)).toBe('picker');
  });

  it('is unknown (not not_picker) when the hint was cut short', () => {
    const screen = fixture('blocked-ask-80x24.txt').replace(/\s+$/, '').split('\n').slice(0, -1).concat('Enter to select · ↑/↓ to navi').join('\n');
    expect(classifyQuestionScreen(screen)).toBe('unknown');
  });

  it('is unknown when the screen shows options but no key hint at all', () => {
    const rows = fixture('blocked-ask-80x24.txt').replace(/\s+$/, '').split('\n').slice(0, -1);
    expect(classifyQuestionScreen(rows.join('\n'))).toBe('unknown');
  });

  it('is unknown for a blank screen and for a shell prompt alone (nothing says which agent screen it was)', () => {
    expect(classifyQuestionScreen('')).toBe('unknown');
    expect(classifyQuestionScreen('user@host:~/work$ ')).toBe('unknown');
  });

  it('is not_picker when the picker is only in the scrollback above something else', () => {
    const picker = fixture('blocked-ask-80x24.txt');
    expect(classifyQuestionScreen(`${picker}\nuser@host:~/work$ ls\nfile-a  file-b\nuser@host:~/work$ `)).toBe('not_picker');
  });

  it('is unknown for a bare key hint with no picker around it', () => {
    expect(classifyQuestionScreen('Enter to select · Esc to cancel')).toBe('unknown');
  });

  describe('a picker whose options are Yes and No', () => {
    const yesNo = (hint: string[]): string => ['☐ 確認', '', '進めますか？', '', '❯ 1. Yes', '  2. No', '  3. Chat about this', '', ...hint].join('\n');

    it('is a picker when its key hint is wrapped over four lines (the options alone are not a permission prompt)', () => {
      expect(classifyQuestionScreen(yesNo(['Enter to', 'select · ↑/↓', 'to navigate ·', 'Esc to cancel']))).toBe('picker');
    });

    it('is a picker with the whole hint on one line', () => {
      expect(classifyQuestionScreen(yesNo(['Enter to select · ↑/↓ to navigate · Esc to cancel']))).toBe('picker');
    });

    it('is unknown, not a permission prompt, when its hint was cut short', () => {
      expect(classifyQuestionScreen(yesNo(['Enter to select · ↑/↓ to navi']))).toBe('unknown');
    });

    it('is still not a picker when it is the permission prompt (its own footer, no select hint)', () => {
      const permission = ['Do you want to proceed?', '❯ 1. Yes', '  2. No', '', 'Esc to cancel · Tab to amend'].join('\n');
      expect(classifyQuestionScreen(permission)).toBe('not_picker');
    });
  });

  describe('a picker left behind by an agent that is gone', () => {
    const PICKER = fixture('blocked-ask-80x24.txt').replace(/\s+$/, '');

    it('is not a picker when a shell prompt follows its key hint (a cmd prompt on a host that cannot tell the foreground command)', () => {
      expect(classifyQuestionScreen(`${PICKER}\nC:\\work>`)).toBe('not_picker');
      expect(classifyQuestionScreen(`${PICKER}\n\nuser@host:~/work$ `)).toBe('not_picker');
    });

    it('is not a picker when a wrapped hint is followed by a prompt', () => {
      expect(classifyQuestionScreen(`${withWrappedHint(fixture('blocked-ask-80x24.txt'), 20)}\nC:\\work>`)).toBe('not_picker');
    });

    it('is still a picker when only blank lines follow its hint', () => {
      expect(classifyQuestionScreen(`${PICKER}\n\n\n`)).toBe('picker');
    });
  });
});

describe('a picker with a line under its key hint', () => {
  const PICKER = fixture('blocked-ask-80x24.txt').replace(/\s+$/, '');

  it.each([
    ['a status line', '[Opus 4.7] ~/work/azito (main*) | ctx 42% | $0.31'],
    ['a status line that is one word', 'main'],
    ['a cost line starting with a dollar sign', '$0.31 session'],
    ['a status line of two lines', '[Opus] ctx 42%\n~/work (main)'],
  ])('is unknown, not a picker that is gone, when %s is drawn under it (the question must not be closed)', (_name, extra) => {
    expect(classifyQuestionScreen(`${PICKER}\n${extra}`)).toBe('unknown');
  });

  it('is unknown for a wrapped hint with a status line under it', () => {
    const wrapped = fixture('blocked-ask-80x24.txt').replace(/\s+$/, '').split('\n');
    const hint = wrapped.pop() as string;
    const [first, second] = [hint.slice(0, 20), hint.slice(20)];
    expect(classifyQuestionScreen([...wrapped, first, second, '[Opus] ctx 42%'].join('\n'))).toBe('unknown');
  });

  it.each([
    ['a bash prompt', 'user@host:~/work$ '],
    ['a bash prompt with a command', 'user@host:~/work$ ls -la'],
    ['a cmd prompt', 'C:\\work>'],
    ['a PowerShell prompt', 'PS C:\\work> claude'],
    ['a bare dollar prompt', '$'],
  ])('is not a picker when %s is under it (the agent is gone)', (_name, prompt) => {
    expect(classifyQuestionScreen(`${PICKER}\n${prompt}`)).toBe('not_picker');
  });

  it('is not a picker when a status line and then a prompt are under it', () => {
    expect(classifyQuestionScreen(`${PICKER}\n[Opus] ctx 42%\nuser@host:~/work$ `)).toBe('not_picker');
  });
});

describe('splitAtKeyHint', () => {
  it('returns the lines above the key hint of the real screen, hint excluded', () => {
    const { above: lines, hint } = splitAtKeyHint(fixture('blocked-ask-80x24.txt')) as { above: string[]; hint: string[] };
    expect(hint.join(' ')).toContain('Enter to select');
    expect(lines.some((line) => line.includes('Chat about this'))).toBe(true);
    expect(lines.join('\n')).not.toContain('Enter to select');
  });

  it('takes a hint wrapped over several lines as one hint', () => {
    const { above: lines, hint } = splitAtKeyHint(withWrappedHint(fixture('blocked-ask-80x24.txt'), 20)) as { above: string[]; hint: string[] };
    expect(hint.length).toBeGreaterThan(1);
    expect(lines.join('\n')).not.toMatch(/navigate|cancel/);
    expect(lines.some((line) => line.includes('Chat about this'))).toBe(true);
  });

  it('is null when the screen does not end with the whole hint', () => {
    expect(splitAtKeyHint('hello\nEnter to select · ↑/↓ to navigate · Esc to cancel\nuser@host:~$')).toBeNull();
    expect(splitAtKeyHint(fixture('idle-80x24.txt'))).toBeNull();
  });
});
