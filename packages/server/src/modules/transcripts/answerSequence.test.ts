import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { askStepIndex, isReviewOf } from '../notifications/askStep';
import type { InteractionContent } from '../notifications/interactionContent';
import { runAnswerSequence } from './answerSequence';
import { FakeAskPanel } from './fakeAskPanel';
import { readQuestionPicker } from './pickerReader';

const question = (header: string, text: string, labels: string[], multiSelect = false, describe = (label: string) => `${label}を選ぶ`) =>
  ({ header, question: text, multiSelect, options: labels.map((label) => ({ label, description: describe(label) })) });
const three: InteractionContent = { toolName: 'AskUserQuestion', questions: [
  question('季節', '好きな季節は？', ['春', '夏', '秋']), question('飲み物', '好きな飲み物は？', ['コーヒー', 'お茶', '水'], true), question('時間帯', '好きな時間帯は？', ['朝', '夜']),
] };
const one: InteractionContent = { toolName: 'AskUserQuestion', questions: [three.questions[1]] };

const DIR = path.resolve(__dirname, '../../../../shared/src/__fixtures__/claude-2.1.356');
const stepOf = (screen: string) => readQuestionPicker(screen)?.step ?? null;
const fixture = (name: string) => stepOf(fs.readFileSync(path.join(DIR, `blocked-ask-${name}.txt`), 'utf8'))!;

function run(panel: FakeAskPanel, answers: number[][]) {
  return runAnswerSequence({ read: async () => (panel.submitted ? null : stepOf(panel.render())), press: async (key) => panel.press(key), wait: async () => undefined, isCurrent: () => true }, panel.content, answers);
}

describe('the steps of real screens (Claude Code 2.1.356)', () => {
  it.each([['tabs-1-80', 0], ['tabs-2-80', 1], ['tabs-2-checked-80', 1], ['tabs-3-80', 2], ['tabs-1-answered-80', 0], ['tabs-review-80', 3]])('%s is question %i', (name, index) => {
    expect(askStepIndex(fixture(name), three)).toBe(index);
  });

  it('reads what is checked, where the cursor is, and the review', () => {
    expect(fixture('tabs-2-checked-80')).toMatchObject({ options: [{ isChecked: false }, { isChecked: true }, { isChecked: true }], cursor: 'option', isFreeInputEmpty: true, hasTabs: true });
    expect(fixture('multiselect-button-80')).toMatchObject({ options: [{ isChecked: true }, { isChecked: false }, { isChecked: true }], cursor: 'button', hasTabs: false });
    expect(fixture('multiselect-cursor-added-100')).toMatchObject({ cursor: 'free_input' });
    expect(fixture('tabs-review-80')).toEqual({ kind: 'review', header: '季節飲み物時間帯Submit', summary: '季節:夏飲み物:お茶,水時間帯:夜' });
  });

  it('takes the review for the answers it lists, in whatever order the boxes were checked, and for no others', () => {
    const summary = '季節:夏飲み物:水,コーヒー時間帯:夜';
    expect(isReviewOf(summary, three, [[2], [1, 3], [2]])).toBe(true);
    for (const answers of [[[1], [1, 3], [2]], [[2], [1], [2]], [[2], [3], [2]], [[2], [1, 2, 3], [2]], [[2], [1, 2], [2]], [[2], [1, 3], [1]]]) expect(isReviewOf(summary, three, answers)).toBe(false);
  });

  it('reads names the review quotes, and does not take one that holds a comma for two others', () => {
    const labels = (multi: string[]): InteractionContent => ({ toolName: 'AskUserQuestion', questions: [question('はい/いいえ', 'q', ['はい', 'いいえ']), question('複数選択', 'r', multi, true)] });
    const real = fixture('review-quoted-80');
    if (real.kind !== 'review') throw new Error('not a review');
    expect(isReviewOf(real.summary, labels(['a, b', 'plain', 'say "hi", ok', 'x"y']), [[1], [1, 2, 3, 4]])).toBe(true);
    expect(isReviewOf('はい/いいえ:はい複数選択:"A,B"', labels(['A', 'B', 'A, B']), [[1], [3]])).toBe(true);
    expect(isReviewOf('はい/いいえ:はい複数選択:"A,B"', labels(['A', 'B', 'A, B']), [[1], [1, 2]])).toBe(false);
  });

  it('reads a header that a narrow pane broke over lines', () => {
    expect(fixture('headers-wrapped-44')).toMatchObject({ header: 'データベース移行エラー処理方針リリース時期通知先チームSubmit', text: 'エラー処理方針はどれを採用しますか？（複数選択可）', isMultiSelect: true });
  });

  it('does not take a question for another whose text, options or kind differ', () => {
    const changed = (edit: (content: InteractionContent) => void) => { const copy = structuredClone(three); edit(copy); return askStepIndex(fixture('tabs-1-80'), copy); };
    expect(changed((content) => { content.questions[0].question = '嫌いな季節は？'; })).toBeNull();
    expect(changed((content) => { content.questions[0].options.reverse(); })).toBeNull();
    expect(changed((content) => { content.questions[0].multiSelect = true; })).toBeNull();
    expect(changed((content) => { content.questions[1].header = '食べ物'; })).toBeNull();
    expect(changed((content) => { content.questions[2] = { ...content.questions[0], header: '時間帯' }; })).toBeNull();
  });
});

