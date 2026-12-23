import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { pickerBlocker } from '../notifications/pickerScreen';
import { readQuestionPicker } from './pickerReader';
import { classifyQuestionScreen } from './questionScreen';

const DIR = path.resolve(__dirname, '../../../../shared/src/__fixtures__/claude-2.1.356');
const fixture = (name: string): string => fs.readFileSync(path.join(DIR, `${name}.txt`), 'utf8');
const read = (screen: string) => {
  expect(classifyQuestionScreen(screen)).toBe('picker');
  const reading = readQuestionPicker(screen);
  if (!reading) throw new Error('not readable');
  return { ...reading, blocker: pickerBlocker(reading) };
};

describe('the Ask panel of Claude Code 2.1.356 (real screens)', () => {
  it('reads a plain question, which a digit answers', () => {
    expect(read(fixture('blocked-ask-100'))).toMatchObject({
      header: '好きな色', question: '好きな色は？', shape: 'single_select', blocker: null,
      options: [
        { number: 1, label: '赤', description: '情熱的で力強い、暖かみのある色' },
        { number: 2, label: '青', description: '落ち着きと清涼感のある色' },
        { number: 3, label: '緑', description: '自然を思わせる、安らぎのある色' },
      ],
    });
  });

  it('reads the same long question at two widths, without the bars and the cuts', () => {
    const wide = read(fixture('blocked-ask-long-100'));
    const narrow = read(fixture('blocked-ask-long-44'));
    expect(wide.question).toBe('来週の連休に三日間の自由な時間が取れて、天候にも恵まれ、予算や移動手段についても特に大きな制約がないと仮定した場合、日頃の疲れをしっかり癒やしながら心に残る思い出も作れる過ごし方として、あなたが最も魅力的だと感じるものは次のうちどれですか？');
    expect(narrow.question).toBe(wide.question);
    expect(narrow.options).toEqual(wide.options);
    expect([wide.blocker, narrow.blocker]).toEqual([null, null]);
  });

  it('is not answered by a digit while the cursor is on the added item, and has the same fingerprint wherever the cursor is', () => {
    const added = read(fixture('blocked-ask-cursor-added-100'));
    expect(added.blocker).toBe('cursor_on_free_input');
    expect(added.fingerprint).toBe(read(fixture('blocked-ask-100')).fingerprint);
    expect(read(fixture('blocked-ask-100').replace('2. 青', '2. 黒')).fingerprint).not.toBe(added.fingerprint);
  });

  it.each([
    ['blocked-ask-multiselect-100', 'multi_select'], ['blocked-ask-multiselect-cursor-added-100', 'multi_select'],
    ['blocked-ask-questions-1-44', 'multiple_questions'], ['blocked-ask-questions-2-44', 'multiple_questions'], ['blocked-ask-questions-submit-44', 'multiple_questions'],
  ])('%s is not answered from the chat: %s', (name, blocker) => {
    expect(read(fixture(name)).blocker).toBe(blocker);
  });

  it('reads a key hint and an added item that a narrow pane broke over two lines', () => {
    const screen = fixture('blocked-ask-100').replace('navigate · enter', 'navigate ·\n  enter').replace('Type something else', 'Type something\n       else');
    expect(read(screen)).toMatchObject({ blocker: null, options: [{ label: '赤' }, { label: '青' }, { label: '緑', description: '自然を思わせる、安らぎのある色' }] });
  });

  it('is not a picker on a permission prompt or an idle screen, nor once a shell is under it', () => {
    for (const name of ['blocked-perm-44', 'idle-100']) {
      expect(classifyQuestionScreen(fixture(name))).toBe('not_picker');
      expect(readQuestionPicker(fixture(name))).toBeNull();
    }
    expect(classifyQuestionScreen(`${fixture('blocked-ask-100').trimEnd()}\nuser@host:~/repo$`)).toBe('not_picker');
  });
});

describe('an Ask panel that is not as it should be', () => {
  const base = fixture('blocked-ask-100');
  it.each([
    ['no top rule', base.replace(/^─{10,}$/m, '')],
    ['no header', base.replace('  Ask · 好きな色', '  好きな色')],
    ['a number missing', base.replace('    2. 青', '    3. 青')],
    ['something else between the rows', base.replace('    2. 青', '  ???\n    2. 青')],
    ['no question', base.replace('  好きな色は？\n', '')],
  ])('%s: not readable', (_name, screen) => { expect(readQuestionPicker(screen)).toBeNull(); });

  it.each([
    ['no cursor', base.replace('❯ 1. 赤', '  1. 赤')],
    ['two cursors', base.replace('    2. 青', '  ❯ 2. 青')],
    ['text typed into the added item', base.replace('Type something else', '紫')],
  ])('%s: a digit does not answer it', (_name, screen) => { expect(read(screen).blocker).toBe('screen_unreadable'); });

  it('is not misled by a rule and a header drawn in the question', () => {
    expect(read(base.replace('  好きな色は？', `  │ ${'─'.repeat(40)}\n  │ Ask · にせもの\n  │ 1. どれ？`)).header).toBe('好きな色');
  });
});
