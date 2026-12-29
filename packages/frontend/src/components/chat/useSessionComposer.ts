import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { HubRolledBackError, isHubRolledBack, passWrite } from '../../api/hubVersion';
import { useServerPath } from '../../hooks/useServerPath';
import { MAX_FILE_QUERY_LENGTH, toHostFilePaths } from '../../lib/chatFileSearch';
import * as outbox from '../../lib/chatOutbox';
import { uploadSessionAttachment, type UploadOptions } from '../../lib/windowAttachment';
import { giveBack } from '../transcript/composerDraftStore';
import { postTurn } from './postTurn';
import { useConfirmStopped } from './useConfirmStopped';
import type { SessionDetail } from './sessionTypes';

/** What the input of a conversation does: sending, attaching and finding files of its folder. */
export function useSessionComposer(detail: SessionDetail, onSent: () => void) {
  const { t } = useTranslation('chat');
  const { session, turns } = detail;
  const pathApi = useServerPath(session.serverName);
  const confirmStopped = useConfirmStopped(session.id);
  /** Why a message that nobody waited for was given back to the input. */
  const [refusal, setRefusal] = useState<string | null>(null);
  const params = { id: String(session.id) };

  const post = async (message: { id: string; text: string }) => {
    const posted = await postTurn(session.id, message, t, confirmStopped);
    if ('accepted' in posted) onSent();
    return posted;
  };

  useEffect(() => {
    void outbox.connectOutbox(session.id, {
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
