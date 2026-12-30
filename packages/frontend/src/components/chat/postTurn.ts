import type { TFunction } from 'i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { HubRolledBackError, unlessRolledBack } from '../../api/hubVersion';
import type { Posted } from '../../lib/chatOutbox';
import { refusalOf, sessionErrorText } from './sessionErrors';
import type { SessionDetail } from './sessionTypes';

/**
 * A 4xx of the sessions API says the message was not written down. These do not come from it: the request did not get that
 * far, which says nothing about an earlier sending under the same ID.
 */
const NOT_AN_ANSWER: ReadonlySet<number> = new Set([401, 403, 408, 429]);

/** Said only after the hub has looked for the ID among what it recorded. */
const SAID_AFTER_LOOKING_FOR_THE_ID: ReadonlySet<string> = new Set(['reference_not_found', 'too_many_references']);

type Answer = { status: number; body: unknown };

/**
 * Sends one message under its ID, which the hub accepts once however often it is sent. `asked` puts the request through
 * what the person has to agree to first.
 */
export async function postTurn(
  sessionId: number,
  { id, text }: { id: string; text: string },
  t: TFunction<'chat'>,
  asked: (request: () => Promise<Answer>) => Promise<Answer> = (request) => request(),
): Promise<Posted> {
  const params = { id: String(sessionId) };
  const listed = async (): Promise<boolean> => {
    try {
      // A rolled-back hub leaves reads waiting, and the turn to send is held while this is waited for.
      const answer = await unlessRolledBack(() => callApiWithStatus('GET /api/sessions/:id', { params }), null);
      return answer?.status === 200 && (answer.body as SessionDetail).turns.some((turn) => turn.commandId === id);
    } catch {
      return false;
    }
  };

  let answer: Answer;
  try {
    answer = await asked(() => callApiWithStatus('POST /api/sessions/:id/turns', { params, body: { id, text } }));
  } catch (err) {
    if (err instanceof HubRolledBackError && !err.sent) return { unsent: err.message };
    return await listed() ? { accepted: true } : { unknown: err instanceof HubRolledBackError ? err.message : t('errors.outcome_unknown') };
  }
  if (answer.status === 202) return { accepted: true };
  const refusal = refusalOf(answer.body);
  const reason = sessionErrorText(t, refusal ?? { error: `HTTP ${answer.status}` });
  if (answer.status >= 400 && answer.status < 500 && !NOT_AN_ANSWER.has(answer.status)) {
    return { refused: reason, unrecorded: SAID_AFTER_LOOKING_FOR_THE_ID.has(refusal?.code ?? '') };
  }
  return await listed() ? { accepted: true } : { unknown: reason };
}
