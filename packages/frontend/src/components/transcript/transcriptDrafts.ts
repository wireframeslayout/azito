// 会話ビューの入力バー下書きを localStorage に永続化するユーティリティ（F2）。
// 入力欄の文そのものは composerDraftStore が持ち、ここはその写しの読み書きだけを行う。

import { conversationWritesClosed } from '../../lib/browserScope';

const DRAFT_KEY_PREFIX = 'azito.transcript.draft.';

function draftKey(sessionId: string): string {
  return `${DRAFT_KEY_PREFIX}${sessionId}`;
}

/** 保存済み下書きを読む。未保存 or localStorage 不可時は空文字を返す。 */
export function loadDraft(sessionId: string): string {
  try {
    return localStorage.getItem(draftKey(sessionId)) ?? '';
  } catch {
    // プライベートブラウジング等で localStorage が使えない場合は下書き機能自体を無効化する
    // （下書き保存は補助機能であり、必須データの欠落ではない）。
    return '';
  }
}

/** 下書きを保存する。空文字は「下書きなし」を意味するためエントリごと削除する。保存できたかを返す。 */
export function saveDraft(sessionId: string, text: string): boolean {
  try {
    if (text === '') localStorage.removeItem(draftKey(sessionId));
    else if (conversationWritesClosed()) return false;
    else localStorage.setItem(draftKey(sessionId), text);
    return true;
  } catch {
    // 上記と同様、保存できなくても入力自体は継続する。
    return false;
  }
}

/** Told what the draft held when another tab of the browser removes it. Returns how to stop. */
export function onDraftRemovedElsewhere(sessionId: string, listener: (removed: string) => void): () => void {
  const heard = (event: StorageEvent) => {
    if (event.key === draftKey(sessionId) && event.newValue === null && event.oldValue !== null) listener(event.oldValue);
  };
  window.addEventListener('storage', heard);
  return () => window.removeEventListener('storage', heard);
}

/** 送信成功時などに下書きを明示的に破棄する。 */
export function clearDraft(sessionId: string): boolean {
  return saveDraft(sessionId, '');
}

const ATTACHMENTS_KEY_PREFIX = 'azito.transcript.attachments.';

/** An uploaded file as the backup keeps it. `size` is null for one taken out of a sent message. */
export interface DraftAttachment {
  path: string;
  name: string;
  size: number | null;
  mediaType: string;
}

function isDraftAttachment(value: unknown): value is DraftAttachment {
  const item = value as Partial<DraftAttachment> | null;
  return typeof item?.path === 'string' && typeof item.name === 'string' && typeof item.mediaType === 'string'
    && (item.size === null || typeof item.size === 'number');
}

/** Kept under a key of its own: the text's copy stays plain text, as earlier versions wrote and read it. */
export function loadAttachments(sessionId: string): DraftAttachment[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(`${ATTACHMENTS_KEY_PREFIX}${sessionId}`) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(isDraftAttachment) : [];
  } catch {
    // 下書きの文と同じく補助機能: 読めない控えは無いものとして扱う。
    return [];
  }
}

export function saveAttachments(sessionId: string, attachments: DraftAttachment[]): boolean {
  try {
    if (attachments.length === 0) localStorage.removeItem(`${ATTACHMENTS_KEY_PREFIX}${sessionId}`);
    else if (conversationWritesClosed()) return false;
    else localStorage.setItem(`${ATTACHMENTS_KEY_PREFIX}${sessionId}`, JSON.stringify(attachments));
    return true;
  } catch {
    return false;
  }
}

/** How many inputs (also those of a conversation not made yet) hold a text or attached files. */
export function unsentDraftCount(): number {
  const inputs = new Set<string>();
  for (const key of Object.keys(localStorage)) {
    const prefix = [DRAFT_KEY_PREFIX, ATTACHMENTS_KEY_PREFIX].find((candidate) => key.startsWith(candidate));
    if (prefix) inputs.add(key.slice(prefix.length));
  }
  return inputs.size;
}

const SENT_KEY_PREFIX = 'azito.transcript.sentAttachments.';
const MAX_SENT_PATHS = 100;

/** The paths that have gone out as attachments from this key, latest last: a message given back is taken apart by them. */
export function loadSentPaths(sessionId: string): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(`${SENT_KEY_PREFIX}${sessionId}`) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((path): path is string => typeof path === 'string') : [];
  } catch {
    return [];
  }
}

export function saveSentPaths(sessionId: string, paths: readonly string[]): void {
  if (paths.length === 0 || conversationWritesClosed()) return;
  try {
    localStorage.setItem(`${SENT_KEY_PREFIX}${sessionId}`, JSON.stringify([...loadSentPaths(sessionId), ...paths].slice(-MAX_SENT_PATHS)));
  } catch {
    // 保存できないときは、戻した文にパスが文字のまま残る（送る内容は変わらない）。
  }
}

/** The paths follow what is moved from one key to another. */
export function moveSentPaths(from: string, to: string): void {
  saveSentPaths(to, loadSentPaths(from).filter((path) => !loadSentPaths(to).includes(path)));
  try {
    localStorage.removeItem(`${SENT_KEY_PREFIX}${from}`);
  } catch {
    // 消せなくても、元の鍵はもう読まれない。
  }
}

const HAND_OVER_KEY_PREFIX = 'azito.transcript.handOver.';

/**
 * Left by a move (or the way back) that was asked for, until its answer says what became of what is written under the
 * key: it stays only where the answer never came.
 */
export function markHandOver(sessionId: string): void {
  try {
    localStorage.setItem(`${HAND_OVER_KEY_PREFIX}${sessionId}`, '1');
  } catch {
    // 保存できないときは、返事が届かなかった書きかけは拾われない（元の鍵に残る）。
  }
}

export function clearHandOver(sessionId: string): void {
  try {
    localStorage.removeItem(`${HAND_OVER_KEY_PREFIX}${sessionId}`);
  } catch {
    // 消せなくても、閉じたウィンドウの鍵しか拾われない。
  }
}

export function isHandOverMarked(sessionId: string): boolean {
  try {
    return localStorage.getItem(`${HAND_OVER_KEY_PREFIX}${sessionId}`) !== null;
  } catch {
    return false;
  }
}
