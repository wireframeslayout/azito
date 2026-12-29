// トランスクリプト正規化スキーマ（TranscriptEntry: text/thinking/tool_use/tool_result）と
// それを供給するソースの抽象。Claude Code / Codex など、エージェントごとの JSONL 形式の違いは
// 各 *TranscriptSource 実装（sources/ClaudeTranscriptSource.ts, sources/CodexTranscriptSource.ts）
// に閉じ込め、routes/フロントはこのスキーマだけを見る。

export interface SubagentSummary {
  id: string;
  name: string;
  description: string;
  agentType: string;
  model: string | null;
  status: 'finished' | 'unknown';
  /** 親の会話で起動した `tool_use` の ID。記録していない版の Claude Code では null。 */
  toolUseId: string | null;
  /** 子の会話が始まった時刻。分からないときは null。 */
  startedAtMs: number | null;
}

export interface SessionSummary {
  sessionId: string;
  /** このセッションを供給したソースの agentType（'claude' | 'codex' など）。 */
  agentType: string;
  projectDir: string;
  /** JSONL 行の cwd フィールドから拾った実パス。見つからなければ null（projectDir はエンコード済みで復元不能なため）。 */
  cwd: string | null;
  mtimeMs: number;
  sizeBytes: number;
  preview: string;
}

export type TranscriptBlock =
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  /** `toolUseId` はサブエージェントを起動する呼び出しにだけ付く。 */
  | { kind: 'tool_use'; name: string; input: string; truncated: boolean; toolUseId?: string }
  | { kind: 'tool_result'; text: string; truncated: boolean; isError?: boolean }
  /** 画像とファイル。中身は持たない（`mediaId` で取りに行く。transcripts/media）。 */
  | { kind: 'media'; mediaId: string; name: string; mediaType: string; size: number | null; state: 'ready' | 'expired' | 'unsupported' | 'unreadable'; path?: string };

export type TranscriptEntryType = 'user' | 'assistant' | 'system' | 'tool' | 'other' | 'interrupted' | 'command' | 'interaction';

/** interaction フィールド1件の入力表現。 */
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
 * type === 'interaction' のエントリが持つ、確定した対話イベントの正規化表現。
 * kind は閉じたユニオン。現状は 'question'（AskUserQuestion 由来の質問＋回答）のみ。将来
 * 'approval'（承認確認）等を追加する予定だが、追加時もここに列挙し閉じたユニオンを保つ。
 */
export interface TranscriptInteraction {
  kind: 'question';
  source: { origin: 'tool'; name: string };
  fields: TranscriptInteractionField[];
  /**
   * この対話がどう決着したか。'answered' は選択肢または自由記述で回答が確定した状態（answers を伴う）。
   * 'declined' は選択肢を使わずに決着した状態 — ユーザーが CLI の「Chat about this」等でチャット側へ
   * 明確化を求めた、または Esc でキャンセルした場合（実データで確認、判定は
   * ClaudeTranscriptSource.isDeclinedToolUseResult 参照）。'declined' では answers を持たない。
   * 省略可（optional）なのは後方互換のため — この項目を持たない過去のレスポンスは answered とみなす。
   */
  outcome?: 'answered' | 'declined';
  answers?: TranscriptInteractionAnswer[];
}

