import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { apiWithStatus, uploadFile } from '../../api/client';
import { callApiWithStatus, contractPath } from '../../api/contractClient';
import { joinRelative } from '../../lib/serverPath';
import { WindowAttachmentError } from '../../lib/windowAttachment';
import { randomUuid } from '../../lib/uuid';
import { useServerPath } from '../../hooks/useServerPath';
import { refusalOf, sessionErrorText } from './sessionErrors';
import type { ChatSession } from './sessionTypes';

/** What the input of a conversation does: sending, attaching and finding files of its folder. */
export function useSessionComposer(session: ChatSession, onSent: (commandId: string, text: string) => void) {
  const { t } = useTranslation('chat');
  const pathApi = useServerPath(session.serverName);
  // A message keeps its ID until it is accepted: sending the same text again after a lost answer is not a second message.
  const unsent = useRef<{ text: string; id: string } | null>(null);

  const send = async (text: string): Promise<string | null> => {
    const id = unsent.current?.text === text ? unsent.current.id : randomUuid();
    unsent.current = { text, id };
    const { status, body } = await callApiWithStatus('POST /api/sessions/:id/turns', { params: { id: String(session.id) }, body: { id, text } });
    if (status !== 202) return sessionErrorText(t, refusalOf(body) ?? { error: `HTTP ${status}` });
    unsent.current = null;
    onSent(id, text);
    return null;
  };

  const upload = async (file: File): Promise<{ path: string }> => {
    const body = await uploadFile<{ path?: string; error?: string; maxBytes?: number; problem?: string }>(
      contractPath('POST /api/sessions/:id/attachments', { params: { id: String(session.id) } }),
      file,
    );
    if (!body.path) throw new WindowAttachmentError(body.error ?? 'failed', body.maxBytes, body.problem);
    return { path: body.path };
  };

  const searchFiles = async (query: string): Promise<string[]> => {
    const params = new URLSearchParams({ q: query, project_id: String(session.projectId), root: session.cwd });
    const { status, body } = await apiWithStatus<{ nameMatches?: string[] }>(`/servers/${encodeURIComponent(session.serverName)}/files/search?${params}`);
    const found = status === 200 ? body.nameMatches ?? [] : [];
    // The search answers paths from the root with `/`; the agent is given the host's own form.
    return pathApi ? found.map((path) => (pathApi.sep === '/' ? path : joinRelative(pathApi, '.', path))) : found;
  };

  return { send, upload, searchFiles };
}