describe('runAnswerSequence', () => {
  it('answers every question, and submits the reviewed answers', async () => {
    const panel = new FakeAskPanel(three);
    expect(await run(panel, [[2], [1, 3], [1]])).toEqual({ kind: 'sent' });
    expect(panel.submitted).toEqual([[2], [1, 3], [1]]);
    expect(panel.pressed).toEqual(['2', '1', '3', 'Right', '1', '1']);
  });

  it('starts over from the first question wherever the terminal was left, and undoes what was checked there', async () => {
    const panel = new FakeAskPanel(three);
    for (const key of ['3', '3', '1', 'Right', '2'] as const) panel.press(key);
    expect(panel.tab).toBe(3);
    expect(await run(panel, [[1], [2, 3], [2]])).toEqual({ kind: 'sent' });
    // 3 was checked before the run and 2 by it: the terminal lists them in that order.
    expect(panel.submitted).toEqual([[1], [3, 2], [2]]);
  });

  it('answers a lone multi-select question by its Submit button', async () => {
    const panel = new FakeAskPanel(one);
    expect(await run(panel, [[2]])).toEqual({ kind: 'sent' });
    expect(panel.submitted).toEqual([[2]]);
    expect(panel.pressed).toEqual(['2', 'Right', 'Enter']);
  });

  it('works on long texts wrapped in a narrow pane', async () => {
    const long = (n: number) => `長い文章${n}`.repeat(12);
    const content: InteractionContent = { toolName: 'AskUserQuestion', questions: [question('甲', long(1), ['a', 'b'], false, () => long(2)), question('乙', long(3), ['c', 'd'], true, () => long(4))] };
    const panel = new FakeAskPanel(content, 40);
    expect(await run(panel, [[2], [1, 2]])).toEqual({ kind: 'sent' });
    expect(panel.submitted).toEqual([[2], [1, 2]]);
  });

  it('presses nothing when the screen is not one of the questions, or something was typed into the free input', async () => {
    expect(await runAnswerSequence({ read: async () => null, press: async () => { throw new Error('pressed'); }, wait: async () => undefined, isCurrent: () => true }, three, [[1], [1], [1]])).toEqual({ kind: 'stopped', hasPressed: false });
    const panel = new FakeAskPanel(three);
    panel.row = 3;
    panel.typed = '冬';
    expect(await run(panel, [[1], [1], [1]])).toEqual({ kind: 'stopped', hasPressed: false });
    expect(panel.pressed).toEqual([]);
  });

  it('moves the cursor off the button and the empty free input before it types a digit', async () => {
    const lone = new FakeAskPanel(one);
    for (const key of ['1', 'Right'] as const) lone.press(key);
    expect(await run(lone, [[3]])).toEqual({ kind: 'sent' });
    expect([lone.submitted, lone.typed]).toEqual([[[3]], '']);
    const panel = new FakeAskPanel(three);
    panel.press('1');
    panel.row = 3;
    expect(await run(panel, [[2], [2], [2]])).toEqual({ kind: 'sent' });
    expect([panel.submitted, panel.typed]).toEqual([[[2], [2], [2]], '']);
  });

  it('stops when the cursor is moved to the free input between two check boxes, before a digit is typed there', async () => {
    const panel = new FakeAskPanel(three);
    panel.press('1'); panel.press('Left');
    const press = panel.press.bind(panel);
    panel.press = (key) => { press(key); if (panel.tab === 1 && key === '1') panel.row = 3; };
    expect(await run(panel, [[1], [1, 2], [1]])).toEqual({ kind: 'stopped', hasPressed: true });
    expect([panel.typed, panel.submitted]).toEqual(['', null]);
  });

  it('presses no key once the question is over', async () => {
    const panel = new FakeAskPanel(three);
    const result = await runAnswerSequence({ read: async () => stepOf(panel.render()), press: async (key) => panel.press(key), wait: async () => undefined, isCurrent: () => panel.pressed.length < 2 }, three, [[1], [1, 2], [1]]);
    expect(result).toEqual({ kind: 'stopped', hasPressed: true });
    expect(panel.pressed).toHaveLength(2);
  });

  it('stops without submitting when a key is not seen to work, and can be run again', async () => {
    const panel = new FakeAskPanel(three);
    panel.onKey = (key) => key !== '3';
    expect(await run(panel, [[1], [3], [1]])).toEqual({ kind: 'stopped', hasPressed: true });
    expect(panel.submitted).toBeNull();
    expect(panel.pressed).toEqual(['1', '3']);
    panel.onKey = () => true;
    expect(await run(panel, [[1], [3], [1]])).toEqual({ kind: 'sent' });
    expect(panel.submitted).toEqual([[1], [3], [1]]);
  });

  it('does not submit a review that lists other answers (somebody pressed keys in the terminal meanwhile)', async () => {
    const panel = new FakeAskPanel(three);
    panel.onKey = (key) => { if (key === 'Right') panel.chosen[0] = [3]; return true; };
    expect(await run(panel, [[1], [1], [1]])).toEqual({ kind: 'stopped', hasPressed: true });
    expect(panel.submitted).toBeNull();
  });

  it('stops when the panel is closed halfway', async () => {
    const panel = new FakeAskPanel(three);
    let reads = 0;
    const result = await runAnswerSequence({ read: async () => ((reads += 1) > 3 ? null : stepOf(panel.render())), press: async (key) => panel.press(key), wait: async () => undefined, isCurrent: () => true }, three, [[1], [1], [1]]);
    expect(result).toEqual({ kind: 'stopped', hasPressed: true });
  });
});