export interface TranscriptEntry {
  uuid: string;
  /**
   * 'interrupted' はユーザーによる中断（停止ボタン等）を表す特別な種別。blocks は空（または理由
   * テキスト1件）で、フロントは通常の user/assistant 発話バブルではなく専用の控えめな終端行として
   * 描画する（liveStatus の判定でも「応答完了」と同様に扱い、カウントアップを止める）。
   * 'command' はエージェント CLI 自身のローカルスラッシュコマンド実行（例: /model）を表す。blocks には
   * コマンド出力（stdout/stderr、ANSI エスケープ除去済み）を text ブロックとして持たせる（出力なしなら
   * 空配列）。commandName が設定されていればコマンド行として、無ければ単独の出力のみとして描画する
   * （フロントは通常の user/assistant 発話バブルではなく専用のコマンド行として描画する）。command
   * エントリは、ローカルコマンド実行をセッション JSONL に記録するエージェント種別（現状 Claude Code）
   * のみが生成する — CLI がそもそもログに書かないエージェント種別（例: Codex の TUI ローカルコマンド）
   * では発生しない。
   * 'interaction' はエージェントとユーザーの構造化された対話イベント（現状は AskUserQuestion の
   * 質問＋回答）を表す。blocks は空、`interaction` フィールドに正規化データを持つ。transcript 層は
   * 確定した事実のみを扱う方針のため、質問がオープン中（未回答）の状態は生成しない — Claude Code は
   * 決着後にまとめて tool_use + tool_result を JSONL へ書き込む（質問オープン中は何も書かれない、
   * 実データで確認）。選択肢以外で決着した場合（チャットでの明確化・Esc キャンセル）も決着済みの
   * 事実として `interaction.outcome === 'declined'` のエントリを生成する。生成元の
   * tool_use/tool_result は汎用の 'tool' 種別としては表示せず、この 'interaction' エントリに置き換える。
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
  /** type === 'assistant' のみ: この行が属する API のメッセージ ID。流れてきた文と記録の対応に使う。 */
  messageId?: string;
  /** 返事の本文の行で、そこで回が終わったもの（Claude Code の `stop_reason`）。ここから会話をフォークできる。 */
  turnEnd?: true;
}

export interface ReadSessionResult {
  entries: TranscriptEntry[];
  nextOffset: number;
  truncated: boolean;
  /** 返却範囲の先頭バイト位置。上方向ページング（readSessionBefore の before）に渡す境界値。 */
  startOffset: number;
  /** startOffset より前にまだ読んでいないデータがあるか（上方向ページング可能か）。 */
  hasOlder: boolean;
  /**
   * このセッションを保持するウィンドウが現在ユーザーの回答待ちか（Phase B リアルタイム未回答検出、
   * InteractionMonitor 参照）。GET /api/transcripts/:agent/:id にクエリ windowId を渡した場合のみ
   * ルート層（routes.ts の handleReadSession）が付与する — TranscriptSource 自体はこのフィールドを
   * 計算しない（windowId を知らないため、型定義のみここに置く）。
   */
  pendingInteraction?: boolean;
  /** 会話のあるサーバーのエージェントが古く、画像とファイルを伝えない。 */
  mediaUnsupported?: true;
}

export interface ReadSessionBeforeResult {
  entries: TranscriptEntry[];
  /** 返却範囲の先頭バイト位置。次の後方ページングではこの値を before に渡す。 */
  prevOffset: number;
  /** prevOffset より前にまだ読んでいないデータがあるか。 */
  hasOlder: boolean;
  /** {@link ReadSessionResult.mediaUnsupported} */
  mediaUnsupported?: true;
}

/** 後方ページングと差分読みの読み取り予算。maxExpandWindows: 1 で、巨大行のためのウィンドウ拡張（既定は最大8窓）を無効にする。 */
export interface ReadBudget {
  maxExpandWindows?: number;
}

export interface ListSessionsOptions {
  /** true なら preview を作らず（空文字）、cwd を拾うのに足りる先頭だけを読む。cwd 照合用の軽量一覧。 */
  metadataOnly?: boolean;
}

/**
 * 1エージェント種別分のトランスクリプト読み取りを提供するアダプタ。
 * 実装はファイル走査・行パースの詳細を持つが、返す値は上記の正規化スキーマに従う。
 * TranscriptReader は「会話ログのあるマシン上で」同期的に読むもの（ハブ自身 = local、または
 * エージェントプロセス）。ハブから見た読み取り口は非同期の TranscriptSource で、local は
 * LocalTranscriptSource（reader のラッパー）、リモートは AgentTranscriptSource（エージェント上の
 * reader を HTTP で呼ぶ）が実装する。
 *
 * 'command' 型の TranscriptEntry（ローカルスラッシュコマンド実行）は、CLI 自身がその実行を
 * セッション JSONL に記録するエージェント種別（現状 Claude Code のみ）の実装だけが生成する。
 * ログに書かないエージェント種別（例: Codex の TUI ローカルコマンド）では発生しない —
 * このケースはフロント側の入力バー注記（sources/profiles.ts の slashCommandsVisibleInLog）で
 * 別途ユーザーへ誘導する。
 */
