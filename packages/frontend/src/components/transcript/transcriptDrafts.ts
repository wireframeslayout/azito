// 会話ビューの入力バー下書きを localStorage に永続化するユーティリティ（F2）。
// セッション毎にキーを分け、300msデバウンス保存は呼び出し側（PromptInputBar）の責務とする。

import { appendPaths } from '../../lib/windowAttachment';
import { TEXT_SEPARATOR } from '../../lib/chatOutbox';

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

/** 下書きを保存する。空文字は「下書きなし」を意味するためエントリごと削除する。 */
export function saveDraft(sessionId: string, text: string): void {
  try {
    if (text === '') {
      localStorage.removeItem(draftKey(sessionId));
      return;
    }
    localStorage.setItem(draftKey(sessionId), text);
  } catch {
    // 上記と同様、保存できなくても入力自体は継続する。
  }
}

/** 送信成功時などに下書きを明示的に破棄する。 */
export function clearDraft(sessionId: string): void {
  try {
    localStorage.removeItem(draftKey(sessionId));
  } catch {
    // 上記と同様。
  }
}

type DraftAppendListener = (paths: readonly string[]) => void;
const appendListeners = new Map<string, Set<DraftAppendListener>>();

/**
 * その会話（`sessionId` = draftKey）の下書きへ後から足されるパス（`appendToDraft`）を、いまマウントしている入力欄が受け取る。
 * 入力欄が作り直されても、古い入力欄で始めたアップロードのパスを新しい入力欄へ渡すための経路。戻り値は購読の解除。
 */
export function subscribeToDraftAppends(sessionId: string, listener: DraftAppendListener): () => void {
  const listeners = appendListeners.get(sessionId) ?? new Set<DraftAppendListener>();
  listeners.add(listener);
  appendListeners.set(sessionId, listeners);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) appendListeners.delete(sessionId);
  };
}

/**
 * 入力欄に差し込めないパス（アップロード中に会話を切り替えた・その入力欄が外れた）を、その会話の下書きの末尾へ足す。
 * その会話の入力欄がいまマウントしていれば、そこへ渡す（入力欄の文字が正で、あとからデバウンス保存される。ここで保存すると
 * 保留中の保存に上書きされて消える）。無ければ保存済みの下書きへ足す。
 */
export function appendToDraft(sessionId: string, paths: readonly string[]): void {
  const listeners = appendListeners.get(sessionId);
  if (listeners && listeners.size > 0) {
    for (const listener of [...listeners]) listener(paths);
    return;
  }
  saveDraft(sessionId, appendPaths(loadDraft(sessionId), paths));
}

type DraftChange = (current: string) => string;
const changeListeners = new Map<string, Set<(change: DraftChange) => void>>();

/** The input that is mounted for this conversation takes changes made to its draft from outside (see `changeDraft`). */
export function subscribeToDraftChanges(sessionId: string, listener: (change: DraftChange) => void): () => void {
  const listeners = changeListeners.get(sessionId) ?? new Set();
  listeners.add(listener);
  changeListeners.set(sessionId, listeners);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) changeListeners.delete(sessionId);
  };
}

/** Changes what is being written for a conversation: in its input when one is mounted (which then saves it), else as stored. */
export function changeDraft(sessionId: string, change: DraftChange): void {
  const listeners = changeListeners.get(sessionId);
  if (listeners && listeners.size > 0) {
    for (const listener of [...listeners]) listener(change);
    return;
  }
  saveDraft(sessionId, change(loadDraft(sessionId)));
}

export interface DebouncedDraftSaver {
  /** 保存を delayMs 後に予約する。連続呼び出しは直前の予約を上書きする（デバウンス）。 */
  schedule(sessionId: string, text: string): void;
  /** 保留中の予約があれば、待たずに即座に保存して予約を消化する。無ければ何もしない。 */
  flush(): void;
}

/**
 * デバウンス保存を行うヘルパー。呼び出し側（PromptInputBar）はコンポーネントの生存期間中
 * 1つのインスタンスを ref に保持し、アンマウント時・依存キー変更時のクリーンアップで
 * `cancel` ではなく `flush` を呼ぶことで、デバウンス猶予内の離脱による下書き消失を防ぐ。
 */
export function createDebouncedDraftSaver(delayMs: number): DebouncedDraftSaver {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: { sessionId: string; text: string } | null = null;

  function flush(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (pending) {
      saveDraft(pending.sessionId, pending.text);
      pending = null;
    }
  }

  function schedule(sessionId: string, text: string): void {
    if (timer !== null) clearTimeout(timer);
    pending = { sessionId, text };
    timer = setTimeout(() => {
      timer = null;
      flush();
    }, delayMs);
  }

  return { schedule, flush };
}

/**
 * The conversation of a window is now known: what was written for `window-<id>` moves in front of the conversation's
 * own draft, and the old key is removed. Returns what was moved ('' when nothing was).
 */
export function moveWindowDraft(windowId: number, sessionId: string): string {
  const fromKey = `window-${windowId}`;
  if (fromKey === sessionId) return '';
  const moved = loadDraft(fromKey);
  if (moved === '') return '';
  const current = loadDraft(sessionId);
  saveDraft(sessionId, current.trim() ? `${moved}${TEXT_SEPARATOR}${current}` : moved);
  clearDraft(fromKey);
  return moved;
}
