import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { pickerShowsQuestion, readQuestionPicker, type PickerReading } from './pickerReader';
import type { InteractionContent } from '../notifications/interactionContent';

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
}

/** A picker as Claude Code 2.1.263 draws it (see the fixtures), built from its parts. */
function pickerScreen(question: string[], { header = ' ☐ 見出し', options, added = 'both' }: ScreenOptions): string {
  const rows = options.flatMap((lines, index) => [`${index === 0 ? '❯' : ' '} ${index + 1}. ${lines[0]}`.replace(/^ {2}/, '  '), ...lines.slice(1).map((line) => `     ${line}`)]);
  const typeRow = `  ${options.length + 1}. Type something.`;
  const chatRow = `  ${options.length + 2}. Chat about this`;
  const tail = added === 'both' ? [typeRow, RULE, chatRow] : added === 'type' ? [typeRow, RULE] : [RULE];
  return [RULE, header, '', ...question, '', ...rows, ...tail, '', HINT].join('\n');
}

const content = (question: string, options: Array<string | { label: string; description: string }>, extra: Partial<InteractionContent['questions'][number]> = {}): InteractionContent => ({
  toolName: 'AskUserQuestion',
  questions: [{ question, multiSelect: false, options: options.map((option) => (typeof option === 'string' ? { label: option } : option)), ...extra }],
});

function read(screen: string): PickerReading {
  const reading = readQuestionPicker(screen);
  if (!reading) throw new Error('picker not readable');
  return reading;
}

describe('readQuestionPicker on real screens', () => {
  it('reads the 80x24 fixture: the question, three labels with their descriptions kept apart, and drops the two items Claude Code adds', () => {
    expect(read(fixture('blocked-ask-80x24.txt'))).toEqual({
      question: 'あなたの好きな色はどれですか？',
      options: [
        { number: 1, label: '赤', description: '情熱的で暖かい色' },
        { number: 2, label: '青', description: '落ち着いた涼しげな色' },
        { number: 3, label: '緑', description: '自然を感じる穏やかな色' },
      ],
    });
  });

  it('reads the 120x50 fixture whose scrollback holds earlier prompts, answers and a declined question', () => {
    const reading = read(fixture('blocked-ask-120x50.txt'));
    expect(reading.question).toBe('あなたの好きな季節はどれですか？');
    expect(reading.options.map((option) => [option.label, option.description])).toEqual([['春', '桜や新緑の季節'], ['夏', '海や祭りの季節'], ['秋', '紅葉や実りの季節']]);
  });

  it('matches the held question by its labels and descriptions, and not by labels alone when the screen shows a description the held option lacks', () => {
    const reading = read(fixture('blocked-ask-80x24.txt'));
    expect(pickerShowsQuestion(reading, content('あなたの好きな色はどれですか？', [
      { label: '赤', description: '情熱的で暖かい色' }, { label: '青', description: '落ち着いた涼しげな色' }, { label: '緑', description: '自然を感じる穏やかな色' },
    ]))).toBe(true);
    expect(pickerShowsQuestion(reading, content('あなたの好きな色はどれですか？', ['赤', '青', '緑']))).toBe(false);
  });

  it('does not match when a description is missing from the held option, differs, an option is another, or the question is another', () => {
    const reading = read(fixture('blocked-ask-80x24.txt'));
    expect(pickerShowsQuestion(reading, content('あなたの好きな色はどれですか？', [{ label: '赤', description: '別の説明' }, { label: '青', description: '落ち着いた涼しげな色' }, { label: '緑', description: '自然を感じる穏やかな色' }]))).toBe(false);
    expect(pickerShowsQuestion(reading, content('あなたの好きな色はどれですか？', [{ label: '赤', description: '情熱的で暖かい色' }, { label: '青', description: '落ち着いた涼しげな色' }, { label: '黄', description: '自然を感じる穏やかな色' }]))).toBe(false);
    expect(pickerShowsQuestion(reading, content('どのくらいの量にしますか？', ['赤', '青', '緑']))).toBe(false);
  });

  it('is not readable from the other fixtures (no picker)', () => {
    for (const name of ['idle-80x24.txt', 'working-120x50.txt', 'blocked-perm-80x24.txt', 'blocked-perm-120x50.txt']) expect(readQuestionPicker(fixture(name))).toBeNull();
  });
});

