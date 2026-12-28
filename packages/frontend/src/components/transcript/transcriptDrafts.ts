// 会話ビューの入力バー下書きを localStorage に永続化するユーティリティ（F2）。
// 鍵の分け方と、300msデバウンス保存は呼び出し側（useComposerDraft）の責務とする。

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
    else localStorage.setItem(draftKey(sessionId), text);
    return true;
  } catch {
    // 上記と同様、保存できなくても入力自体は継続する。
    return false;
  }
}

/** 送信成功時などに下書きを明示的に破棄する。 */
export function clearDraft(sessionId: string): boolean {
  return saveDraft(sessionId, '');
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
 * デバウンス保存を行うヘルパー。呼び出し側（useComposerDraft）はコンポーネントの生存期間中
 * 1つのインスタンスを保持し、アンマウント時・依存キー変更時のクリーンアップで
 * `cancel` ではなく `flush` を呼ぶことで、デバウンス猶予内の離脱による下書き消失を防ぐ。
 */
export function createDebouncedDraftSaver(delayMs: number, write: (sessionId: string, text: string) => void): DebouncedDraftSaver {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: { sessionId: string; text: string } | null = null;

  function flush(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (pending) {
      write(pending.sessionId, pending.text);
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
