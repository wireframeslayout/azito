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
  return runAnswerSequence({ read: async () => (panel.submitted ? null : stepOf(panel.render())), press: async (key) => panel.press(key), wait: async () => undefined }, panel.content, answers);
}

describe('the steps of real screens (Claude Code 2.1.356)', () => {
  it.each([['tabs-1-80', 0], ['tabs-2-80', 1], ['tabs-2-checked-80', 1], ['tabs-3-80', 2], ['tabs-1-answered-80', 0], ['tabs-review-80', 3]])('%s is question %i', (name, index) => {
    expect(askStepIndex(fixture(name), three)).toBe(index);
  });

  it('reads what is checked, where the cursor is, and the review', () => {
    expect(fixture('tabs-2-checked-80')).toMatchObject({ options: [{ isChecked: false }, { isChecked: true }, { isChecked: true }], cursor: 'option', isFreeInputEmpty: true, hasTabs: true });
    expect(fixture('multiselect-button-80')).toMatchObject({ options: [{ isChecked: true }, { isChecked: false }, { isChecked: true }], cursor: 'button', hasTabs: false });
    expect(fixture('multiselect-cursor-added-100')).toMatchObject({ cursor: 'free_input' });
    expect(fixture('tabs-review-80')).toEqual({ kind: 'review', summary: '季節:夏飲み物:お茶,水時間帯:夜' });
  });

  it('takes the review for the answers it lists, in whatever order the boxes were checked, and for no others', () => {
    const summary = '季節:夏飲み物:水,コーヒー時間帯:夜';
    expect(isReviewOf(summary, three, [[2], [1, 3], [2]])).toBe(true);
    for (const answers of [[[1], [1, 3], [2]], [[2], [1], [2]], [[2], [3], [2]], [[2], [1, 2, 3], [2]], [[2], [1, 2], [2]], [[2], [1, 3], [1]]]) expect(isReviewOf(summary, three, answers)).toBe(false);
  });

  it('does not take a question for another whose text, options or kind differ', () => {
    const changed = (edit: (content: InteractionContent) => void) => { const copy = structuredClone(three); edit(copy); return askStepIndex(fixture('tabs-1-80'), copy); };
    expect(changed((content) => { content.questions[0].question = '嫌いな季節は？'; })).toBeNull();
    expect(changed((content) => { content.questions[0].options.reverse(); })).toBeNull();
    expect(changed((content) => { content.questions[0].multiSelect = true; })).toBeNull();
    expect(changed((content) => { content.questions[2] = content.questions[0]; })).toBeNull();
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

  it('presses nothing when the screen is not one of the questions, or the cursor is on the free input', async () => {
    expect(await runAnswerSequence({ read: async () => null, press: async () => { throw new Error('pressed'); }, wait: async () => undefined }, three, [[1], [1], [1]])).toEqual({ kind: 'stopped', hasPressed: false });
    const panel = new FakeAskPanel(three);
    panel.row = 3;
    expect(await run(panel, [[1], [1], [1]])).toEqual({ kind: 'stopped', hasPressed: false });
    expect(panel.pressed).toEqual([]);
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
    const result = await runAnswerSequence({ read: async () => ((reads += 1) > 3 ? null : stepOf(panel.render())), press: async (key) => panel.press(key), wait: async () => undefined }, three, [[1], [1], [1]]);
    expect(result).toEqual({ kind: 'stopped', hasPressed: true });
  });
});
