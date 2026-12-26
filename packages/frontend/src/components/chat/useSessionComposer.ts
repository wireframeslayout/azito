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

/** A pending message the hub lists was accepted: its ID is done with, and it leaves the input it may have come back into. */
function settleAccepted(sessionId: number, turns: SessionDetail['turns']): void {
  const pending = loadPendingSend(sessionId);
  if (!pending || !turns.some((turn) => turn.commandId === pending.id)) return;
  clearPendingSend(sessionId);
  changeDraft(`session-${sessionId}`, (current) => outbox.withoutMessage(current.trim(), pending.text) ?? current);
}

/** What was written and had not been sent when the page was loaded again goes back into the input, in order. */
function restoreUnsent(sessionId: number): void {
  if (outbox.outgoingOf(sessionId).length > 0) return;
  const pending = loadPendingSend(sessionId);
  const draft = loadDraft(`session-${sessionId}`);
  const lost = [...(pending && outbox.withoutMessage(draft.trim(), pending.text) === null ? [pending.text] : []), ...outbox.takeUnsent(sessionId)];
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
    if (outbox.outgoingOf(session.id).length === 0) settleAccepted(session.id, turns);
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

  /** Looks up an earlier message with no known outcome before another one replaces it. False: it could not be asked. */
  const settleEarlier = async (): Promise<boolean> => {
    const turnsNow = await listedTurns();
    if (turnsNow === null) return false;
    settleAccepted(session.id, turnsNow);
    // Not listed: it did not arrive, and what is sent now takes its place.
    clearPendingSend(session.id);
    return true;
  };

  /** Sends `text` under `id`, which the hub accepts once however often it is sent. */
  const deliver = async (id: string, text: string): Promise<Posted> => {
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

  const post = async (written: string): Promise<Posted> => {
    const pending = loadPendingSend(session.id);
    if (!pending) return deliver(randomUuid(), written);
    if (pending.text === written) return deliver(pending.id, written);
    // The one with no known outcome came back into the input and is sent along with more. Whether it arrived cannot be told
    // for certain (it may still be on its way), so it goes first under its own ID, and what is new after it.
    const rest = outbox.withoutMessage(written, pending.text);
    if (rest !== null) {
      const earlier = await deliver(pending.id, pending.text);
      return 'error' in earlier || !rest.trim() ? earlier : deliver(randomUuid(), rest.trim());
    }
    if (!await settleEarlier()) return { error: t('errors.earlier_unknown') };
    return deliver(randomUuid(), written);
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
