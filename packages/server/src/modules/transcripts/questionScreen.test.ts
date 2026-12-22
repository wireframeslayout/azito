import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyQuestionScreen, screenShowsQuestion } from './questionScreen';
import type { InteractionContent } from '../notifications/interactionContent';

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

describe('screenShowsQuestion', () => {
  const PICKER = fixture('blocked-ask-80x24.txt');
  const content = (question: string, labels: string[]): InteractionContent => ({ toolName: 'AskUserQuestion', questions: [{ question, multiSelect: false, options: labels.map((label) => ({ label })) }] });
  const COLORS = content('あなたの好きな色はどれですか？', ['赤', '青', '緑']);

  it('matches the picker of the real screen (Japanese question and labels)', () => {
    expect(screenShowsQuestion(PICKER, COLORS)).toBe(true);
  });

  it('does not match another question, though its labels occur in the text above the picker (the user\'s own prompt names 赤 青 緑)', () => {
    expect(screenShowsQuestion(PICKER, content('どのくらいの量にしますか？', ['赤', '青', '緑']))).toBe(false);
  });

  it('does not match when the question is the same but an option is not on the screen', () => {
    expect(screenShowsQuestion(PICKER, content('あなたの好きな色はどれですか？', ['赤', '青', '黄']))).toBe(false);
  });

  it('does not match a question that only shares a label', () => {
    expect(screenShowsQuestion(PICKER, content('どちらを使いますか？', ['赤', 'たまご']))).toBe(false);
  });

  it('matches when the screen wraps the question inside a Japanese sentence and splits a long label over lines', () => {
    const rule = '─'.repeat(40);
    const screen = [
      'ユーザーの前の発言', rule, ' ☐ 方式', '',
      'データの保存先をどのように決め', 'るか、方針を教えてください。', '',
      '❯ 1. 既存のデータベースに保存す', '     るテーブルを追加する',
      '  2. 新しいファイルとして保存する',
      '  3. Type something.', rule, '  4. Chat about this', '',
      'Enter to select · ↑/↓ to navigate · Esc to cancel',
    ].join('\n');
    const long = content('データの保存先をどのように決めるか、方針を教えてください。', ['既存のデータベースに保存するテーブルを追加する', '新しいファイルとして保存する']);
    expect(screenShowsQuestion(screen, long)).toBe(true);
  });

  it('matches through markdown marks in the question and labels, and a cut-off tail of a long question', () => {
    const rule = '─'.repeat(40);
    const screen = [rule, ' ☐ Mode', '', 'Which `strategy` should the **importer** use for the large…', '', '❯ 1. Stream it', '  2. Batch (fast)', rule, '  4. Chat about this', '', 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n');
    const q = content('Which `strategy` should the **importer** use for the large files, given the memory limit and the deadline?', ['Stream it', 'Batch (fast)']);
    expect(screenShowsQuestion(screen, q)).toBe(true);
  });

  it('reads only the picker, not a same-looking picker left in the scrollback above it', () => {
    const rule = '─'.repeat(40);
    const old = [rule, ' ☐ 色', '', 'どれを選びますか？', '', '❯ 1. 赤', '  2. 青', rule, '  3. Chat about this', '', 'Enter to select · ↑/↓ to navigate · Esc to cancel'];
    const current = [rule, ' ☐ 量', '', '何個にしますか？', '', '❯ 1. 一つ', '  2. 二つ', rule, '  3. Chat about this', '', 'Enter to select · ↑/↓ to navigate · Esc to cancel'];
    const screen = [...old, '', ...current].join('\n');
    expect(screenShowsQuestion(screen, content('どれを選びますか？', ['赤', '青']))).toBe(false);
    expect(screenShowsQuestion(screen, content('何個にしますか？', ['一つ', '二つ']))).toBe(true);
  });

  it('cannot tell by a label or a question with no letters or digits, so it does not match', () => {
    expect(screenShowsQuestion(PICKER, content('あなたの好きな色はどれですか？', ['赤', '👍']))).toBe(false);
    expect(screenShowsQuestion(PICKER, content('？？？', ['赤']))).toBe(false);
  });

  it('is case-insensitive and ignores ANSI colors', () => {
    const screen = '\x1b[1mPick A Mode\x1b[0m\n❯ 1. FAST\n  2. Slow\n';
    expect(screenShowsQuestion(screen, content('pick a mode', ['fast', 'slow']))).toBe(true);
  });
});
