import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { useConfirm } from '../../hooks/useConfirm';
import { trustFolder } from './createSession';
import { refusalOf, type SessionRefusal } from './sessionErrors';
import type { ChatSession } from './sessionTypes';

type PermissionMode = ChatSession['permissionMode'];

const SKIP_KEY = 'azito.moveToChat.skipConfirm';
const MODE_KEY = 'azito.moveToChat.permissionMode';

function readStored(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function store(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* Asked again next time. */ }
}

export interface MoveTarget {
  windowId: number;
  projectId: number;
  serverName: string;
}

export type MoveStage =
  | { kind: 'checking' }
  | { kind: 'confirm'; draft: string | null }
  | { kind: 'moving' }
  /** `sessionId`: a chat has the conversation and can be opened. */
  | { kind: 'refused'; refusal: SessionRefusal };

/** The steps of moving a terminal window's conversation into a chat, from the first press to the chat or a reason. */
export function useMoveToChat({ windowId, projectId, serverName }: MoveTarget, onMoved: (session: ChatSession) => void) {
  const { t } = useTranslation('chat');
  const confirm = useConfirm();
  const [stage, setStage] = useState<MoveStage>({ kind: 'checking' });
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(readStored(MODE_KEY) === 'default' ? 'default' : 'bypassPermissions');
  const [skipNext, setSkipNext] = useState(false);
  const [choosing, setChoosing] = useState<{ seen: string | null; canTakeCli: boolean; oldHarness: boolean } | null>(null);
  const running = useRef(false);
  const seen = useRef<string | null>(null);
  const params = { id: String(windowId) };

  const failed = (error: unknown) => setStage({ kind: 'refused', refusal: { error: error instanceof Error ? error.message : String(error) } });

  /** `endSeen`: what of the terminal the person agreed to end, for this one request only. */
  const post = async (conversation?: 'terminal' | 'chat', endSeen?: string): Promise<void> => {
    setStage({ kind: 'moving' });
    const { status, body } = await callApiWithStatus('POST /api/windows/:id/session', {
      params,
      body: { projectId, permissionMode, ...(endSeen !== undefined && { end: true, endSeen }), ...(conversation && { conversation, seen: seen.current }) },
    });
    if (status === 201) return onMoved(body as ChatSession);
    const refusal = refusalOf(body) ?? { error: `HTTP ${status}` };
    // A chat has the conversation now: there is nothing more to try here.
    if (refusal.sessionId !== undefined) return setStage({ kind: 'refused', refusal });
    if (refusal.code === 'conversation_changed' || refusal.code === 'conversation_unknown') {
      seen.current = refusal.seen ?? null;
      const oldHarness = refusal.code === 'conversation_unknown' && refusal.harnessSessionId !== undefined;
      return setChoosing({ seen: seen.current, canTakeCli: refusal.code === 'conversation_changed', oldHarness });
    }
    if (refusal.code !== 'terminal_running' || refusal.running === undefined || endSeen !== undefined) return setStage({ kind: 'refused', refusal });
    // Ending claude is what was asked for; anything else in the window is named first (it is not ended).
    if (refusal.processes?.length && !await confirm({
      title: t('move.endTitle'), message: `${t('move.endMessage')}\n${refusal.processes.join('\n')}`, confirmLabel: t('move.confirm'), danger: true,
    })) return setStage({ kind: 'confirm', draft: null });
    await post(conversation, refusal.running);
  };

  /** One request at a time, however often it is pressed. */
  const once = async (operation: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    try {
      await operation();
    } catch (err) {
      failed(err);
    }
    running.current = false;
  };

  const check = async () => {
    if (readStored(SKIP_KEY) === 'true') return post();
    setStage({ kind: 'checking' });
    const { status, body } = await callApiWithStatus('GET /api/windows/:id/session', { params, query: { projectId: String(projectId) } });
    if (status !== 200) return setStage({ kind: 'refused', refusal: refusalOf(body) ?? { error: `HTTP ${status}` } });
    const preview = body as { refusal: SessionRefusal | null; draft: { text: string; truncated: boolean } | null };
    if (preview.refusal) return setStage({ kind: 'refused', refusal: preview.refusal });
    setStage({ kind: 'confirm', draft: preview.draft ? preview.draft.text + (preview.draft.truncated ? '…' : '') : null });
  };

  return {
    serverName,
    stage,
    permissionMode,
    setPermissionMode,
    skipNext,
    setSkipNext,
    choosing,
    check: () => once(check),
    move: () => once(() => {
      store(MODE_KEY, permissionMode);
      if (skipNext) store(SKIP_KEY, 'true');
      return post();
    }),
    trust: (path: string) => once(async () => {
      const refused = await trustFolder(projectId, serverName, path);
      if (refused) return setStage({ kind: 'refused', refusal: refused });
      await check();
    }),
    choose: (conversation: 'terminal' | 'chat') => { setChoosing(null); return once(() => post(conversation)); },
    cancelChoice: () => { setChoosing(null); setStage({ kind: 'confirm', draft: null }); },
  };
}
