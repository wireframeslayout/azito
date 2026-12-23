import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readQuestionPicker } from './pickerReader';
import type { PickerScreen } from '../notifications/pickerScreen';

const FIXTURE_DIR = path.resolve(__dirname, '../../../../shared/src/__fixtures__/claude-2.1.263');
const fixture = (name: string): string => fs.readFileSync(path.join(FIXTURE_DIR, name), 'utf8');

const RULE = '─'.repeat(60);
const HINT = 'Enter to select · ↑/↓ to navigate · Esc to cancel';

interface ScreenOptions {
  header?: string;
  /** Options as the lines they take: the label line, then description lines. */
  options: string[][];
  /** The items Claude Code adds after the options. */
  added?: 'both' | 'type' | 'none';
  /** The option row the cursor is on (0 based). */
  cursor?: number;
  rule?: string;
}

/** A picker as Claude Code 2.1.263 draws it (see the fixtures), built from its parts. */
export function pickerScreen(question: string[], { header = ' ☐ 見出し', options, added = 'both', cursor = 0, rule = RULE }: ScreenOptions): string {
  const row = (index: number, label: string): string => `${index === cursor ? '❯' : ' '} ${index + 1}. ${label}`;
  const rows = options.flatMap((lines, index) => [row(index, lines[0]), ...lines.slice(1).map((line) => `     ${line}`)]);
  const typeRow = `  ${options.length + 1}. Type something.`;
  const chatRow = `  ${options.length + 2}. Chat about this`;
  const tail = added === 'both' ? [typeRow, rule, chatRow] : added === 'type' ? [typeRow, rule] : [rule];
  return [rule, header, '', ...question, '', ...rows, ...tail, '', HINT].join('\n');
}

function read(screen: string): PickerScreen {
  const reading = readQuestionPicker(screen);
  if (!reading) throw new Error('picker not readable');
  return reading;
}

const yesNo = { options: [['Yes'], ['No']] };

