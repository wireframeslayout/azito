import type { AskStep } from './askStep';
import { MAX_DIGIT_KEY_OPTIONS, type DigitKeyBlocker } from './interactionContent';

/**
 * The AskUserQuestion picker as the pane draws it, read from the screen (`transcripts/pickerReader.ts`). The screen is what the user sees and what
 * a digit key acts on, so the chat shows this and sends a number from it: the number and the option it names are the same thing by construction.
 * What the hub holds from the hook (`interactionContent.ts`) is not compared with it; it is a fallback for what is shown when the screen cannot be read.
 */

/**
 * What kind of picker the screen shows, judged from the screen alone (the shapes in the fixtures `claude-2.1.263/blocked-ask-*`).
 * - `single_select`: one question, one answer, and the whole shape of the fixtures (a lone header, the numbered options, then the two items Claude Code adds)
 * - `cursor_on_added_item`: the shape of `single_select`, with the cursor on `Type something.` / `Chat about this`: Claude Code types a digit key into that free-input row instead of taking it as a choice, so it is not answered from the chat
 * - `multiple_questions`: a header with tabs (arrows, several marks, a Submit step)
 * - `multi_select`: option rows that carry a check box
 * - `unrecognized`: anything else that still reads as a picker; its digits are not known to answer it
 */
export type PickerShape = 'single_select' | 'cursor_on_added_item' | 'multiple_questions' | 'multi_select' | 'unrecognized';

export interface PickerOption {
  /** The number the row is drawn with: the digit key that picks it. */
  number: number;
  label: string;
  /** The description lines under the row joined as one text, or null when the row has none. */
  description: string | null;
}

export interface PickerScreen {
  /** The header's text (the chip), without its check box mark. */
  header: string;
  /** The question's lines joined for display. How a wrapped line was joined can differ from the original text; nothing is decided from it. */
  question: string;
  /** The numbered options 1..n, without the items Claude Code adds after them (`Type something.`, `Chat about this`: picking one opens free input). */
  options: PickerOption[];
  shape: PickerShape;
  /** What the picker looked like when it was read (see `pickerFingerprint`). An answer is sent only while the screen still has this fingerprint. */
  fingerprint: string;
  /** The same screen for answering all of the questions at once; absent for the picker of earlier versions, which is answered by one digit or in the terminal. */
  step?: AskStep;
}

/** The part of a `PickerScreen` the chat gets (the shape is told as the reason it cannot be answered). */
export type PickerScreenView = Omit<PickerScreen, 'shape' | 'step'>;

export function pickerScreenView({ header, question, options, fingerprint }: PickerScreen): PickerScreenView {
  return { header, question, options, fingerprint };
}

/**
 * Why a digit key cannot answer the picker the screen shows (null when it can): the one rule for "a plain single-select picker with at most
 * `MAX_DIGIT_KEY_OPTIONS` options and the cursor on one of them". The periodic look (`InteractionMonitor`) and the check just before a key is
 * sent (`WindowInputService.verifyAnswerScreen`) both use it, so the card is never offered for what the send would refuse.
 */
export function pickerBlocker(screen: PickerScreen): DigitKeyBlocker | null {
  if (screen.shape === 'cursor_on_added_item') return 'cursor_on_free_input';
  if (screen.shape === 'multiple_questions' || screen.shape === 'multi_select') return screen.shape;
  if (screen.shape === 'unrecognized') return 'screen_unreadable';
  return screen.options.length > MAX_DIGIT_KEY_OPTIONS ? 'option_count' : null;
}