describe('readQuestionPicker shapes', () => {
  const colors = { options: [['Red'], ['Blue']] };

  const WIDE_LINE = '日'.repeat(30); // 60 columns: as wide as the rule
  const WORDS = 'alpha beta gamma delta epsilon zeta eta theta iota kappa'; // 55 columns, a cut between words

  it('joins a question wrapped between words with a space, and one wrapped inside a run of wide characters with nothing', () => {
    const wide = read(pickerScreen([WIDE_LINE, '日本語です。'], { options: [['はい'], ['いいえ']] }));
    expect(wide.question).toBe(`${WIDE_LINE}日本語です。`);
    expect(pickerShowsQuestion(wide, content(`${WIDE_LINE}日本語です。`, ['はい', 'いいえ']))).toBe(true);
    expect(pickerShowsQuestion(wide, content(`${WIDE_LINE} 日本語です。`, ['はい', 'いいえ']))).toBe(false);
    const words = read(pickerScreen([WORDS, 'lambda mu'], { options: [['Yes'], ['No']] }));
    expect(pickerShowsQuestion(words, content(`${WORDS} lambda mu`, ['Yes', 'No']))).toBe(true);
    expect(pickerShowsQuestion(words, content(`${WORDS}lambda mu`, ['Yes', 'No']))).toBe(false);
  });

  it('is not readable when a line runs to the edge inside a word of narrow characters (a cut and a break between words look the same)', () => {
    expect(readQuestionPicker(pickerScreen(['x'.repeat(60), 'tail'], { options: [['Yes'], ['No']] }))).toBeNull();
    expect(readQuestionPicker(pickerScreen(['Which?'], { options: [['Yes', 'y'.repeat(54), 'more'], ['No']] }))).toBeNull();
  });

  it('keeps a label and its description apart by the row they are drawn on, and joins a wrapped description', () => {
    const reading = read(pickerScreen(['Which?'], { options: [['Short', 'first part of the text', 'second part'], ['Other']] }));
    expect(reading.options).toEqual([{ number: 1, label: 'Short', description: 'first part of the text second part' }, { number: 2, label: 'Other', description: null }]);
  });

  it('is not readable when a label might have wrapped onto the next line (the indent is the same as a description\'s)', () => {
    expect(readQuestionPicker(pickerScreen(['Which?'], { options: [['日'.repeat(28), '本'], ['No']] }))).toBeNull();
    expect(readQuestionPicker(pickerScreen(['Which?'], { options: [['word '.repeat(11).trim(), 'tail'], ['No']] }))).toBeNull();
  });

  it('reads the items added after the options in every form Claude Code might draw them', () => {
    for (const added of ['both', 'type', 'none'] as const) expect(read(pickerScreen(['Which?'], { ...colors, added })).options).toHaveLength(2);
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

  it('is not readable with no question text or no option 1', () => {
    expect(readQuestionPicker([RULE, ' ☐ h', '', '❯ 1. Red', '  2. Blue', RULE, HINT].join('\n'))).toBeNull();
    expect(readQuestionPicker([RULE, ' ☐ h', '', 'Which?', '', 'no options here', RULE, HINT].join('\n'))).toBeNull();
  });

  it('is not readable when the key hint is not the end of the screen', () => {
    expect(readQuestionPicker(`${pickerScreen(['Which?'], colors)}\nuser@host:~$`)).toBeNull();
  });
});

describe('pickerShowsQuestion does not take another question for the held one (the review examples)', () => {
  const yesNo = [['Yes'], ['No']];

  it('different questions that share their first 20 letters', () => {
    const reading = read(pickerScreen(['Should I also update the docs?'], { options: yesNo }));
    expect(pickerShowsQuestion(reading, content('Should I also update the tests?', ['Yes', 'No']))).toBe(false);
    expect(pickerShowsQuestion(reading, content('Should I also update the docs?', ['Yes', 'No']))).toBe(true);
  });

  it('a short held question that is contained in the longer one on screen', () => {
    const reading = read(pickerScreen(['Should I continue with the migration?'], { options: yesNo }));
    expect(pickerShowsQuestion(reading, content('Continue?', ['Yes', 'No']))).toBe(false);
    const shortOnScreen = read(pickerScreen(['Continue?'], { options: yesNo }));
    expect(pickerShowsQuestion(shortOnScreen, content('Should I continue with the migration?', ['Yes', 'No']))).toBe(false);
  });

  it('the same options in another order (a number would choose the other one)', () => {
    const reading = read(pickerScreen(['Which database should we use for X?'], { options: [['MySQL'], ['Postgres']] }));
    expect(pickerShowsQuestion(reading, content('Which database should we use for X?', ['Postgres', 'MySQL']))).toBe(false);
    expect(pickerShowsQuestion(reading, content('Which database should we use for X?', ['MySQL', 'Postgres']))).toBe(true);
  });

  it('a short held label that is only part of a description or another label', () => {
    const reading = read(pickerScreen(['Book it?'], { options: [['Booking', 'OK to proceed now'], ['Later']] }));
    expect(pickerShowsQuestion(reading, content('Book it?', ['OK', 'Later']))).toBe(false);
    expect(pickerShowsQuestion(reading, content('Book it?', ['Now', 'Later']))).toBe(false);
  });

  it('options that differ only by a symbol or an emoji', () => {
    const reading = read(pickerScreen(['Rate it'], { options: [['👍'], ['👎']] }));
    expect(pickerShowsQuestion(reading, content('Rate it', ['👍', '👎']))).toBe(true);
    expect(pickerShowsQuestion(reading, content('Rate it', ['👎', '👍']))).toBe(false);
    expect(pickerShowsQuestion(read(pickerScreen(['Pick'], { options: [['C++'], ['C#']] })), content('Pick', ['C', 'C']))).toBe(false);
  });

  it('a different number of options', () => {
    const reading = read(pickerScreen(['Which?'], { options: [['A'], ['B'], ['C']] }));
    expect(pickerShowsQuestion(reading, content('Which?', ['A', 'B']))).toBe(false);
    expect(pickerShowsQuestion(reading, content('Which?', ['A', 'B', 'C', 'D']))).toBe(false);
  });

  it('a picker left in the scrollback above the current one', () => {
    const old = pickerScreen(['どれを選びますか？'], { options: [['赤'], ['青']] });
    const current = pickerScreen(['何個にしますか？'], { options: [['一つ'], ['二つ']] });
    const reading = read(`${old}\n\n${current}`);
    expect(pickerShowsQuestion(reading, content('どれを選びますか？', ['赤', '青']))).toBe(false);
    expect(pickerShowsQuestion(reading, content('何個にしますか？', ['一つ', '二つ']))).toBe(true);
  });

  it('what the user said above the current picker', () => {
    const screen = ['> Delete backup? Yes No', '', pickerScreen(['Which color?'], { options: [['Red'], ['Blue']] })].join('\n');
    const reading = read(screen);
    expect(pickerShowsQuestion(reading, content('Delete backup?', ['Yes', 'No']))).toBe(false);
    expect(pickerShowsQuestion(reading, content('Which color?', ['Red', 'Blue']))).toBe(true);
  });

  it('a current picker whose top rule is out of the capture, under an older picker (the older one is not read as the current one)', () => {
    const old = pickerScreen(['Delete backup?'], { options: [['Yes'], ['No']] });
    const currentWithoutRule = ['Which color?', '', '❯ 1. Red', '  2. Blue', '  3. Type something.', RULE, '  4. Chat about this', '', HINT].join('\n');
    expect(readQuestionPicker(`${old}\n\n${currentWithoutRule}`)).toBeNull();
  });

  it('a held question of several questions is compared by its first one', () => {
    const reading = read(pickerScreen(['First?'], { options: yesNo, header: ' ← ☐ A  ☐ B  ✔ Submit →' }));
    const two = content('First?', ['Yes', 'No']);
    two.questions.push({ question: 'Second?', multiSelect: false, options: [{ label: 'x' }] });
    expect(pickerShowsQuestion(reading, two)).toBe(true);
  });
});

describe('pickerShowsQuestion keeps whitespace and the label / description line (the review examples)', () => {
  const yesNo = [['Yes'], ['No']];

  it('whitespace inside a label is part of it: /ab and /a b are different options', () => {
    const reading = read(pickerScreen(['Choose path'], { options: [['/a b'], ['/ab']] }));
    expect(pickerShowsQuestion(reading, content('Choose path', ['/ab', '/a b']))).toBe(false);
    expect(pickerShowsQuestion(reading, content('Choose path', ['/a b', '/ab']))).toBe(true);
    expect(pickerShowsQuestion(read(pickerScreen(['Choose  the\u3000path '], { options: yesNo })), content('Choose the path', ['Yes', 'No']))).toBe(true);
  });

  it('a label cut from its description is another option: Delete + backups is not Delete backups', () => {
    const reading = read(pickerScreen(['Which action?'], { options: [['Delete', 'backups'], ['Keep']] }));
    expect(pickerShowsQuestion(reading, content('Which action?', ['Delete backups', 'Keep']))).toBe(false);
    expect(pickerShowsQuestion(reading, content('Which action?', [{ label: 'Delete', description: 'backups' }, 'Keep']))).toBe(true);
  });

  it('a description the held option has must be on screen, and one the held option lacks must not be', () => {
    expect(pickerShowsQuestion(read(pickerScreen(['Proceed?'], { options: yesNo })), content('Proceed?', [{ label: 'Yes', description: 'Only staging' }, 'No']))).toBe(false);
    expect(pickerShowsQuestion(read(pickerScreen(['Proceed?'], { options: [['Yes', 'Only staging'], ['No']] })), content('Proceed?', ['Yes', 'No']))).toBe(false);
  });

  it('a question that ends in an ellipsis is its own text: no cut-short reading, however much of the held question it starts', () => {
    const long = 'Should we delete the archived database backups for staging or production?';
    expect(pickerShowsQuestion(read(pickerScreen(['Deploy to production…'], { options: yesNo })), content('Deploy to production?', ['Yes', 'No']))).toBe(false);
    expect(pickerShowsQuestion(read(pickerScreen(['Deploy to production...'], { options: yesNo })), content('Deploy to production?', ['Yes', 'No']))).toBe(false);
    expect(pickerShowsQuestion(read(pickerScreen([`${long.slice(0, 55)}…`], { options: yesNo })), content(long, ['Yes', 'No']))).toBe(false);
    expect(pickerShowsQuestion(read(pickerScreen([long.slice(0, 50)], { options: yesNo })), content(long, ['Yes', 'No']))).toBe(false);
    expect(pickerShowsQuestion(read(pickerScreen([`${long.slice(0, 55)}…`], { options: yesNo })), content(`${long.slice(0, 55)}…`, ['Yes', 'No']))).toBe(true);
  });

  it('is not readable when the question text holds a rule and a header mark (the range cannot be fixed)', () => {
    const screen = [RULE, ' ☐ h', '', 'Old question?', RULE, ' ☐ Fake', 'Different?', '', '❯ 1. Yes', '  2. No', '  3. Type something.', RULE, '  4. Chat about this', '', HINT].join('\n');
    expect(readQuestionPicker(screen)).toBeNull();
    expect(readQuestionPicker([RULE, ' ☐ h', '', ' ☐ Fake', 'Different?', '', '❯ 1. Yes', '  2. No', RULE, HINT].join('\n'))).toBeNull();
  });

  it('is not readable with a repeated option number inside the options', () => {
    expect(readQuestionPicker([RULE, ' ☐ h', '', 'Pick?', '', '❯ 1. Original', '  1. Red', '  2. Blue', RULE, HINT].join('\n'))).toBeNull();
  });
});