describe('readQuestionPicker on real screens', () => {
  it('reads the 80x24 fixture: the header, the question, three labels with their descriptions kept apart, and drops the two items Claude Code adds', () => {
    const reading = read(fixture('blocked-ask-80x24.txt'));
    expect(reading).toMatchObject({
      header: '好きな色',
      question: 'あなたの好きな色はどれですか？',
      shape: 'single_select',
      options: [
        { number: 1, label: '赤', description: '情熱的で暖かい色' },
        { number: 2, label: '青', description: '落ち着いた涼しげな色' },
        { number: 3, label: '緑', description: '自然を感じる穏やかな色' },
      ],
    });
    expect(reading.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it('reads the 120x50 fixture whose scrollback holds earlier prompts, answers and a declined question', () => {
    const reading = read(fixture('blocked-ask-120x50.txt'));
    expect(reading.question).toBe('あなたの好きな季節はどれですか？');
    expect(reading.shape).toBe('single_select');
    expect(reading.options.map((option) => [option.label, option.description])).toEqual([['春', '桜や新緑の季節'], ['夏', '海や祭りの季節'], ['秋', '紅葉や実りの季節']]);
  });

  it('gives the two widths of the same kind of picker different fingerprints', () => {
    expect(read(fixture('blocked-ask-80x24.txt')).fingerprint).not.toBe(read(fixture('blocked-ask-120x50.txt')).fingerprint);
  });

  it('is not readable from the other fixtures (no picker)', () => {
    for (const name of ['idle-80x24.txt', 'working-120x50.txt', 'blocked-perm-80x24.txt', 'blocked-perm-120x50.txt']) expect(readQuestionPicker(fixture(name))).toBeNull();
  });
});

describe('the fingerprint', () => {
  const base = pickerScreen(['どれにしますか？'], { options: [['赤', '情熱'], ['青'], ['緑']] });

  it('is the same wherever the cursor is (the arrow keys move it), also on a color-coded screen and on the added items', () => {
    const fingerprint = read(base).fingerprint;
    for (const cursor of [1, 2]) expect(read(pickerScreen(['どれにしますか？'], { options: [['赤', '情熱'], ['青'], ['緑']], cursor })).fingerprint).toBe(fingerprint);
    const onChat = base.replace('  5. Chat about this', '❯ 5. Chat about this').replace('❯ 1. 赤', '  1. 赤');
    expect(read(onChat).fingerprint).toBe(fingerprint);
    const colored = base.replace('❯ 1. 赤', '\x1b[38;5;153m❯\x1b[39m \x1b[38;5;246m1.\x1b[39m \x1b[7m赤\x1b[27m');
    expect(read(colored).fingerprint).toBe(fingerprint);
  });

  it.each([
    ['one character of an option\'s text', pickerScreen(['どれにしますか？'], { options: [['赤', '情熱'], ['青い'], ['緑']] })],
    ['one character of a description', pickerScreen(['どれにしますか？'], { options: [['赤', '情熱的'], ['青'], ['緑']] })],
    ['the question text', pickerScreen(['どれにしましたか？'], { options: [['赤', '情熱'], ['青'], ['緑']] })],
    ['the header', pickerScreen(['どれにしますか？'], { header: ' ☐ 色', options: [['赤', '情熱'], ['青'], ['緑']] })],
    ['the number of options', pickerScreen(['どれにしますか？'], { options: [['赤', '情熱'], ['青'], ['緑'], ['黄']] })],
    ['the pane\'s width', pickerScreen(['どれにしますか？'], { options: [['赤', '情熱'], ['青'], ['緑']], rule: '─'.repeat(70) })],
    ['whitespace inside the text (not normalized)', pickerScreen(['どれに しますか？'], { options: [['赤', '情熱'], ['青'], ['緑']] })],
  ])('differs for %s', (_name, other) => {
    expect(read(other).fingerprint).not.toBe(read(base).fingerprint);
  });

  it('does not take what is above the picker into account (the scrollback, the user\'s words)', () => {
    expect(read(`earlier output\n> hello\n\n${base}`).fingerprint).toBe(read(base).fingerprint);
  });
});

describe('readQuestionPicker shapes', () => {
  const colors = { options: [['Red'], ['Blue']] };

  const WIDE_LINE = '日'.repeat(30); // 60 columns: as wide as the rule
  const WORDS = 'alpha beta gamma delta epsilon zeta eta theta iota kappa'; // 55 columns, a cut between words

  it('joins a question wrapped between words with a space, and one wrapped inside a run of wide characters with nothing', () => {
    expect(read(pickerScreen([WIDE_LINE, '日本語です。'], { options: [['はい'], ['いいえ']] })).question).toBe(`${WIDE_LINE}日本語です。`);
    expect(read(pickerScreen([WORDS, 'lambda mu'], yesNo)).question).toBe(`${WORDS} lambda mu`);
  });

  it('reads a question and a description that wrap at a narrow width (the cases that used to be "not readable")', () => {
    const description = '日本語の説明文がとても長くて、八十桁の画面では二行以上に折り返されます。さらにもう一行ぶんの文が続きます。そのうえ三行目にも届く長さの文を足します。';
    const reading = read(pickerScreen(['Which?'], { options: [['はい', description.slice(0, 30), description.slice(30, 60), description.slice(60)], ['いいえ']], rule: '─'.repeat(40) }));
    expect(reading.options[0]).toMatchObject({ label: 'はい', description });
    expect(reading.shape).toBe('single_select');
    expect(read(pickerScreen(['x'.repeat(60), 'tail'], yesNo)).question).toBe(`${'x'.repeat(60)} tail`);
  });

  it('reads the review\'s 80-column Japanese example (a short label over a 74-column description, a question wrapped at the right edge)', () => {
    const rule = '─'.repeat(80);
    const screen = [rule, ' ☐ 削除方針', '', '検証環境に残っている古いテストデータだけを削除し、本番環境のデータは残す方針で進', 'めてよいですか？', '', '❯ 1. はい', '     検証用データを削除し、本番データと保存済みバックアップはすべて保持します。', '  2. いいえ', '     変更しません', '  3. Type something.', rule, '  4. Chat about this', '', HINT].join('\n');
    expect(read(screen)).toMatchObject({
      header: '削除方針',
      question: '検証環境に残っている古いテストデータだけを削除し、本番環境のデータは残す方針で進めてよいですか？',
      shape: 'single_select',
      options: [{ number: 1, label: 'はい', description: '検証用データを削除し、本番データと保存済みバックアップはすべて保持します。' }, { number: 2, label: 'いいえ', description: '変更しません' }],
    });
  });

  it('keeps a label and its description apart by the row they are drawn on, and joins a wrapped description', () => {
    const reading = read(pickerScreen(['Which?'], { options: [['Short', 'first part of the text', 'second part'], ['Other']] }));
    expect(reading.options).toMatchObject([{ number: 1, label: 'Short', description: 'first part of the text second part' }, { number: 2, label: 'Other', description: null }]);
  });

  it('drops Type something. and Chat about this from the options, whichever of them Claude Code draws, but only both make a plain single-select picker', () => {
    for (const added of ['both', 'type', 'none'] as const) expect(read(pickerScreen(['Which?'], { ...colors, added })).options.map((option) => option.label)).toEqual(['Red', 'Blue']);
    expect(read(pickerScreen(['Which?'], colors)).shape).toBe('single_select');
    expect(read(pickerScreen(['Which?'], { ...colors, added: 'type' })).shape).toBe('unrecognized');
    expect(read(pickerScreen(['Which?'], { ...colors, added: 'none' })).shape).toBe('unrecognized');
  });

  it('never counts an option the question itself has, called like an added item, as one of the two added ones', () => {
    const reading = read(pickerScreen(['Which?'], { options: [['Red'], ['Chat about this']] }));
    expect(reading.options.map((option) => option.label)).toEqual(['Red', 'Chat about this']);
  });

  it('is a multi-question picker when the header has tabs (arrows, several marks, a Submit step)', () => {
    expect(read(pickerScreen(['First?'], { ...yesNo, header: ' ← ☐ A  ☐ B  ✔ Submit →' })).shape).toBe('multiple_questions');
    expect(read(pickerScreen(['First?'], { ...yesNo, header: ' ☐ A  ☐ B' })).shape).toBe('multiple_questions');
  });

  it('is a multi-select picker when the rows carry check boxes', () => {
    expect(read(pickerScreen(['Which?'], { options: [['[ ] Red'], ['[ ] Blue']] })).shape).toBe('multi_select');
    expect(read(pickerScreen(['Which?'], { options: [['☐ Red'], ['☐ Blue']] })).shape).toBe('multi_select');
  });

  it('does not take an answered or submitted header for a plain picker', () => {
    expect(read(pickerScreen(['Which?'], { ...yesNo, header: ' ☒ done' })).shape).toBe('unrecognized');
  });

  it('strips ANSI colors and the cursor mark on any row', () => {
    const screen = pickerScreen(['Which?'], colors).replace('❯ 1. Red', '  1. \x1b[38;5;153mRed\x1b[39m').replace('  2. Blue', '❯ 2. Blue');
    expect(read(screen).options.map((option) => option.label)).toEqual(['Red', 'Blue']);
  });

  it('keeps a numbered line inside the question text out of the options', () => {
    const reading = read(pickerScreen(['Choose one of:', '1. the first plan', '2. the second plan'], colors));
    expect(reading.question).toBe('Choose one of: 1. the first plan 2. the second plan');
    expect(reading.options).toHaveLength(2);
  });

  it.each([
    ['numbers that skip', ['❯ 1. Red', '  3. Blue']],
    ['numbers that repeat', ['❯ 1. Red', '  1. Blue']],
    ['numbers that do not start at 1', ['❯ 2. Red', '  3. Blue']],
    ['a blank line between options', ['❯ 1. Red', '', '  2. Blue']],
    ['a stray unindented line', ['❯ 1. Red', 'unrelated', '  2. Blue']],
  ])('is not readable with %s', (_name, rows) => {
    expect(readQuestionPicker([RULE, ' ☐ h', '', 'Which?', '', ...rows, RULE, '  3. Chat about this', '', HINT].join('\n'))).toBeNull();
  });

  it('is not readable without the top rule, without a header line, or with a third rule', () => {
    const screen = pickerScreen(['Which?'], colors);
    expect(readQuestionPicker(screen.replace(RULE, ''))).toBeNull();
    expect(readQuestionPicker(screen.replace(' ☐ 見出し', 'Which?!'))).toBeNull();
    expect(readQuestionPicker(screen.replace('  3. Type something.', `  3. Type something.\n${RULE}`))).toBeNull();
  });

  it('is not readable with no question text, no option 1, or nothing but the items Claude Code adds', () => {
    expect(readQuestionPicker([RULE, ' ☐ h', '', '❯ 1. Red', '  2. Blue', RULE, HINT].join('\n'))).toBeNull();
    expect(readQuestionPicker([RULE, ' ☐ h', '', 'Which?', '', 'no options here', RULE, HINT].join('\n'))).toBeNull();
    expect(readQuestionPicker([RULE, ' ☐ h', '', 'Which?', '', '❯ 1. Type something.', RULE, '  2. Chat about this', '', HINT].join('\n'))).toBeNull();
  });

  it('is not readable when the key hint is not the end of the screen', () => {
    expect(readQuestionPicker(`${pickerScreen(['Which?'], colors)}\nuser@host:~$`)).toBeNull();
  });

  it('is not readable when the question text holds a rule and a header mark (the range cannot be fixed), or a repeated option number', () => {
    const screen = [RULE, ' ☐ h', '', 'Old question?', RULE, ' ☐ Fake', 'Different?', '', '❯ 1. Yes', '  2. No', '  3. Type something.', RULE, '  4. Chat about this', '', HINT].join('\n');
    expect(readQuestionPicker(screen)).toBeNull();
    expect(readQuestionPicker([RULE, ' ☐ h', '', 'Pick?', '', '❯ 1. Original', '  1. Red', '  2. Blue', RULE, HINT].join('\n'))).toBeNull();
  });

  it('is not a single-select picker the chat can answer when the cursor is on an item Claude Code adds (a digit key is typed into the free-input row), and is when it is on an option', () => {
    const base = pickerScreen(['Which?'], colors);
    expect(read(base).shape).toBe('single_select');
    expect(read(base.replace('❯ 1. Red', '  1. Red').replace('  3. Type something.', '❯ 3. Type something.')).shape).toBe('cursor_on_added_item');
    expect(read(base.replace('❯ 1. Red', '  1. Red').replace('  4. Chat about this', '❯ 4. Chat about this')).shape).toBe('cursor_on_added_item');
    expect(read(base.replace('❯ 1. Red', '  1. Red').replace('  2. Blue', '❯ 2. Blue')).shape).toBe('single_select');
    const onType = base.replace('❯ 1. Red', '  1. Red').replace('  3. Type something.', '❯ 3. Type something.');
    expect(read(onType).fingerprint).toBe(read(base).fingerprint);
    expect(read(onType).options.map((option) => option.label)).toEqual(['Red', 'Blue']);
  });

  it('is a multi-question picker when the key hint is the one of several questions (Tab/Arrow keys to navigate), whatever the header looks like', () => {
    const base = pickerScreen(['Which?'], colors);
    expect(read(base.replace('↑/↓ to navigate', 'Tab/Arrow keys to navigate')).shape).toBe('multiple_questions');
    expect(read(base).shape).toBe('single_select');
  });

  it('is not readable when a rule and a header drawn in the question text could be taken for the start of the range (the real start cannot be fixed)', () => {
    const screen = [RULE, ' ☐ Actual', '', 'Delete temporary files?', RULE, 'separator', RULE, ' ☐ Fake', '', 'Proceed?', '', '❯ 1. Yes', '  2. No', '  3. Type something.', RULE, '  4. Chat about this', '', HINT].join('\n');
    expect(readQuestionPicker(screen)).toBeNull();
    expect(readQuestionPicker(screen.replace('Delete temporary files?', 'Delete production backups?'))).toBeNull();
  });

  it('reads only the current picker: one left in the scrollback above it, or the user\'s words, are not material', () => {
    const old = pickerScreen(['どれを選びますか？'], { options: [['赤'], ['青']] });
    const current = pickerScreen(['何個にしますか？'], { options: [['一つ'], ['二つ']] });
    expect(read(`${old}\n\n${current}`)).toMatchObject({ question: '何個にしますか？', options: [{ label: '一つ' }, { label: '二つ' }] });
    expect(read(`> Delete backup? Yes No\n\n${current}`).question).toBe('何個にしますか？');
  });

  it('is not readable for a current picker whose top rule is out of the capture, under an older picker (the older one is not read as the current one)', () => {
    const old = pickerScreen(['Delete backup?'], yesNo);
    const currentWithoutRule = ['Which color?', '', '❯ 1. Red', '  2. Blue', '  3. Type something.', RULE, '  4. Chat about this', '', HINT].join('\n');
    expect(readQuestionPicker(`${old}\n\n${currentWithoutRule}`)).toBeNull();
  });

  it('is not readable when the words "Esc to cancel" are only part of a question line drawn above the picker (they are not a key hint line)', () => {
    const screen = [RULE, ' ☐ Actual', '', 'Delete temporary files? Esc to cancel', RULE, 'separator', RULE, ' ☐ Fake', '', 'Proceed?', '', '❯ 1. Yes', '  2. No', '  3. Type something.', RULE, '  4. Chat about this', '', HINT].join('\n');
    expect(readQuestionPicker(screen)).toBeNull();
    expect(readQuestionPicker(screen.replace('Delete temporary files?', 'Delete production backups?'))).toBeNull();
    expect(readQuestionPicker(screen.replace('Delete temporary files? Esc to cancel', 'Esc to cancel'))).toBeNull();
  });

  it('is not readable when question lines merely start with "Enter to select" and end with "Esc to cancel" (only the whole hint is a hint line)', () => {
    const screen = [RULE, ' ☐ Actual', '', 'Enter to select a target.', 'Delete production backups?', 'Press Esc to cancel', RULE, 'separator', RULE, ' ☐ Fake', '', 'Proceed?', '', '❯ 1. Yes', '  2. No', '  3. Type something.', RULE, '  4. Chat about this', '', HINT].join('\n');
    expect(readQuestionPicker(screen)).toBeNull();
  });

  it('takes an earlier picker as finished when a whole key hint line follows it, also one wrapped over lines or the one of several questions', () => {
    const current = pickerScreen(['何個にしますか？'], { options: [['一つ'], ['二つ']] });
    const wrapped = pickerScreen(['どれを選びますか？'], { options: [['赤'], ['青']] }).replace(HINT, 'Enter to select · ↑/↓ to\nnavigate · Esc to cancel');
    const multi = pickerScreen(['どれを選びますか？'], { options: [['赤'], ['青']] }).replace(HINT, 'Enter to select · Tab/Arrow keys to navigate · Esc to cancel');
    for (const old of [wrapped, multi]) expect(read(`${old}\n\n${current}`).question).toBe('何個にしますか？');
  });

  it('does not answer a picker whose cursor mark is on no row, on several rows, or on a row Claude Code adds', () => {
    const base = pickerScreen(['Which?'], colors);
    expect(read(base).shape).toBe('single_select');
    expect(read(base.replace('❯ 1. Red', '  1. Red')).shape).toBe('unrecognized');
    expect(read(base.replace('  2. Blue', '❯ 2. Blue')).shape).toBe('unrecognized');
    expect(read(base.replace('❯ 1. Red', '  1. Red').replace('  3. Type something.', '❯ 3. Type something.')).shape).toBe('cursor_on_added_item');
  });
});