export interface TranscriptReader {
  readonly agentType: string;
  listSubagents?(sessionId: string): SubagentSummary[] | null;
  readSubagent?(sessionId: string, agentId: string, offset?: number, before?: number, budget?: ReadBudget): ReadSessionResult | ReadSessionBeforeResult | null;
  listSessions(limit?: number, options?: ListSessionsOptions): SessionSummary[];
  /** `attachmentFolders`: the attachment folders this conversation may read; without them attached paths stay as text. */
  readSession(sessionId: string, offset?: number, budget?: ReadBudget, attachmentFolders?: readonly string[]): ReadSessionResult | null;
  /** The bytes of an image a record of the conversation holds (`mediaId` of its media block); null when it holds none there. */
  readImage(mediaId: string): Buffer | null;
  /**
   * before（既知の行境界バイト位置）より前を後方ページングで読む。セッション未検出は null。
   * budget を渡すと1回の読み取り量に上限を課せる（エージェント上の同期読み用）。省略時は reader の既定。
   */
  readSessionBefore(sessionId: string, before: number, budget?: ReadBudget, attachmentFolders?: readonly string[]): ReadSessionBeforeResult | null;
  getSessionCwd(sessionId: string): { cwd: string | null } | null;
  /**
   * セッションの会話ファイルが、このマシンの会話ログのどこかにあるか。他のメソッドと違い、探索が壊れたとき
   * （読めないフォルダー・I/O エラー）は null/false にせず例外を投げる — 「無い」と「確かめられない」を区別させるため。
   * 実装するのは、窓の復帰（respawn）が起動の前に確かめる必要のあるエージェント種別（Claude）だけ。
   */
  sessionExists?(sessionId: string): boolean;
  /**
   * セッション JSONL の最終更新時刻（epoch ms）。WindowSessionResolver の agentDetected 判定
   * （セッション活動シグナル層）用 — 直近更新されていれば「エージェントが書き込み中」とみなせる。
   * セッションが存在しない、または stat に失敗した場合は null。
   */
  getSessionMtimeMs(sessionId: string): number | null;
  /**
   * セッションの作成時刻（epoch ms）。WindowSessionResolver の tier3（cwd 照合フォールバック、
   * Issue #338 フォロー）が「このプロセスが作ったセッション」を mtime の古さに関わらず正当に
   * 採用するために使う — 作成時刻がプロセス起動時刻の近傍なら、そのプロセスが作ったセッションと
   * 判断できる（アイドルで mtime が更新されなくなっていても誤爆ではない）。セッションが存在しない、
   * または作成時刻を取得できない場合は null（このときフォールバック採用は行わず、従来の mtime
   * ベースの判定に委ねる）。
   */
  getSessionCreatedMs(sessionId: string): number | null;
  /**
   * セッション JSONL の末尾（小さなバイト窓のみ、実装は各ソースの getSessionTailState 参照）を読み、
   * 意味のある最後のレコードを稼働状態に分類する。`WindowSessionResolver.getActivityStatus()` の
   * mtime ベース判定（直近更新されていれば working）に重ねて使う — 中断直後は中断マーカー自体が
   * JSONL に書き込まれて mtime が更新されるため、mtime だけでは「稼働中」の偽陽性が生じる
   * （Issue #338 followup）。
   *
   * - 'terminal_interrupted': 最後の意味あるレコードが中断マーカー（停止ボタン等によるユーザー中断）。
   *   中断マーカー自体の書き込みが mtime を更新するため、mtime だけでは「稼働中」の偽陽性が生じる —
   *   このケースのみ、mtime が新しくても idle とみなしてよい（Issue #338 followup 退行修正）。
   * - 'terminal_local': 最後の意味あるレコードがローカルコマンド実行の完了（例: /model）。エージェント
   *   のターンを開始せず制御をユーザーに返した状態のため、mtime が新しくても idle とみなしてよい
   *   （Issue #338 コードレビュー指摘: ローカルコマンド完了だけで mtime 更新→120秒 working になる
   *   偽 working を防ぐ）。
   * - 'terminal_final': 最後の意味あるレコードがエージェントの最終応答（最後のブロックが text で
   *   終わる assistant エントリ）。ユーザーによる中断ではない正常な完了。呼び出し元
   *   （getActivityStatus）はこれを working とは扱わず（P3: 観測窓のための偽 working を廃止）、
   *   lastEntryTimestampMs を「完了時刻」として上位（AgentActivityMonitor の reason='completed'
   *   遷移）へ渡す。
   * - 'in_progress': 最後が user 発話・tool_use・tool_result 等（応答待ち、または実行中）。
   * - 'unknown': ファイルが読めない、セッションが存在しない、パースできない、または末尾窓に意味の
   *   あるレコードが見つからない。いずれも「意味あるエントリを一度も観測できていない」ため、呼び出し元
   *   は working の根拠にしてはならない（P3: mtime フォールバック禁止。`claude --resume` の
   *   housekeeping レコードだけで mtime が更新されるため、mtime に倒すとリスポーン直後の
   *   ウィンドウが偽 working になる）。
   *
   * 将来別のエージェント種別を追加する場合、この契約（terminal_interrupted/terminal_local/
   * terminal_final/in_progress/unknown の意味）に従って実装するだけで、getActivityStatus 側の
   * ロジック変更なしに稼働判定へ反映される。
   *
   * lastEntryTimestampMs（Issue #338 リスポーン誤検知修正）: state の分類元となった、その末尾の
   * 意味あるエントリ自身の timestamp（epoch ms、エントリに timestamp が無ければ null）。`claude
   * --resume` はセッション JSONL 起動時に housekeeping レコード（ai-title/mode/permission-mode/
   * file-history-snapshot 等 — TranscriptEntry に正規化されない種別）を書き込み、ファイル mtime を
   * 更新するが、これらは classifyTailEntry の対象にならない（末尾窓スキャンが自動的に読み飛ばす）
   * ため state 自体は歪まない。しかし呼び出し元が「mtime が新しい」ことだけを根拠に再新性を判定すると、
   * 意味のある最後のエントリ（例: 古い terminal_final の応答）から実際には何もしていないのに
   * working と誤判定してしまう。呼び出し元は再新性の一次根拠として mtime ではなく
   * lastEntryTimestampMs を使うこと（null の場合のみ mtime にフォールバックする）。
   */
  getSessionTailState(sessionId: string, heldToolUseId?: string): Promise<SessionTailState>;
  /** Claude only. Started at `since` (epoch ms) or later; null when the conversation is not there. */
  runningBackground?(sessionId: string, since: number): BackgroundTasks | null;
}

