import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { uploadFile } from '../../api/client';
import { callApiWithStatus, contractPath } from '../../api/contractClient';
import { useServerPath } from '../../hooks/useServerPath';
import * as outbox from '../../lib/chatOutbox';
import { TEXT_SEPARATOR, type Posted, type Submitted } from '../../lib/chatOutbox';
import { clearPendingSend, loadPendingSend, savePendingSend } from '../../lib/pendingSend';
import { joinRelative } from '../../lib/serverPath';
import { randomUuid } from '../../lib/uuid';
import { WindowAttachmentError } from '../../lib/windowAttachment';
import { changeDraft, clearDraft, loadDraft, saveDraft } from '../transcript/transcriptDrafts';
import { refusalOf, sessionErrorText } from './sessionErrors';
import { useConfirmStopped } from './useConfirmStopped';
import type { SessionDetail } from './sessionTypes';

/** A pending message the hub lists was accepted: it is not sent again, and the copy left in the input goes. */
function settleAccepted(sessionId: number, turns: SessionDetail['turns']): void {
  const pending = loadPendingSend(sessionId);
  if (!pending || !turns.some((turn) => turn.commandId === pending.id)) return;
  clearPendingSend(sessionId);
  if (loadDraft(`session-${sessionId}`).trim() === pending.text) clearDraft(`session-${sessionId}`);
}

/** What was written and had not been sent when the page was loaded again goes back into the input, in order. */
function restoreUnsent(sessionId: number): void {
  if (outbox.outgoingOf(sessionId).length > 0) return;
  const pending = loadPendingSend(sessionId);
  const draft = loadDraft(`session-${sessionId}`);
  const lost = [...(pending && !draft.includes(pending.text) ? [pending.text] : []), ...outbox.takeUnsent(sessionId)];
  if (lost.length > 0) saveDraft(`session-${sessionId}`, [...lost, draft].filter((text) => text.trim()).join(TEXT_SEPARATOR));
}

/** What the input of a conversation does: sending, attaching and finding files of its folder. */
export function useSessionComposer(detail: SessionDetail, onSent: () => void) {
  const { t } = useTranslation('chat');
  const { session, turns } = detail;
  const pathApi = useServerPath(session.serverName);
  const confirmStopped = useConfirmStopped(session.id);
  // Before the input is mounted: it does not restore a message that has arrived, and does restore one a reload cut off.
  useState(() => {
    settleAccepted(session.id, turns);
    restoreUnsent(session.id);
  });
  const params = { id: String(session.id) };

  // A message a reload cut off may be listed only later: it has arrived, so it leaves the input it was put back into.
  useEffect(() => {
    const pending = loadPendingSend(session.id);
    if (!pending || outbox.outgoingOf(session.id).length > 0 || !turns.some((turn) => turn.commandId === pending.id)) return;
    clearPendingSend(session.id);
    changeDraft(`session-${session.id}`, (current) => (current.trim() === pending.text ? '' : current));
  }, [session.id, turns]);

  /** The turns the hub lists now; null when it could not be asked. */
  const listedTurns = async (): Promise<SessionDetail['turns'] | null> => {
    try {
      const { status, body } = await callApiWithStatus('GET /api/sessions/:id', { params });
      return status === 200 ? (body as SessionDetail).turns : null;
    } catch {
      return null;
    }
  };

  const listed = async (id: string): Promise<boolean> => (await listedTurns())?.some((turn) => turn.commandId === id) ?? false;

  /**
   * Looks up an earlier message with no known outcome before another one is sent: whether the hub has it, or null when it
   * could not be asked.
   */
  const settleEarlier = async (): Promise<boolean | null> => {
    const turnsNow = await listedTurns();
    if (turnsNow === null) return null;
    const pending = loadPendingSend(session.id);
    const arrived = turnsNow.some((turn) => turn.commandId === pending?.id);
    settleAccepted(session.id, turnsNow);
    // Not listed: it never arrived, and what is sent now replaces it.
    clearPendingSend(session.id);
    return arrived;
  };

  const post = async (written: string): Promise<Posted> => {
    let text = written;
    let pending = loadPendingSend(session.id);
    if (pending && pending.text !== text) {
      const arrived = await settleEarlier();
      if (arrived === null) return { error: t('errors.earlier_unknown') };
      // The one that did not answer came back into the input, in front of what was written since: it is not sent twice.
      if (arrived && text.startsWith(pending.text + TEXT_SEPARATOR)) text = text.slice(pending.text.length + TEXT_SEPARATOR.length);
      pending = null;
    }
    const id = pending?.id ?? randomUuid();
    if (!savePendingSend(session.id, { id, text })) return { error: t('errors.cannot_keep') };
    let answer: { status: number; body: unknown };
    try {
      answer = await confirmStopped(() => callApiWithStatus('POST /api/sessions/:id/turns', { params, body: { id, text } }));
    } catch {
      return await listed(id) ? accepted(id) : { error: t('errors.outcome_unknown') };
    }
    if (answer.status === 202) return accepted(id);
    // A refusal means nothing was written down; a failure of the hub or the runner does not tell, so the ID is kept.
    if (answer.status >= 400 && answer.status < 500) clearPendingSend(session.id);
    else if (await listed(id)) return accepted(id);
    return { error: sessionErrorText(t, refusalOf(answer.body) ?? { error: `HTTP ${answer.status}` }) };
  };

  const accepted = (id: string): Posted => {
    clearPendingSend(session.id);
    onSent();
    return { commandId: id };
  };

  /** Takes the message off the input at once and sends it after the ones written before it. */
  const submit = (text: string): Promise<Submitted> => outbox.submit(session.id, text, post);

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

  return { submit, upload, searchFiles };
}
