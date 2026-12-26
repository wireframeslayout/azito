import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { uploadFile } from '../../api/client';
import { callApiWithStatus, contractPath } from '../../api/contractClient';
import { useServerPath } from '../../hooks/useServerPath';
import * as outbox from '../../lib/chatOutbox';
import type { Posted } from '../../lib/chatOutbox';
import { joinRelative } from '../../lib/serverPath';
import { WindowAttachmentError } from '../../lib/windowAttachment';
import { changeDraft } from '../transcript/transcriptDrafts';
import { refusalOf, sessionErrorText } from './sessionErrors';
import { useConfirmStopped } from './useConfirmStopped';
import type { SessionDetail } from './sessionTypes';

/**
 * A 4xx of the sessions API says the message was not written down. These do not come from it: the request did not get that
 * far, which says nothing about an earlier sending under the same ID.
 */
const NOT_AN_ANSWER: ReadonlySet<number> = new Set([401, 403, 408, 429]);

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
      const { status, body } = await callApiWithStatus('GET /api/sessions/:id', { params });
      return status === 200 && (body as SessionDetail).turns.some((turn) => turn.commandId === id);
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
    } catch {
      return await listed(id) ? accepted() : { unknown: t('errors.outcome_unknown') };
    }
    if (answer.status === 202) return accepted();
    const reason = sessionErrorText(t, refusalOf(answer.body) ?? { error: `HTTP ${answer.status}` });
    if (answer.status >= 400 && answer.status < 500 && !NOT_AN_ANSWER.has(answer.status)) return { refused: reason };
    return await listed(id) ? accepted() : { unknown: reason };
  };

  useEffect(() => {
    outbox.connectOutbox(session.id, {
      post,
      refused: (error, restore) => {
        changeDraft(`session-${session.id}`, (current) => (current.trim() ? `${restore}${outbox.TEXT_SEPARATOR}${current}` : restore));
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
    return outbox.submit(session.id, text, t('errors.cannot_keep'));
  };

  const upload = async (file: File): Promise<{ path: string }> => {
    const body = await uploadFile<{ path?: string; error?: string; maxBytes?: number; problem?: string }>(
      contractPath('POST /api/sessions/:id/attachments', { params }), file,
    );
    if (!body.path) throw new WindowAttachmentError(body.error ?? 'failed', body.maxBytes, body.problem);
    return { path: body.path };
  };

  /** Rejects when the search could not be made, which is not the same as finding nothing. */
  const searchFiles = async (query: string): Promise<string[]> => {
    const { status, body } = await callApiWithStatus('GET /api/sessions/:id/files', { params, query: { q: query } });
    if (status !== 200) throw new Error(`HTTP ${status}`);
    const { files } = body as { files: string[] };
    // The search answers paths from the folder with `/`; the agent is given the host's own form.
    return !pathApi || pathApi.sep === '/' ? files : files.map((path) => joinRelative(pathApi, '.', path));
  };

  return { submit, upload, searchFiles, refusal };
}
