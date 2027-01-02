// GET /api/transcripts, GET /api/transcripts/:agent/:id のレスポンス型。
// サーバー側の型（packages/server/src/modules/transcripts/sources/TranscriptSource.ts）とフィールドを一致させる。
import type { ContractTranscriptBlock } from '@azito/contract';
import type { ThreadMarkIds } from '../chat/marks/placeMarks';
import type { MessageState } from '../messages/messageStatus';

export interface SessionSummary {
  sessionId: string;
  /** このセッションを供給したソースの agentType（'claude' | 'codex' など）。 */
  agentType: string;
  projectDir: string;
  cwd: string | null;
  mtimeMs: number;
  sizeBytes: number;
  preview: string;
}

export type TranscriptBlock = ContractTranscriptBlock;

/** A picture or a file of the conversation. */
export type MediaBlock = Extract<TranscriptBlock, { kind: 'media' }>;

export type TranscriptEntryType = 'user' | 'assistant' | 'system' | 'tool' | 'other' | 'interrupted' | 'command' | 'interaction';

/** interaction フィールド1件の入力表現。サーバー側 TranscriptInteractionField と一致させる。 */
export interface TranscriptInteractionField {
  id: string;
  label: string;
  input: 'select' | 'multiselect' | 'text';
  options?: { value: string; label: string; description?: string }[];
}

export interface TranscriptInteractionAnswer {
  fieldId: string;
  value: string;
}

/**
 * type === 'interaction' のエントリが持つ、確定した対話イベントの正規化表現。kind は閉じたユニオン。
 * 現状は 'question'（AskUserQuestion 由来の質問＋回答）のみ。将来 'approval'（承認確認）等を追加予定。
 */
export interface TranscriptInteraction {
  kind: 'question';
  source: { origin: 'tool'; name: string };
  fields: TranscriptInteractionField[];
  /**
   * 決着の仕方。'answered' は選択肢または自由記述で回答が確定（answers を伴う）。'declined' は選択肢を
   * 使わずに決着した状態（チャットで明確化を求めた・Esc でキャンセル）で answers を持たない。
   * 省略時は 'answered' 相当として扱う（後方互換）。サーバー側 TranscriptInteraction と一致させる。
   */
  outcome?: 'answered' | 'declined';
  answers?: TranscriptInteractionAnswer[];
}

export interface TranscriptEntry {
  uuid: string;
  /**
   * 'interrupted' はユーザーによる中断（停止ボタン等）を表す。blocks は空 — user/assistant 発話
   * バブルではなく専用の控えめな終端行として描画する（styles/InterruptedRow.tsx）。
   * 'command' はエージェント CLI 自身のローカルスラッシュコマンド実行（例: /model）を表す。blocks は
   * コマンド出力（あれば）の text ブロック。専用の控えめな行として描画する（styles/CommandRow.tsx）。
   * 現状 Claude のみが生成する（サーバー側 TranscriptSource のドキュメント参照）。
   * 'interaction' はエージェントとユーザーの構造化された対話イベント（現状は AskUserQuestion の
   * 質問＋回答）を表す。blocks は空、`interaction` フィールドに正規化データを持つ。専用のカードとして
   * 描画する（styles/InteractionCard.tsx）。決着後にのみ生成される（質問オープン中は生成しない） —
   * 選択肢以外で決着した場合は interaction.outcome === 'declined' となる。
   */
  type: TranscriptEntryType;
  timestamp: string | null;
  blocks: TranscriptBlock[];
  /** type === 'command' のときのみ設定。コマンド名（例: "/model"）。引数があれば "name args" の形。 */
  commandName?: string;
  /** type === 'assistant' のときのみ設定され得る。このターンで使われたモデル名（取得できない場合は省略）。 */
  model?: string;
  /** type === 'interaction' のときのみ設定。 */
  interaction?: TranscriptInteraction;
  /**
   * type === 'system' のときのみ設定され得るサブ種別。どれも人が書いたものではない。
   * - 'task_notification': バックグラウンドタスクの完了通知。blocks[0] は `<summary>` の内容（無ければ空文字列）
   * - 'peer_message': ほかのセッション・サブエージェントから届いた連絡。blocks[0] は本文、`peerName` は送り主
   * - 'compact_summary': 会話の圧縮で Claude Code が書いた要約
   * - 'inserted': そのほか Claude Code が自動で入れた文（スキルの本文、フックの文、画像の注記など）
   */
  systemKind?: 'task_notification' | 'peer_message' | 'compact_summary' | 'inserted';
  /** systemKind === 'peer_message' のとき、記録に送り主の名前があれば設定。 */
  peerName?: string;
  /** type === 'assistant' のときのみ: API のメッセージ ID。流れてきた文と記録の対応に使う。 */
  messageId?: string;
  /** The text a turn ended with: a conversation can be forked from here. */
  turnEnd?: true;
  /** Put in by the screen only: the entry is a message between conversations (`messages/inline/placeMessages.ts`). */
  conversationMessage?: ConversationMessageView;
  /** Likewise: the entry is the row of what was made here (`chat/marks/placeMarks.ts`). */
  threadMarks?: ThreadMarkIds;
}

