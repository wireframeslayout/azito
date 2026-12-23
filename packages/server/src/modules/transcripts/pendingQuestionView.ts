import type { PendingSnapshot } from '../notifications/InteractionMonitor';
import type { DigitKeyBlocker, InteractionQuestion } from '../notifications/interactionContent';
import { pickerScreenView, type PickerScreenView } from '../notifications/pickerScreen';

/**
 * The open question as the read route and the answer route tell the chat. `screen` is the picker read from the pane (what the card shows and
 * answers, with the fingerprint an answer carries); `questions` is what the hook sent (empty when it sent none), shown when the screen cannot
 * be read or the question cannot be answered from the chat.
 */
export interface PendingQuestionView {
  questions: InteractionQuestion[];
  screen?: PickerScreenView;
  openedAt: number;
  toolUseId?: string;
  answerable: boolean;
  /** Set when it is answered for all of `questions` at once (`answer_set`); otherwise by one option of `screen` (`answer`). */
  answersAsSet?: true;
  terminalOnlyReason?: DigitKeyBlocker;
}

/** The chat's view of `pending`, or undefined when there is neither a question's content nor a picker read from the screen (the chat then shows the banner). */
export function pendingQuestionView(pending: PendingSnapshot): PendingQuestionView | undefined {
  if (!pending.content && !pending.screen) return undefined;
  return {
    questions: pending.content?.questions ?? [],
    ...(pending.screen ? { screen: pickerScreenView(pending.screen) } : {}),
    openedAt: pending.openedAt,
    ...(pending.toolUseId === undefined ? {} : { toolUseId: pending.toolUseId }),
    answerable: pending.blocker === null,
    ...(pending.isAnswerSet ? { answersAsSet: true as const } : {}),
    ...(pending.blocker ? { terminalOnlyReason: pending.blocker } : {}),
  };
}