/** What goes on in a `claude`'s conversation: its turn, and what it started in the background and may still be running. */
export interface BackgroundTasks {
  /** By description, matched by the IDs the record gives. */
  running: string[];
  /** Something was started whose ID the record does not give: whether it ended cannot be told. */
  unidentified: boolean;
  /** The record ends in the middle of a turn: its last reply did not end it, and it was not interrupted. */
  midTurn: boolean;
}

export type TailState = 'in_progress' | 'terminal_interrupted' | 'terminal_local' | 'terminal_final' | 'unknown';

/** `AskUserQuestionTail.answeredIds` の上限（新しい方を残す。上限より古い回答は「分からない」= 質問を閉じない側に倒れる）。 */
export const MAX_ANSWERED_IDS = 512;
/** `AskUserQuestionTail.unanswered` の上限（新しい方を残す）。 */
export const MAX_UNANSWERED_CALLS = 16;

/** 注目した質問（呼び出し元が渡した tool_use ID）が窓の中でどう見えたか。`unknown`: 呼び出しも結果も窓の中に無い（窓より古い、または別の会話）。 */
export type HeldQuestionState = 'answered' | 'unanswered' | 'unknown';

/**
 * 会話ファイル末尾（生の行）にある AskUserQuestion の呼び出し（メインの会話の行だけ。サブエージェントの行は除く）。質問の識別子は
 * Claude Code の tool_use ID で、tool_use に付き、回答の tool_result が同じ ID（tool_use_id）を持つ。Claude のみ。窓より古い呼び出しは、
 * 開いているとも回答済みとも分からない。
 */
