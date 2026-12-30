import type { TFunction } from 'i18next';
import { refusalOf } from '../../chat/sessionErrors';

/** Why a change was not made. The hub's own sentence is never shown: it is in English, and it is not ours to repeat. */
export type ReferenceErrorCode =
  | 'invalid_target' | 'target_not_found' | 'self_reference' | 'reference_limit' | 'automatic_reference'
  | 'reference_not_found' | 'thread_archived' | 'thread_not_found' | 'network' | 'invalid_request' | 'unknown';

const HUB_CODES: ReadonlySet<string> = new Set<ReferenceErrorCode>([
  'invalid_target', 'target_not_found', 'self_reference', 'reference_limit', 'automatic_reference', 'reference_not_found',
  'thread_archived', 'thread_not_found',
]);

export function errorCodeOf(status: number, body: unknown): ReferenceErrorCode {
  const code = refusalOf(body)?.code;
  if (code && HUB_CODES.has(code)) return code as ReferenceErrorCode;
  return status === 400 ? 'invalid_request' : 'unknown';
}

export const referenceErrorText = (t: TFunction<'workspace'>, code: ReferenceErrorCode): string => t(`threadReferences.errors.${code}`);