export type ConversationMessageView = { peerName: string } & (
  | { direction: 'in'; load: 'loading' | 'failed' | 'loaded' }
  | { direction: 'out'; state: MessageState; reason: string | null }
);

export interface ReadSessionResult {
  entries: TranscriptEntry[];
  nextOffset: number;
  truncated: boolean;
  /** 返却範囲の先頭バイト位置。上方向ページング（?before=）に渡す境界値。 */
  startOffset: number;
  /** startOffset より前にまだ読んでいないデータがあるか（上方向ページング可能か）。 */
  hasOlder: boolean;
  /** リクエストに windowId を付けた場合のみ設定。true の間、会話末尾に「回答待ち」バナーを表示する。 */
  pendingInteraction?: boolean;
  /**
   * pendingInteraction が true で、かつシグナルが質問内容そのものを伴っていた場合のみ設定
   * （PreToolUse hook または会話ファイルからの復元に由来）。バナーの代わりに回答可能な質問カードを出すための材料。
   * 内容なし（Notification hook のみ）のときは undefined のまま＝従来どおりバナーに退化する。
   */
  pendingQuestion?: PendingQuestion;
  /** pendingInteraction が true で質問内容が無いとき、その理由が分かっていれば設定される（バナーに添える）。 */
  pendingContentIssue?: PendingContentIssue;
  /** 会話のあるサーバーのエージェントが古く、画像とファイルが出ない。 */
  mediaUnsupported?: true;
}

/** サーバー側 interactionContent.ts の DigitKeyBlocker と同じ値。 */
export type TerminalOnlyReason = 'not_ask_user_question' | 'multiple_questions' | 'multi_select' | 'preview' | 'option_count' | 'pane_unknown' | 'screen_unreadable' | 'cursor_on_free_input';

/** サーバー側 interactionContent.ts の InteractionContentIssue と同じ値。 */
export type PendingContentIssue = 'too_large' | 'invalid_shape' | 'no_node';

/** 端末の画面から読み取ったピッカーの選択肢。number は画面に描かれた番号（送る数字キーそのもの）。 */
export interface PendingQuestionScreenOption {
  number: number;
  label: string;
  description: string | null;
}

/**
 * 端末の画面から読み取った、いまのピッカー（サーバー側 PickerScreenView）。カードに出して答えさせるのはこちらで、番号は画面のものなので、
 * 利用者が見ている選択肢と送る番号は必ず一致する。折り返しのつなぎ方の違いは文の見た目にだけ出る。
 */
export interface PendingQuestionScreen {
  /** 見出し（チップの文）。 */
  header: string;
  question: string;
  /** 1..n の選択肢。Claude Code が足す末尾の項目（Type something. / Chat about this）は含まない。 */
  options: PendingQuestionScreenOption[];
  /** 読み取ったときの画面の指紋。回答に添え、送る直前の画面が同じと確かめられたときだけ番号が送られる。 */
  fingerprint: string;
}

