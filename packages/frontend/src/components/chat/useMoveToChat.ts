import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { useConfirm } from '../../hooks/useConfirm';
import { draftHoldOf, handOverDraft, lockDraft, sessionDraftKey, windowDraftKey } from '../transcript/composerDraftStore';
import { clearHandOver, markHandOver } from '../transcript/transcriptDrafts';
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

/** What a preview says of the window: what is typed there, and which conversation it is. */
export interface MoveSeen {
  draft: { text: string; truncated: boolean; fingerprint: string } | null;
  conversation: { title: string | null; lastMessage: string | null } | null;
}

export type MoveStage =
  | { kind: 'checking' }
  | { kind: 'confirm'; shown: MoveSeen }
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
  /** The preview last read: the input it showed is the only one the move may lose. */
  const shown = useRef<MoveSeen>({ draft: null, conversation: null });
  const confirmAgain = () => setStage({ kind: 'confirm', shown: shown.current });
  const params = { id: String(windowId) };

  // From the first look until the chat has what is written there, or a reason is shown, the window's chat takes nothing.
  const holding = stage.kind !== 'refused';
  useEffect(() => (holding ? lockDraft(windowDraftKey(windowId)) : undefined), [holding, windowId]);

  const failed = (error: unknown) => setStage({ kind: 'refused', refusal: { error: error instanceof Error ? error.message : String(error) } });

  /** Says so when something of what is written in the window's chat is still on its way. */
  const held = (): boolean => {
    const hold = draftHoldOf(windowDraftKey(windowId));
    if (hold) setStage({ kind: 'refused', refusal: { code: `draft_${hold}`, error: hold } });
    return hold !== null;
  };

  /** `endSeen`: what of the terminal the person agreed to end, for this one request only. */
  const post = async (conversation?: 'terminal' | 'chat', endSeen?: string): Promise<void> => {
    if (held()) return;
    setStage({ kind: 'moving' });
    markHandOver(windowDraftKey(windowId));
    const { status, body } = await callApiWithStatus('POST /api/windows/:id/session', {
      params,
      body: {
        projectId, permissionMode, ...(shown.current.draft && { draft: shown.current.draft.fingerprint }),
        ...(endSeen !== undefined && { end: true, endSeen }), ...(conversation && { conversation, seen: seen.current }),
      },
    });
    if (status === 201) {
      const session = body as ChatSession;
      // Before the window is closed: what was written in its chat goes on in this one.
      handOverDraft(windowDraftKey(windowId), sessionDraftKey(session.id));
      return onMoved(session);
    }
    const refusal = refusalOf(body) ?? { error: `HTTP ${status}` };
    // Refused with nothing changed: what is written stays the window's. A row this move made and that stays is one to go
    // back from; `conversation_taken` names a chat that was there before.
    if (status < 500 && (refusal.sessionId === undefined || refusal.code === 'conversation_taken')) clearHandOver(windowDraftKey(windowId));
    // What is typed there changed since it was shown: it is shown again, whatever was said about asking.
    if (refusal.code === 'draft_changed') return preview(true);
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
    })) return confirmAgain();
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

  /** Reads what is there and asks; told not to ask, it moves at once unless something would be lost. */
  const preview = async (ask: boolean): Promise<void> => {
    if (held()) return;
    setStage({ kind: 'checking' });
    const { status, body } = await callApiWithStatus('GET /api/windows/:id/session', { params, query: { projectId: String(projectId) } });
    if (status !== 200) return setStage({ kind: 'refused', refusal: refusalOf(body) ?? { error: `HTTP ${status}` } });
    const read = body as MoveSeen & { refusal: SessionRefusal | null };
    if (read.refusal) return setStage({ kind: 'refused', refusal: read.refusal });
    shown.current = { draft: read.draft, conversation: read.conversation };
    if (!ask && !read.draft) return post();
    confirmAgain();
  };

  const check = () => preview(readStored(SKIP_KEY) !== 'true');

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
    cancelChoice: () => { setChoosing(null); confirmAgain(); },
  };
}
