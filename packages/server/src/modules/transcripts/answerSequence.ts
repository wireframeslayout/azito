import { askStepIndex, isReviewOf, type AskStep } from '../notifications/askStep';
import type { InteractionContent } from '../notifications/interactionContent';

/** The keys a sequence presses: an option's digit, the arrows between questions, Up from the rows under the options, and Enter on the `Submit` button of a lone multi-select question. */
export type SequenceKey = '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | 'Left' | 'Right' | 'Up' | 'Enter';

export interface SequencePane {
  /** What the pane shows now; null when it is not an Ask panel that can be read. */
  read: () => Promise<AskStep | null>;
  press: (key: SequenceKey) => Promise<void>;
  /** Whether the question is still open and this answer is still the one being given. Asked before every key. */
  isCurrent: () => boolean;
  wait: (ms: number) => Promise<void>;
}

/**
 * `sent`: the last key, which submits, was pressed. `stopped`: the screen was not what it had to be, so nothing was submitted; `hasPressed`: keys were
 * pressed before that, so the question is still open with some of its answers filled in. Running it again starts over from the first question.
 */
export type SequenceResult = { kind: 'sent' } | { kind: 'stopped'; hasPressed: boolean };

type QuestionStep = Extract<AskStep, { kind: 'question' }>;

const POLL_MS = 80;
/** How long a key may take to show. A remote server's screen can take a second to come back. */
const STEP_TIMEOUT_MS = 5_000;

class Stopped extends Error {}

const digit = (number: number): SequenceKey => String(number) as SequenceKey;

/**
 * Answers every question of an Ask panel by keys, and submits. What each key does was read from Claude Code 2.1.356 itself: a digit answers a
 * single-select question and moves to the next one, or toggles a check box; Left / Right move between the questions; the last tab lists every answer.
 *
 * No key is pressed on a screen that was not read just before it and found to be the expected question, compared by its whole text with what the hook
 * reported. The key that submits is pressed only once the answers on the screen are the ones asked for. `answers` (option numbers from 1, per question)
 * has been checked against `content` by the caller.
 */
export async function runAnswerSequence(pane: SequencePane, content: InteractionContent, answers: number[][]): Promise<SequenceResult> {
  let hasPressed = false;
  const press = async (key: SequenceKey): Promise<void> => {
    if (!pane.isCurrent()) throw new Stopped();
    hasPressed = true;
    await pane.press(key);
  };

  /** The first screen that `accepts`, or a stop: a key whose effect is not seen is never followed by another. */
  const until = async (accepts: (step: AskStep) => boolean): Promise<AskStep> => {
    for (let waited = 0; ; waited += POLL_MS) {
      const step = await pane.read();
      if (step && accepts(step)) return step;
      if (waited >= STEP_TIMEOUT_MS) throw new Stopped();
      await pane.wait(POLL_MS);
    }
  };
  const isAt = (index: number) => (step: AskStep): boolean => askStepIndex(step, content) === index;
  const untilQuestion = async (index: number, accepts: (step: QuestionStep) => boolean = () => true): Promise<QuestionStep> =>
    await until((step) => isAt(index)(step) && step.kind === 'question' && accepts(step)) as QuestionStep;

  const isOnOption = (step: QuestionStep): boolean => step.cursor === 'option' && step.isFreeInputEmpty;

  /** The question with the cursor on an option. Digits do nothing on the button and are typed into the free input; Up leaves both as they are. */
  const onOption = async (index: number): Promise<QuestionStep> => {
    let step = await untilQuestion(index);
    while (!isOnOption(step)) {
      const { cursor } = step;
      if (cursor === 'unknown' || cursor === 'option' || !step.isFreeInputEmpty) throw new Stopped();
      await press('Up');
      step = await untilQuestion(index, (next) => next.cursor === (cursor === 'button' ? 'free_input' : 'option'));
    }
    return step;
  };

  const goToFirst = async (): Promise<void> => {
    const step = await pane.read();
    let index = step && askStepIndex(step, content);
    if (index === null) throw new Stopped();
    for (; index > 0; index -= 1) {
      if (index < content.questions.length) await onOption(index);
      await press('Left');
      await until(isAt(index - 1));
    }
  };

  const setCheckBoxes = async (index: number, step: QuestionStep, chosen: number[]): Promise<void> => {
    let boxes = step.options.map((option) => option.isChecked);
    for (let place = 0; place < boxes.length; place += 1) {
      if (boxes[place] === chosen.includes(place + 1)) continue;
      const wanted = boxes.map((isChecked, other) => (other === place ? !isChecked : isChecked));
      await press(digit(place + 1));
      await untilQuestion(index, (next) => isOnOption(next) && next.options.every((option, other) => option.isChecked === wanted[other]));
      boxes = wanted;
    }
  };

  const answerQuestion = async (index: number): Promise<void> => {
    const step = await onOption(index);
    if (!step.isMultiSelect) {
      await press(digit(answers[index][0]));
      return;
    }
    await setCheckBoxes(index, step, answers[index]);
    await press('Right');
  };

  const submit = async (): Promise<void> => {
    if (content.questions.length === 1) {
      await untilQuestion(0, (step) => step.cursor === 'button' && step.isFreeInputEmpty
        && step.options.every((option, place) => option.isChecked === answers[0].includes(place + 1)));
      await press('Enter');
      return;
    }
    await until((step) => step.kind === 'review' && isReviewOf(step.summary, content, answers));
    await press('1');
  };

  try {
    await goToFirst();
    for (let index = 0; index < content.questions.length; index += 1) await answerQuestion(index);
    await submit();
    return { kind: 'sent' };
  } catch (err) {
    if (err instanceof Stopped) return { kind: 'stopped', hasPressed };
    throw err;
  }
}
