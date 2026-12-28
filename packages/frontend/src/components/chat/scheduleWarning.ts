import type { TFunction } from 'i18next';
import type { ChatSession } from './sessionTypes';

/** What a scheduled thing is called: what it does, or its ID where that was not said. */
export const scheduleName = (schedule: ChatSession['schedules'][number]): string => schedule.description || schedule.id;

/**
 * What becomes of the schedules by an operation, asked about before it. `names`: what each known one does; none when it
 * is only not known whether something is scheduled.
 */
export function scheduleWarning(t: TFunction<'chat'>, operation: 'archive' | 'cli', names: readonly string[]): string {
  if (names.length === 0) return t(`schedules.${operation}Unknown`);
  return [t(`schedules.${operation}Warning`), ...names].join('\n');
}