export interface AskUserQuestionTail {
  /** 窓の中で見た tool_result の tool_use_id（どのツールのものも含む。呼び出しの行が窓の外でも回答の行だけで分かるようにするため）。新しい方から上限まで。 */
  answeredIds: string[];
  /**
   * tool_result が窓の中に無い AskUserQuestion の呼び出し。実行の順（先頭が先に実行され、いま答えを待っているもの）。放棄された呼び出しも含みうる。
   * 入力は生の tool_input。null: 開いている呼び出しを伝えない古いエージェント（`answeredIds` だけが使える）。
   */
  unanswered: Array<{ toolUseId: string; input: unknown }> | null;
  /** `answeredIds` か `unanswered` が上限（MAX_*）で打ち切られた。打ち切られた一覧に無いことは、質問が終わった証拠にならない。 */
  truncated: boolean;
  /** 読み取りの際に渡された質問の ID についての、上限と無関係な状態。ID を渡さなかった、または渡しても伝えない古いエージェントでは無い。 */
  held?: HeldQuestionState;
}

export interface SessionTailState {
  state: TailState;
  /** state の分類元となった末尾の意味あるエントリ自身の timestamp（epoch ms）。無ければ null。 */
  lastEntryTimestampMs: number | null;
  /** AskUserQuestion の呼び出し（Claude のみ）。古いエージェントや Codex は返さない（undefined = 分からない）。 */
  askUserQuestions?: AskUserQuestionTail;
}

/**
 * ハブから見たトランスクリプトの読み取り口。TranscriptReader と同じ契約を非同期で提供する —
 * 会話ログがハブ自身のマシンにあるとは限らない（エージェントサーバー）ため。契約（戻り値の意味）は
 * TranscriptReader の各メソッドのコメントを参照。リモート実装は到達不能時に例外を投げる。
 */
export interface TranscriptSource {
  readonly agentType: string;
  listSubagents?(sessionId: string): Promise<SubagentSummary[] | null>;
  readSubagent?(sessionId: string, agentId: string, offset?: number, before?: number): Promise<ReadSessionResult | ReadSessionBeforeResult | null>;
  listSessions(limit?: number, options?: ListSessionsOptions): Promise<SessionSummary[]>;
  readSession(sessionId: string, offset?: number, attachmentFolders?: readonly string[]): Promise<ReadSessionResult | null>;
  readSessionBefore(sessionId: string, before: number, attachmentFolders?: readonly string[]): Promise<ReadSessionBeforeResult | null>;
  /** {@link TranscriptReader.readImage} */
  readImage(mediaId: string): Promise<Buffer | null>;
  getSessionCwd(sessionId: string): Promise<{ cwd: string | null } | null>;
  /** {@link TranscriptReader.sessionExists}。エージェントに届かない・古い・応答が壊れている場合も例外（「無い」にしない）。 */
  sessionExists?(sessionId: string): Promise<boolean>;
  getSessionMtimeMs(sessionId: string): Promise<number | null>;
  getSessionCreatedMs(sessionId: string): Promise<number | null>;
  getSessionTailState(sessionId: string, heldToolUseId?: string): Promise<SessionTailState>;
  /** {@link TranscriptReader.runningBackground}。エージェントが古くて分からないときは例外。 */
  runningBackground?(sessionId: string, since: number): Promise<BackgroundTasks | null>;
}

/** What the hub asks about headless conversations: reading one, and looking for what a CLI did in its folder. */
export type ConversationSource = Pick<
  TranscriptSource, 'readSession' | 'readSessionBefore' | 'readImage' | 'sessionExists' | 'getSessionMtimeMs' | 'getSessionCreatedMs' | 'listSessions'
>;
