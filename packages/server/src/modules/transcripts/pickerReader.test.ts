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
  it('reads the 80x24 fixture: question, three options with their descriptions, and drops the two items Claude Code adds', () => {
    expect(read(fixture('blocked-ask-80x24.txt'))).toEqual({
      question: 'あなたの好きな色はどれですか？',
      options: [
        { number: 1, text: '赤 情熱的で暖かい色' },
        { number: 2, text: '青 落ち着いた涼しげな色' },
        { number: 3, text: '緑 自然を感じる穏やかな色' },
      ],
    });
  });

  it('reads the 120x50 fixture whose scrollback holds earlier prompts, answers and a declined question', () => {
    const reading = read(fixture('blocked-ask-120x50.txt'));
    expect(reading.question).toBe('あなたの好きな季節はどれですか？');
    expect(reading.options.map((option) => option.text)).toEqual(['春 桜や新緑の季節', '夏 海や祭りの季節', '秋 紅葉や実りの季節']);
  });

  it('matches the held question by its labels and descriptions, and not by labels alone when the screen shows a description the held option lacks', () => {
    const reading = read(fixture('blocked-ask-80x24.txt'));
    expect(pickerShowsQuestion(reading, content('あなたの好きな色はどれですか？', [
      { label: '赤', description: '情熱的で暖かい色' }, { label: '青', description: '落ち着いた涼しげな色' }, { label: '緑', description: '自然を感じる穏やかな色' },
    ]))).toBe(true);
    expect(pickerShowsQuestion(reading, content('あなたの好きな色はどれですか？', ['赤', '青', '緑']))).toBe(false);
  });

  it('does not match when a description differs, an option is another, or the question is another', () => {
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

  it('joins a wrapped question and a wrapped label, and tells the description apart only by joining it', () => {
    const screen = pickerScreen(['データの保存先をどのように決め', 'るか、方針を教えてください。'], { options: [['既存のデータベースに保存す', 'るテーブルを追加する'], ['新しいファイルとして保存する']] });
    const reading = read(screen);
    expect(reading.question).toBe('データの保存先をどのように決め るか、方針を教えてください。');
    expect(pickerShowsQuestion(reading, content('データの保存先をどのように決めるか、方針を教えてください。', ['既存のデータベースに保存するテーブルを追加する', '新しいファイルとして保存する']))).toBe(true);
  });

  it('reads the items added after the options in every form Claude Code might draw them', () => {
    for (const added of ['both', 'type', 'none'] as const) expect(read(pickerScreen(['Which?'], { ...colors, added })).options).toHaveLength(2);
  });

  it('strips ANSI colors and the cursor mark on any row', () => {
    const screen = pickerScreen(['Which?'], colors).replace('❯ 1. Red', '  1. \x1b[38;5;153mRed\x1b[39m').replace('  2. Blue', '❯ 2. Blue');
    expect(read(screen).options.map((option) => option.text)).toEqual(['Red', 'Blue']);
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

describe('pickerShowsQuestion when the screen cuts the question short', () => {
  const LONG = 'Which strategy should the importer use for the large files, given the memory limit and the deadline?';
  const shownAs = (text: string): PickerReading => read(pickerScreen([text], { options: [['Stream'], ['Batch']] }));

  it('matches the start of the question once it is 40 characters or 80% of it', () => {
    expect(pickerShowsQuestion(shownAs(`${LONG.slice(0, 60)}…`), content(LONG, ['Stream', 'Batch']))).toBe(true);
    const shortQuestion = 'Which mode should the importer use now?';
    expect(pickerShowsQuestion(shownAs(`${shortQuestion.slice(0, 33)}…`), content(shortQuestion, ['Stream', 'Batch']))).toBe(true);
  });

  it('does not match a short stub, a start that differs, or a cut question that is not the start of the held one', () => {
    expect(pickerShowsQuestion(shownAs(`${LONG.slice(0, 15)}…`), content(LONG, ['Stream', 'Batch']))).toBe(false);
    expect(pickerShowsQuestion(shownAs(`${LONG.slice(0, 50).replace('strategy', 'method  ')}…`), content(LONG, ['Stream', 'Batch']))).toBe(false);
    expect(pickerShowsQuestion(shownAs(`${LONG.slice(10, 70)}…`), content(LONG, ['Stream', 'Batch']))).toBe(false);
    expect(pickerShowsQuestion(shownAs('…'), content(LONG, ['Stream', 'Batch']))).toBe(false);
  });

  it('does not match a text with no ellipsis that is only a prefix', () => {
    expect(pickerShowsQuestion(shownAs(LONG.slice(0, 80)), content(LONG, ['Stream', 'Batch']))).toBe(false);
  });
});
