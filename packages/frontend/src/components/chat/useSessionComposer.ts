import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { uploadFile } from '../../api/client';
import { callApiWithStatus, contractPath } from '../../api/contractClient';
import { useConfirm } from '../../hooks/useConfirm';
import { useServerPath } from '../../hooks/useServerPath';
import { clearPendingSend, loadPendingSend, savePendingSend } from '../../lib/pendingSend';
import { joinRelative } from '../../lib/serverPath';
import { randomUuid } from '../../lib/uuid';
import { WindowAttachmentError } from '../../lib/windowAttachment';
import { clearDraft, loadDraft } from '../transcript/transcriptDrafts';
import { refusalOf, sessionErrorText } from './sessionErrors';
import type { SessionDetail } from './sessionTypes';

/** A pending message the hub lists was accepted: it is not sent again, and the copy left in the input goes. */
function settleAccepted(sessionId: number, turns: SessionDetail['turns']): void {
  const pending = loadPendingSend(sessionId);
  if (!pending || !turns.some((turn) => turn.commandId === pending.id)) return;
  clearPendingSend(sessionId);
  if (loadDraft(`session-${sessionId}`).trim() === pending.text) clearDraft(`session-${sessionId}`);
}

/** What the input of a conversation does: sending, attaching and finding files of its folder. */
export function useSessionComposer(detail: SessionDetail, onSent: () => void) {
  const { t } = useTranslation('chat');
  const { session, turns } = detail;
  const pathApi = useServerPath(session.serverName);
  const confirm = useConfirm();
  // Before the input is mounted, so that it does not restore a message that has already arrived.
  useState(() => settleAccepted(session.id, turns));
  const params = { id: String(session.id) };

  /** Looks up an earlier message with no known outcome before another one is sent. False: it could not be asked. */
  const settleEarlier = async (): Promise<boolean> => {
    try {
      const { status, body } = await callApiWithStatus('GET /api/sessions/:id', { params });
      if (status !== 200) return false;
      settleAccepted(session.id, (body as SessionDetail).turns);
      // Not listed: it never arrived, and what is sent now replaces it.
      clearPendingSend(session.id);
      return true;
    } catch {
      return false;
    }
  };

  const send = async (text: string): Promise<string | null> => {
    let pending = loadPendingSend(session.id);
    if (pending && pending.text !== text) {
      if (!await settleEarlier()) return t('errors.earlier_unknown');
      pending = null;
    }
    const id = pending?.id ?? randomUuid();
    if (!savePendingSend(session.id, { id, text })) return t('errors.cannot_keep');
    let answer: { status: number; body: unknown };
    const post = () => callApiWithStatus('POST /api/sessions/:id/turns', { params, body: { id, text } });
    try {
      answer = await post();
      // A start was refused because a process of an earlier one may be left: only the person can tell.
      const refusal = refusalOf(answer.body);
      if (refusal?.code === 'unconfirmed_processes' && refusal.launches
        && await confirm({ title: t('confirmStopped.title'), message: t('confirmStopped.message'), confirmLabel: t('confirmStopped.confirm') })) {
        await callApiWithStatus('POST /api/sessions/:id/confirm-stopped', { params, body: { launches: refusal.launches } });
        savePendingSend(session.id, { id, text });
        answer = await post();
      }
    } catch {
      return t('errors.outcome_unknown');
    }
    // A refusal means nothing was written down; a failure of the hub or the runner does not tell, so the ID is kept.
    if (answer.status === 202 || (answer.status >= 400 && answer.status < 500)) clearPendingSend(session.id);
    if (answer.status !== 202) return sessionErrorText(t, refusalOf(answer.body) ?? { error: `HTTP ${answer.status}` });
    onSent();
    return null;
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

  return { send, upload, searchFiles };
}
