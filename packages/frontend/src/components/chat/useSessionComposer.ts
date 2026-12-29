import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { HubRolledBackError, isHubRolledBack, passWrite, unlessRolledBack } from '../../api/hubVersion';
import { useServerPath } from '../../hooks/useServerPath';
import { MAX_FILE_QUERY_LENGTH, toHostFilePaths } from '../../lib/chatFileSearch';
import * as outbox from '../../lib/chatOutbox';
import type { Posted } from '../../lib/chatOutbox';
import { uploadSessionAttachment, type UploadOptions } from '../../lib/windowAttachment';
import { giveBack } from '../transcript/composerDraftStore';
import { refusalOf, sessionErrorText } from './sessionErrors';
import { useConfirmStopped } from './useConfirmStopped';
import type { SessionDetail } from './sessionTypes';

/**
 * A 4xx of the sessions API says the message was not written down. These do not come from it: the request did not get that
 * far, which says nothing about an earlier sending under the same ID.
 */
const NOT_AN_ANSWER: ReadonlySet<number> = new Set([401, 403, 408, 429]);

/** Said only after the hub has looked for the ID among what it recorded. */
const SAID_AFTER_LOOKING_FOR_THE_ID: ReadonlySet<string> = new Set(['reference_not_found', 'too_many_references']);

/** What the input of a conversation does: sending, attaching and finding files of its folder. */
export function useSessionComposer(detail: SessionDetail, onSent: () => void) {
  const { t } = useTranslation('chat');
  const { session, turns } = detail;
  const pathApi = useServerPath(session.serverName);
  const confirmStopped = useConfirmStopped(session.id);
  /** Why a message that nobody waited for was given back to the input. */
  const [refusal, setRefusal] = useState<string | null>(null);
  const params = { id: String(session.id) };

  const listed = async (id: string): Promise<boolean> => {
    try {
      // A rolled-back hub leaves reads waiting, and the turn to send is held while this is waited for.
      const answer = await unlessRolledBack(() => callApiWithStatus('GET /api/sessions/:id', { params }), null);
      return answer?.status === 200 && (answer.body as SessionDetail).turns.some((turn) => turn.commandId === id);
    } catch {
      return false;
    }
  };

  const accepted = (): Posted => {
    onSent();
    return { accepted: true };
  };

  /** Sends one message under its ID, which the hub accepts once however often it is sent. */
  const post = async ({ id, text }: { id: string; text: string }): Promise<Posted> => {
    let answer: { status: number; body: unknown };
    try {
      answer = await confirmStopped(() => callApiWithStatus('POST /api/sessions/:id/turns', { params, body: { id, text } }));
    } catch (err) {
      if (err instanceof HubRolledBackError && !err.sent) return { unsent: err.message };
      return await listed(id) ? accepted() : { unknown: err instanceof HubRolledBackError ? err.message : t('errors.outcome_unknown') };
    }
    if (answer.status === 202) return accepted();
    const refusal = refusalOf(answer.body);
    const reason = sessionErrorText(t, refusal ?? { error: `HTTP ${answer.status}` });
    if (answer.status >= 400 && answer.status < 500 && !NOT_AN_ANSWER.has(answer.status)) {
      return { refused: reason, unrecorded: SAID_AFTER_LOOKING_FOR_THE_ID.has(refusal?.code ?? '') };
    }
    return await listed(id) ? accepted() : { unknown: reason };
  };

  useEffect(() => {
    outbox.connectOutbox(session.id, {
      post,
      refused: (error, restore) => {
        giveBack(`session-${session.id}`, restore);
        setRefusal(error);
      },
    });
    // Once per conversation: what is left from before goes out when the conversation is opened.
  }, [session.id]);

  // What the hub lists was accepted, whichever tab sent it.
  useEffect(() => {
    outbox.forgetListed(session.id, new Set(turns.map((turn) => turn.commandId)));
  }, [session.id, turns]);

  /** Takes the message off the input at once and sends it after the ones written before it. */
  const submit = (text: string): Promise<outbox.Submitted> => {
    setRefusal(null);
    const keep = () => outbox.submit(session.id, text, t('errors.cannot_keep'));
    if (!isHubRolledBack()) return keep();
    // Asked before anything is written: what is refused must not be left to be sent later.
    return passWrite(`/sessions/${session.id}/turns`).then(keep, (err: Error) => ({ error: err.message, restore: [text] }));
  };

  /** A message that was not written in the input; one that is not sent goes there, with the reason. */
  const send = async (text: string): Promise<void> => {
    const outcome = await submit(text);
    if (outcome === null || outcome === 'returned') return;
    giveBack(`session-${session.id}`, outcome.restore);
    setRefusal(outcome.error);
  };

  const upload = (file: File, options: UploadOptions) => uploadSessionAttachment(session.id, file, options);

  /** Rejects when the search could not be made, which is not the same as finding nothing. */
  const searchFiles = async (query: string, signal: AbortSignal): Promise<string[]> => {
    if (query.length > MAX_FILE_QUERY_LENGTH) return [];
    const { status, body } = await callApiWithStatus('GET /api/sessions/:id/files', { params, query: { q: query } }, { signal });
    if (status !== 200) throw new Error(`HTTP ${status}`);
    const { files } = body as { files: string[] };
    return toHostFilePaths(pathApi, files);
  };

  return { submit, send, upload, searchFiles, refusal };
}