/** オープン中の AskUserQuestion（サーバー側 InteractionMonitor の pending state 由来）。 */
export interface PendingQuestion {
  /** ハブが持つ質問の内容（フックの内容）。無いときは空。画面のピッカーを読めないとき・答えられない形のときの表示に使う。 */
  questions: PendingQuestionItem[];
  /** 端末の画面から読み取ったピッカー。読めていないときは無い。 */
  screen?: PendingQuestionScreen;
  /**
   * チャットから答えられる形か（サーバー側の判定そのもの。回答の受け付けも同じ判定）。画面のピッカーを読めていて、1 問・単一選択の形か、
   * まとめて答えられる形（`answersAsSet`）のときだけ true。false の質問は内容を表示するだけで、端末での回答へ誘導する。
   */
  answerable: boolean;
  /**
   * 全部の質問にまとめて答える形か（複数の質問・複数選択）。true のとき、カードには `questions`（フックの内容）を出し、質問ごとの選択をまとめて送る。
   * サーバーが端末の画面と照らしながらキーを順に送る。無いときは、`screen` の選択肢 1 つを送る。
   */
  answersAsSet?: true;
  /** answerable が false のとき、その理由（サーバー側 DigitKeyBlocker）。端末への案内文を選ぶ。 */
  terminalOnlyReason?: TerminalOnlyReason;
  /** ハブが質問を知った時刻（epoch ms）。 */
  openedAt: number;
  /**
   * 質問の識別子（Claude Code の AskUserQuestion の tool_use ID）。質問の追跡と、質問が差し替わったことの検知に使い、回答に添える。
   * どのピッカーに送るかは識別子ではなく画面の指紋が決める。識別子を持たない質問（古いフック）でも、画面を読めていれば答えられる。
   */
  toolUseId?: string;
}

export interface PendingQuestionItem {
  question: string;
  header?: string;
  multiSelect: boolean;
  options: PendingQuestionOption[];
}

export interface PendingQuestionOption {
  label: string;
  description?: string;
  /** プレビューつきの選択肢（横並びのピッカー）。プレビュー本文は運ばない。 */
  hasPreview?: boolean;
}

/** GET /api/transcripts/:agent/:id?before=<offset> のレスポンス型（上方向ページング）。 */
export interface ReadSessionBeforeResult {
  entries: TranscriptEntry[];
  /** 返却範囲の先頭バイト位置。次の上方向ページングではこの値を before に渡す。 */
  prevOffset: number;
  /** prevOffset より前にまだ読んでいないデータがあるか。 */
  hasOlder: boolean;
  /** {@link ReadSessionResult.mediaUnsupported} */
  mediaUnsupported?: true;
}

/** What a send refused over the agent's input shows of it (server: `chatInputGuard.ts`). */
export interface VisibleInput {
  text: string;
  truncated: boolean;
  fingerprint: string;
}

export interface TranscriptErrorResponse {
  error: string;
  code?: string;
  input?: VisibleInput;
  /** The `@W-` references that stopped the message. */
  numbers?: string[];
}

/**
 * セッションを解決できなかった理由（サーバー側 WindowSessionResolver の UnresolvedReason と一致させる）。
 * unsupported_server: 会話ログを読めないサーバー / no_recent_session: 対応するセッションが無い /
 * agent_unreachable: エージェントサーバーに届かない（offline）/ agent_outdated: エージェントが古く会話ログ API が無い /
 * agent_bad_response: エージェントの応答が取り決めに合わない。
 */
export type UnresolvedReason = 'unsupported_server' | 'no_recent_session' | 'agent_unreachable' | 'agent_outdated' | 'agent_bad_response';

// GET /api/transcripts/resolve-window のレスポンス型（Issue #69 Phase E-1/E-2、仕様調整3で
// best-effort フィールドを追加）。サーバー側の型
// （packages/server/src/modules/transcripts/WindowSessionResolver.ts）とフィールドを一致させる。
export type ResolveWindowResult =
  | {
      resolved: true;
      agentType: string;
      sessionId: string;
      paneId: string;
      agentDetected: boolean;
      /** そのエージェントがローカルスラッシュコマンドをセッションログへ記録するか（実装C、PromptInputBar のヒント表示に使う）。agentType 不明時は undefined。 */
      slashCommandsVisibleInLog?: boolean;
    }
  | {
      resolved: false;
      reason: UnresolvedReason;
      /** セッション未解決でもウィンドウ直接入力（/transcripts/window-input）のために提供される best-effort な pane 解決結果。 */
      paneId?: string;
      agentType?: string;
      agentDetected: boolean;
      /** そのエージェントがローカルスラッシュコマンドをセッションログへ記録するか（実装C、PromptInputBar のヒント表示に使う）。agentType 不明時は undefined。 */
      slashCommandsVisibleInLog?: boolean;
    };
