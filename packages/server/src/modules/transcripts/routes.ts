import type { FastifyPluginCallback, FastifyReply } from 'fastify';
import { asPaneHandle, isPaneHandle, isPaneHandleLike } from '@azito/shared';
import type { TranscriptSource } from './sources/TranscriptSource';
import type { TranscriptSourceProvider } from './sources/TranscriptSourceProvider';
import type { IServerRepository } from '../servers/Server';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import { TranscriptAgentBadResponseError, TranscriptAgentOutdatedError } from './sources/AgentTranscriptSource';
import type { TranscriptPaneService } from './TranscriptPaneService';
import type { WindowSessionResolver } from './WindowSessionResolver';
import type { AnswerKey, WindowInputService } from './WindowInputService';
import type { IWindowRepository, Window } from '../windows/Window';
import type { InteractionMonitor } from '../notifications/InteractionMonitor';
import { toolUseIdSchema, type DigitKeyBlocker, type InteractionContentIssue, type InteractionQuestion } from '../notifications/interactionContent';
import type { ReadSessionBeforeResult, ReadSessionResult } from './sources/TranscriptSource';
import { getAgentTranscriptProfile, type InterruptKey } from './sources/profiles';
import { sessionIdSchema, subagentIdSchema } from './sources/agentTranscriptProtocol';
import { ParentSessionCache } from './ParentSessionCache';
import { configDirForSession } from './windowConfigDir';
import { RecoveryThrottle, syncQuestionWithTranscript, watchQuestionScreen, type QuestionSyncDeps } from './questionTranscriptSync';

export interface TranscriptsRouteOptions {
  /** ハブ自身のマシン（local）の会話ログ。windowId の無い読み取り・一覧・旧ルートの対象。 */
  sources: TranscriptSource[];
  /** windowId が指すウィンドウのサーバーごとの会話ログ（リモートはエージェント経由）。 */
  sourceProvider: TranscriptSourceProvider;
  serverRepo: IServerRepository;
  transcriptPaneService: TranscriptPaneService;
  windowSessionResolver: WindowSessionResolver;
  windowInputService: WindowInputService;
  windowRepo: IWindowRepository;
  interactionMonitor: InteractionMonitor;
}

/**
 * 会話ログの読み取り先（エージェントサーバー）に届かない／古いエージェントのときの応答。それ以外の例外は
 * そのまま投げる。503 / 501 の error 文字列は resolve-window の reason と同じで、フロントが区別して表示する。
 */
function replyHostReadError(err: unknown, reply: FastifyReply): FastifyReply {
  if (err instanceof AgentUnreachableError) return reply.status(503).send({ error: 'agent_unreachable' });
  if (err instanceof TranscriptAgentOutdatedError) return reply.status(501).send({ error: 'agent_outdated' });
  if (err instanceof TranscriptAgentBadResponseError) return reply.status(502).send({ error: 'agent_bad_response' });
  throw err;
}

const INPUT_TEXT_MIN_LENGTH = 1;
const INPUT_TEXT_MAX_LENGTH = 32768;
/** pane 候補提示・入力送信は tmux ペインとの cwd 突合が前提のため、現状 Claude のみ対応。 */
const PANE_CAPABLE_AGENT_TYPE = 'claude';
/** サブエージェントの会話ファイル（`<session>/subagents/`）を持つのは Claude Code のみ。 */
const SUBAGENT_CAPABLE_AGENT_TYPE = 'claude';
/**
 * サブエージェントの一覧（5 秒間隔・SubagentStart/Stop 通知）と子の会話（2 秒間隔）が、親セッションの
 * 解決結果を使い回す時間。
 *
 * - linkedMs: 解決した親が窓の DB 上の agentSessionId と一致するとき。親の切り替えは DB の紐付けの変化
 *   （SessionStart フック）で次の取得時に即座に解決し直すので、長く持ってよい。
 * - unlinkedMs: それ以外（DB に紐付けの無い窓の cwd 照合フォールバック、DB の値と違う親が解決された窓）。
 *   DB の紐付けが変わらないまま親が変わり得るため、一覧の再取得間隔と揃えて、親の変化を
 *   TTL ＋ 再取得間隔（最大 10 秒程度）で反映する。
 */
const PARENT_SESSION_TTLS = { linkedMs: 30_000, unlinkedMs: 5000 };

/** 会話を特定できなかった窓について、特定をやり直さない時間（質問の読み取りは 2 秒ごとに来る）。 */
const UNRESOLVED_RECHECK_MS = 5000;

type SubagentTranscriptSource = TranscriptSource & Required<Pick<TranscriptSource, 'listSubagents' | 'readSubagent'>>;

function findSource(sources: TranscriptSource[], agentType: string): TranscriptSource | undefined {
  return sources.find((s) => s.agentType === agentType);
}

/** offset/before クエリを検証する。未指定は undefined、不正値は 'invalid' を返す。 */
function parseNonNegativeInt(raw: string | undefined): number | undefined | 'invalid' {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) return 'invalid';
  return value;
}

/** windowId クエリを検証する。未指定は undefined、不正値（正整数でない）は 'invalid' を返す。 */
function parsePositiveInt(raw: string | undefined): number | undefined | 'invalid' {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) return 'invalid';
  return value;
}

/**
 * 読み取り結果から、クライアントへ返すフィールドを明示的に組み立てる。source（特にエージェント経由）の
 * 戻り値をそのまま展開すると、ハブが InteractionMonitor から付ける pendingInteraction / pendingQuestion
 * のようなハブ固有のフィールドを、source 側が偽装して素通りさせられる。
 */
function toReadResponse(result: ReadSessionResult): ReadSessionResult {
  return {
    entries: result.entries,
    nextOffset: result.nextOffset,
    truncated: result.truncated,
    startOffset: result.startOffset,
    hasOlder: result.hasOlder,
  };
}

function toReadBeforeResponse(result: ReadSessionBeforeResult): ReadSessionBeforeResult {
  return { entries: result.entries, prevOffset: result.prevOffset, hasOlder: result.hasOlder };
}

/**
 * 単一セッション読み取りの GET ハンドラ本体。offset（差分読み・初回読み）と before（後方ページング）
 * は排他: 同時指定は 400。
 *
 * windowId（任意）が渡された場合のみ `pendingInteraction` を応答に含める（Phase B
 * リアルタイム未回答検出）。
 *
 * 質問の特定と clear 判定: 質問は Claude Code の tool_use ID で特定する。会話ファイルの末尾（getSessionTailState の
 * askUserQuestions）にその ID の tool_result があれば回答済みとして閉じ、別の ID の質問が開いていれば古い質問として閉じる。
 * 読み取りの位置（`nextOffset`）やエントリの時刻（エージェントのホストの時計）は使わない: 位置は表示されない管理用の行でも進み、
 * 時刻はハブの時計とずれる。ハブが知らない（再起動・合図の取りこぼし）未回答の質問が末尾にあれば、画面にピッカーが残って
 * いることを確かめたうえで拾い上げる（questionTranscriptSync.ts）。質問を持っている窓は、画面も一定の間隔で確かめる（`watchQuestionScreen`）:
 * ピッカーが出ていれば「見た」印を立て、見たあとで確かにピッカーでなくなれば（エージェントがシェルに戻ったなど）、答えが送られるのを待たずに閉じる。
 *
 * pendingInteraction 判定（Bug 1 修正）: Notification hook の 'open' シグナルは通常アイドル後にも
 * 発火するノイズを含むため、`InteractionMonitor.getPendingSnapshot()` の有無だけでは「本当に応答待ちか」を判別
 * できない。pending が存在する場合のみ（tailState 読み取りは小さくないコストがあるため無条件には
 * 読まない）`source.getSessionTailState()` を追加で確認し、'in_progress'（トランスクリプト末尾がまだ
 * 回答を含まない = 本当に質問オープン中）の場合だけ pendingInteraction を true にする。
 *
 * interactionSignal:'none' の早期スキップ（Minor 3 修正）: windowId が渡された場合でも、その
 * ウィンドウの workerType が interactionSignal:'none'（例: codex）なプロファイルに解決される場合は
 * InteractionMonitor への問い合わせ自体を行わない（pendingInteraction は false のまま）。'none' な
 * エージェントは Notification hook 自体を持たず理論上シグナルが存在し得ないため、以降の質問の
 * 照合・clear・取得はすべて意味を持たない。ウィンドウが見つからない場合は判定材料が
 * ないため、この早期スキップは行わず既存の getPendingSnapshot 経由の判定（内部で存在チェック済み）に委ねる。
 */
interface ReadSessionDeps extends QuestionSyncDeps {
  windowRepo: IWindowRepository;
  recoveryThrottle: RecoveryThrottle;
  /** 持っている質問の画面を確かめる間隔（窓ごと）。復元の試行と同じ間隔。 */
  screenWatchThrottle: RecoveryThrottle;
}

async function handleReadSession(
  source: TranscriptSource,
  sessionId: string,
  query: { offset?: string; before?: string; windowId?: string },
  reply: FastifyReply,
  deps: ReadSessionDeps,
) {
  const { interactionMonitor, windowRepo } = deps;
  const { offset: offsetRaw, before: beforeRaw, windowId: windowIdRaw } = query;
  if (offsetRaw !== undefined && beforeRaw !== undefined) {
    return reply.status(400).send({ error: 'Cannot specify both offset and before' });
  }

  const windowId = parsePositiveInt(windowIdRaw);
  if (windowId === 'invalid') return reply.status(400).send({ error: 'Invalid windowId' });

  if (beforeRaw !== undefined) {
    const before = parseNonNegativeInt(beforeRaw);
    if (before === 'invalid' || before === undefined) return reply.status(400).send({ error: 'Invalid before' });
    const result = await source.readSessionBefore(sessionId, before);
    if (!result) return reply.status(404).send({ error: 'Session not found' });
    return toReadBeforeResponse(result);
  }

  const offset = parseNonNegativeInt(offsetRaw);
  if (offset === 'invalid') return reply.status(400).send({ error: 'Invalid offset' });

  const read = await source.readSession(sessionId, offset);
  if (!read) return reply.status(404).send({ error: 'Session not found' });
  const result = toReadResponse(read);

  if (windowId === undefined) return result;

  const window = windowRepo.findById(windowId);
  if (window?.workerType && getAgentTranscriptProfile(window.workerType)?.interactionSignal === 'none') {
    return { ...result, pendingInteraction: false };
  }

  // 1 回の取得にまとめる: 以降の判定はこの時点の状態だけを見る（途中で別の質問へ入れ替わっても内容と識別子が食い違わない）。
  const known = interactionMonitor.getPendingSnapshot(windowId);
  const wantsRecovery = known?.toolUseId === undefined && deps.recoveryThrottle.tryAcquire(windowId, deps.now());
  const tailState = known || wantsRecovery ? await source.getSessionTailState(sessionId, known?.toolUseId) : undefined;
  const synced = tailState && window ? await syncQuestionWithTranscript(deps, window, sessionId, tailState, known, wantsRecovery) : undefined;
  const pending = synced && window ? await watchQuestionScreen(deps, deps.screenWatchThrottle, window, synced) : synced;

  let pendingInteraction = false;
  let pendingQuestion: { questions: InteractionQuestion[]; openedAt: number; toolUseId?: string; answerable: boolean; terminalOnlyReason?: DigitKeyBlocker } | undefined;
  let pendingContentIssue: InteractionContentIssue | undefined;
  if (pending && tailState) {
    pendingInteraction = tailState.state === 'in_progress';
    if (pendingInteraction) {
      // 同じゲート（tailState === 'in_progress'）の内側でのみ質問内容を出す。pendingQuestion は
      // pendingInteraction の「内容付き」版であって、別の判定ではない — バナーが出ない状況で
      // 質問カードだけが出る余地を作らないため、判定を分岐させず入れ子にする。
      if (pending.content) {
        pendingQuestion = {
          questions: pending.content.questions,
          openedAt: pending.openedAt,
          ...(pending.toolUseId === undefined ? {} : { toolUseId: pending.toolUseId }),
          answerable: pending.blocker === null,
          ...(pending.blocker ? { terminalOnlyReason: pending.blocker } : {}),
        };
      } else {
        // 内容が無い理由が分かっていれば（フックが送れなかった・形が不正・大きすぎる）バナーに添える。
        pendingContentIssue = pending.contentIssue;
      }
    }
  }
  return {
    ...result,
    pendingInteraction,
    ...(pendingQuestion === undefined ? {} : { pendingQuestion }),
    ...(pendingContentIssue === undefined ? {} : { pendingContentIssue }),
  };
}

/** 窓が見つかる場合、その窓の mux 種別（muxRef 無しは tmux）と handle の形式が一致するか。窓が無ければ判定せず true（404 はサービス側）。 */
function paneHandleMatchesWindow(windowRepo: IWindowRepository, windowId: number, paneId: string): boolean {
  const window = windowRepo.findById(windowId);
  return !window || isPaneHandleLike(paneId, window.muxRef?.kind ?? 'tmux');
}

const transcriptsRoutes: FastifyPluginCallback<TranscriptsRouteOptions> = (fastify, opts, done) => {
  const { sources, sourceProvider, serverRepo, transcriptPaneService, windowSessionResolver, windowInputService, windowRepo, interactionMonitor } = opts;
  const parentSessions = new ParentSessionCache(PARENT_SESSION_TTLS);
  const questionSessions = new ParentSessionCache(PARENT_SESSION_TTLS);
  /** Windows whose conversation could not be resolved, and until when that is not asked again (the resolution is heavy and the question poll runs every 2 s). */
  const unresolvedUntil = new Map<number, number>();
  /** `sessionId` is the conversation the window is in now (the question of a window is judged only by its own conversation's transcript). An unresolved window is not. */
  async function isWindowSession(window: Window, sessionId: string): Promise<boolean> {
    let current = questionSessions.get(window);
    if (current === undefined) {
      if ((unresolvedUntil.get(window.id) ?? 0) > Date.now()) return false;
      const resolved = await windowSessionResolver.resolve(window);
      if (!resolved.resolved) {
        const now = Date.now();
        for (const [id, until] of unresolvedUntil) if (until <= now) unresolvedUntil.delete(id);
        unresolvedUntil.set(window.id, now + UNRESOLVED_RECHECK_MS);
        return false;
      }
      unresolvedUntil.delete(window.id);
      current = resolved.sessionId;
      questionSessions.set(window, current);
    }
    return current === sessionId;
  }
  const readDeps: ReadSessionDeps = { interactionMonitor, windowInputService, windowRepo, recoveryThrottle: new RecoveryThrottle(), screenWatchThrottle: new RecoveryThrottle(), now: Date.now, warn: (context, message) => fastify.log.warn(context, message), isWindowSession };

  /**
   * 読み取りの対象にする会話ログ。windowId が指すウィンドウのサーバーのもの（リモートはエージェント上）。
   * windowId が無い／不正（不正は handleReadSession が 400 にする）なら従来どおりハブ自身（local）。windowId
   * 指定でウィンドウが無ければ 'window_not_found'、サーバーが無い・会話ログを読めない種別なら 'unsupported'
   * （同じ UUID のハブ上の会話を誤って返さないため、local へはフォールバックしない）。
   */
  function sourcesForRead(windowIdRaw: string | undefined, sessionId?: string): TranscriptSource[] | 'window_not_found' | 'unsupported' {
    const windowId = parsePositiveInt(windowIdRaw);
    if (windowId === undefined || windowId === 'invalid') return sources;
    const window = windowRepo.findById(windowId);
    if (!window) return 'window_not_found';
    const server = serverRepo.findByName(window.serverName);
    if (!server) return 'unsupported';
    return sourceProvider.forServer(server, configDirForSession(window, sessionId)) ?? 'unsupported';
  }

  // ── GET /api/transcripts/resolve-window ── ウィンドウからエージェント会話セッションを自動解決する
  // （Issue #69 Phase E-1）。windowId は数値検証、該当ウィンドウが存在しなければ 404。
  fastify.get<{ Querystring: { windowId?: string } }>('/api/transcripts/resolve-window', async (request, reply) => {
    const raw = request.query.windowId;
    const windowId = raw === undefined ? NaN : Number(raw);
    if (!Number.isSafeInteger(windowId) || windowId <= 0) {
      return reply.status(400).send({ error: 'Invalid windowId' });
    }

    const window = windowRepo.findById(windowId);
    if (!window) return reply.status(404).send({ error: 'Window not found' });

    const result = await windowSessionResolver.resolve(window);
    // slashCommandsVisibleInLog（Issue #338 followup、実装C）: フロントが agentType を知る唯一の
    // 経路（resolve-window 応答）にこのフラグを載せる。agentType が best-effort でも未解決な場合は
    // 判定材料が無いため付与しない（フロント側は undefined を「注記を出さない」として扱う）。
    const slashCommandsVisibleInLog = result.agentType ? getAgentTranscriptProfile(result.agentType)?.slashCommandsVisibleInLog : undefined;
    return { ...result, slashCommandsVisibleInLog };
  });

  function findSubagentWindow(windowIdRaw: string, reply: FastifyReply): Window | null {
    const windowId = parsePositiveInt(windowIdRaw);
    if (windowId === undefined || windowId === 'invalid') { reply.status(400).send({ error: 'Invalid windowId' }); return null; }
    const window = windowRepo.findById(windowId);
    if (!window) { reply.status(404).send({ error: 'Window not found' }); return null; }
    return window;
  }

  /** 窓の現在の親セッションを解決し直す（重い）。結果は parentSessions に残し、子の読み取りの照合に使う。 */
  async function resolveParentSession(window: Window, reply: FastifyReply): Promise<string | null> {
    parentSessions.delete(window.id);
    const resolved = await windowSessionResolver.resolve(window);
    if (!resolved.resolved) {
      const status = resolved.reason === 'agent_unreachable' ? 503 : resolved.reason === 'agent_bad_response' ? 502
        : resolved.reason === 'no_recent_session' ? 409 : 501;
      reply.status(status).send({ error: resolved.reason });
      return null;
    }
    if (resolved.agentType !== SUBAGENT_CAPABLE_AGENT_TYPE) { reply.status(501).send({ error: 'unsupported_agent' }); return null; }
    parentSessions.set(window, resolved.sessionId);
    return resolved.sessionId;
  }

  function findSubagentSource(window: Window, sessionId: string, reply: FastifyReply): SubagentTranscriptSource | null {
    const scoped = sourcesForRead(String(window.id), sessionId);
    if (typeof scoped === 'string') { reply.status(501).send({ error: 'unsupported_server' }); return null; }
    const source = findSource(scoped, SUBAGENT_CAPABLE_AGENT_TYPE);
    if (!source?.listSubagents || !source.readSubagent) { reply.status(501).send({ error: 'unsupported_agent' }); return null; }
    return source as SubagentTranscriptSource;
  }

  fastify.get<{ Params: { windowId: string }; Querystring: { sessionId?: string } }>('/api/transcripts/windows/:windowId/subagents', async (request, reply) => {
    const expectedSession = request.query.sessionId;
    if (expectedSession !== undefined && !sessionIdSchema.safeParse(expectedSession).success) return reply.status(400).send({ error: 'invalid_id' });
    const window = findSubagentWindow(request.params.windowId, reply);
    if (!window) return;
    try {
      // 子の一覧そのものは毎回読み直す（通知直後の新しい子を落とさない）。重いのは親の解決だけなので、
      // それは直近の結果を使い回す（PARENT_SESSION_TTLS 参照）。
      const cached = parentSessions.get(window);
      const sessionId = cached && (expectedSession === undefined || cached === expectedSession) ? cached : await resolveParentSession(window, reply);
      if (!sessionId) return;
      const source = findSubagentSource(window, sessionId, reply);
      if (!source) return;
      const subagents = await source.listSubagents(sessionId);
      if (!subagents) return reply.status(404).send({ error: 'session_not_found' });
      return { sessionId, subagents };
    } catch (err) { return replyHostReadError(err, reply); }
  });

  fastify.get<{ Params: { windowId: string; agentId: string }; Querystring: { sessionId?: string; offset?: string; before?: string } }>(
    '/api/transcripts/windows/:windowId/subagents/:agentId/entries', async (request, reply) => {
      const { offset: rawOffset, before: rawBefore } = request.query;
      const parsedSessionId = sessionIdSchema.safeParse(request.query.sessionId);
      if (!parsedSessionId.success || !subagentIdSchema.safeParse(request.params.agentId).success)
        return reply.status(400).send({ error: 'invalid_id' });
      const sessionId = parsedSessionId.data;
      const offset = parseNonNegativeInt(rawOffset);
      const before = parseNonNegativeInt(rawBefore);
      if (offset === 'invalid' || before === 'invalid' || (offset !== undefined && before !== undefined))
        return reply.status(400).send({ error: 'invalid_paging' });
      const window = findSubagentWindow(request.params.windowId, reply);
      if (!window) return;
      try {
        // 親セッション照合: 直近の解決結果と一致すればそれを使い、無い・一致しないときは解決し直して照合する。
        if (parentSessions.get(window) !== sessionId) {
          const parent = await resolveParentSession(window, reply);
          if (!parent) return;
          if (sessionId !== parent) return reply.status(409).send({ error: 'parent_session_changed' });
        }
        const source = findSubagentSource(window, sessionId, reply);
        if (!source) return;
        const result = await source.readSubagent(sessionId, request.params.agentId, offset, before);
        if (!result) return reply.status(404).send({ error: 'session_not_found' });
        return 'prevOffset' in result ? toReadBeforeResponse(result) : toReadResponse(result);
      } catch (err) { return replyHostReadError(err, reply); }
    },
  );

  // ── POST /api/transcripts/window-input ── ウィンドウの pane へ直接テキストを送信する
  // （Issue #69 仕様調整3）。セッション JSONL の存在を前提としないため、resolve-window が
  // resolved:false でも paneId さえ得られていれば呼べる。ウィンドウ・pane の実在のみ検証する。
  fastify.post<{ Body: { windowId?: unknown; paneId?: unknown; text?: unknown } }>('/api/transcripts/window-input', async (request, reply) => {
    const { windowId, paneId, text } = request.body ?? {};

    if (typeof windowId !== 'number' || !Number.isSafeInteger(windowId) || windowId <= 0) {
      return reply.status(400).send({ error: 'Invalid windowId' });
    }
    if (typeof paneId !== 'string' || !isPaneHandle(paneId)) {
      return reply.status(400).send({ error: 'Invalid paneId' });
    }
    if (!paneHandleMatchesWindow(windowRepo, windowId, paneId)) return reply.status(400).send({ error: 'Invalid paneId' });
    if (typeof text !== 'string' || text.length < INPUT_TEXT_MIN_LENGTH || text.length > INPUT_TEXT_MAX_LENGTH) {
      return reply.status(400).send({ error: 'Invalid text' });
    }

    const result = await windowInputService.sendInput(windowId, asPaneHandle(paneId), text);
    if (result === 'window_not_found') return reply.status(404).send({ error: 'Window not found' });
    if (result === 'pane_not_found') return reply.status(404).send({ error: 'Pane not found' });
    if (typeof result === 'object') return reply.status(409).send(result);
    return { ok: true };
  });

  /**
   * チャットからの回答（window-signal の action: 'answer'）。クレームの検証 → 送る直前の画面確認 → 質問の確保 → 数字キー送出。
   * 送出が例外で終わった・ペインが見つからなかったときは、質問を元に戻す（キーが届いていないのに閉じた扱いにしない）。
   */
  async function answerQuestion(reply: FastifyReply, windowId: number, paneId: string, key: AnswerKey, toolUseId: string): Promise<FastifyReply | { ok: true }> {
    const paneIndex = await windowInputService.resolvePaneIndex(windowId, paneId);
    if (paneIndex === 'window_not_found') return reply.status(404).send({ error: 'Window not found' });
    if (paneIndex === 'pane_not_found') return reply.status(404).send({ error: 'Pane not found' });

    const claim = { toolUseId, optionNumber: Number(key), paneIndex };
    if (!interactionMonitor.isAnswerClaimable(windowId, claim)) return reply.status(409).send({ error: 'question_not_current' });
    // 同じ同期の区間で内容を取る（claimable = 内容のある、ID の一致した質問）。画面のピッカーがこの質問のものか照合するのに使う。
    const content = interactionMonitor.getPendingSnapshot(windowId)?.content;
    if (!content) return reply.status(409).send({ error: 'question_not_current' });

    const screen = await windowInputService.verifyQuestionScreen(windowId, asPaneHandle(paneId), content);
    if (screen === 'window_not_found') return reply.status(404).send({ error: 'Window not found' });
    if (screen === 'pane_not_found') return reply.status(404).send({ error: 'Pane not found' });
    if (screen === 'screen_unavailable') return reply.status(503).send({ error: 'question_screen_unreadable' });
    if (screen === 'question_screen_mismatch') return reply.status(503).send({ error: 'question_screen_mismatch' });
    if (screen === 'not_question_screen') {
      // ピッカーをまだ一度も見ていない質問は、まだ描かれていないだけかもしれない（フックはピッカーより先に届く）。閉じずに、送り直せる 503 を返す。
      const closed = interactionMonitor.closeIfPickerSeen(windowId, claim);
      if (closed === 'not_seen') return reply.status(503).send({ error: 'question_screen_unreadable' });
      return reply.status(409).send({ error: 'question_screen_gone' });
    }
    interactionMonitor.notePickerSeen(windowId, claim);

    const ticket = interactionMonitor.claimPendingAnswer(windowId, claim);
    if (!ticket) return reply.status(409).send({ error: 'question_not_current' });
    let result: 'ok' | 'window_not_found';
    try {
      result = await windowInputService.sendAnswerKey(windowId, asPaneHandle(paneId), key);
    } catch (err) {
      ticket.restore();
      throw err;
    }
    if (result !== 'ok') {
      ticket.restore();
      return reply.status(404).send({ error: 'Window not found' });
    }
    return { ok: true };
  }

  // ── POST /api/transcripts/window-signal ── ウィンドウの pane へ制御キーを送出する
  // （Issue #69 仕様調整3）。interruptKey の解決は WindowInputService 側（workerType プロファイル、
  // 未対応時は 'C-c' 既定）。
  //
  // action: 'answer' はチャットからの AskUserQuestion 回答（Issue #338 選択肢タップ）。選択肢の
  // 並び順そのままの数字キー1発でピッカーが確定するため、送出するのは '1'〜'9' の1文字に限る。
  // 'key' との違いは「送るキーの集合」ではなく前後の責務: 数字キーは「いま開いているその質問」に
  // 対してしか意味を持たないので、送出前に toolUseId（表示していた質問の識別子。いまの質問と違えば 409）と送出先ペインを
  // 添えて InteractionMonitor の pending を消費し、成立しなければ 409 で何も送らない。
  //
  // 送出先ペインはクライアント指定の paneId をそのまま信用せず、一度 tmux のペイン index へ解決して
  // から（resolvePaneIndex）シグナル発火元ペインと突合する — 複数ペインのウィンドウでは、
  // クライアントが名指しするペインがピッカーを開いているペインとは限らず、別ペインへ digit が
  // 飛べばそこで動いているプロンプトへ文字が混入する。質問の識別子・ペイン・質問の形の検証はすべて
  // 消費と同じ1ステップ（claimPendingAnswer）で行い、成立しなかった場合は pending を消さない。
  //
  // 送る直前にペインの画面を読み、いまもこの質問（ハブが持つ質問文・選択肢に合うもの）のピッカーが出ていることを確かめる。エージェントが
  // Stop を出さずに終わる（kill・OOM・切断）と質問の状態だけが残り、数字がペインのシェルなどに打たれるため。別の質問のピッカーが出て
  // いるとき（同じメッセージで続けて呼ばれた次の質問など）も、その番号は別の質問の選択肢を選んでしまう。画面が確かにピッカーでなく、
  // 一度はこの質問のピッカーを見ていれば、質問を閉じて 409（question_screen_gone）。画面を読めない・構造を読めない・判断できない・
  // まだ一度もピッカーを見ていない（フックはピッカーより先に届くので、まだ描かれていないだけかもしれない）ときは、質問はそのままで
  // 503（question_screen_unreadable、送り直せる）を、別の質問のピッカー（質問文か選択肢の数・文・並びが違う）のときは 503
  // （question_screen_mismatch、送り直せる）を返し、どれも送らない。
  // 送出で例外・窓の消失になったときは、質問を元に戻す（キーが届いていないのに閉じた扱いにしない）。
  // サービス側は「画面を調べる」「キーを送る」だけの責務に留め、回答としての意味づけはこのルートに閉じる。
  fastify.post<{ Body: { windowId?: unknown; paneId?: unknown; action?: unknown; key?: unknown; toolUseId?: unknown } }>(
    '/api/transcripts/window-signal',
    async (request, reply) => {
      const { windowId, paneId, action, key, toolUseId } = request.body ?? {};

      if (typeof windowId !== 'number' || !Number.isSafeInteger(windowId) || windowId <= 0) {
        return reply.status(400).send({ error: 'Invalid windowId' });
      }
      if (typeof paneId !== 'string' || !isPaneHandle(paneId)) {
        return reply.status(400).send({ error: 'Invalid paneId' });
      }
      if (!paneHandleMatchesWindow(windowRepo, windowId, paneId)) return reply.status(400).send({ error: 'Invalid paneId' });
      if (action !== 'interrupt' && action !== 'key' && action !== 'answer') {
        return reply.status(400).send({ error: 'Invalid action' });
      }

      if (action === 'answer') {
        if (!isAnswerKey(key)) return reply.status(400).send({ error: 'Invalid key' });
        if (!toolUseIdSchema.safeParse(toolUseId).success) return reply.status(400).send({ error: 'Invalid toolUseId' });
        return answerQuestion(reply, windowId, paneId, key, toolUseId as string);
      }
      if (action === 'key' && !isInterruptKey(key)) return reply.status(400).send({ error: 'Invalid key' });

      const result = await windowInputService.sendSignal(windowId, asPaneHandle(paneId), action, action === 'key' ? (key as InterruptKey) : undefined);
      if (result === 'window_not_found') return reply.status(404).send({ error: 'Window not found' });
      if (result === 'pane_not_found') return reply.status(404).send({ error: 'Pane not found' });
      return { ok: true };
    },
  );

  // ── GET /api/transcripts ── 全ソース横断のセッション一覧（mtime 降順）。?agent= で絞り込み可。
  fastify.get<{ Querystring: { agent?: string } }>('/api/transcripts', async (request) => {
    const { agent } = request.query;
    const targetSources = agent ? sources.filter((s) => s.agentType === agent) : sources;
    const sessions = (await Promise.all(targetSources.map((s) => s.listSessions()))).flat();
    sessions.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return { sessions };
  });

  // ── GET /api/transcripts/:agent/:id ── 単一セッションの読み取り（offset で差分読み、before で後方ページング）。
  // windowId（任意）を渡すと応答に pendingInteraction が乗る（Phase B、ConversationView の2秒ポーリングが利用）。
  fastify.get<{ Params: { agent: string; id: string }; Querystring: { offset?: string; before?: string; windowId?: string } }>(
    '/api/transcripts/:agent/:id',
    async (request, reply) => {
      const scoped = sourcesForRead(request.query.windowId, request.params.id);
      if (scoped === 'window_not_found') return reply.status(404).send({ error: 'Window not found' });
      if (scoped === 'unsupported') return reply.status(501).send({ error: 'unsupported_server' });
      const source = findSource(scoped, request.params.agent);
      if (!source) return reply.status(404).send({ error: 'Unknown agent type' });

      try {
        return await handleReadSession(source, request.params.id, request.query, reply, readDeps);
      } catch (err) {
        return replyHostReadError(err, reply);
      }
    },
  );

  // ── GET /api/transcripts/:agent/:id/panes ── cwd ベースの候補ペイン一覧（claude のみ対応）
  fastify.get<{ Params: { agent: string; id: string } }>('/api/transcripts/:agent/:id/panes', async (request, reply) => {
    if (request.params.agent !== PANE_CAPABLE_AGENT_TYPE) {
      return reply.status(501).send({ error: `Pane matching is not supported for agent type "${request.params.agent}"` });
    }
    const result = await transcriptPaneService.listPaneCandidates(request.params.id);
    if (!result) return reply.status(404).send({ error: 'Session not found' });
    return result;
  });

  // ── POST /api/transcripts/:agent/:id/input ── 指定ペインへプロンプトを送信（claude のみ対応）
  fastify.post<{ Params: { agent: string; id: string }; Body: { paneId?: unknown; text?: unknown } }>(
    '/api/transcripts/:agent/:id/input',
    async (request, reply) => {
      if (request.params.agent !== PANE_CAPABLE_AGENT_TYPE) {
        return reply.status(501).send({ error: `Sending input is not supported for agent type "${request.params.agent}"` });
      }
      return handleSendInput(transcriptPaneService, request.params.id, request.body, reply);
    },
  );

  // ── POST /api/transcripts/:agent/:id/signal ── 実行中エージェントへ割り込み/制御キーを送出。
  // paneId 検証・pane 404 は /input と同様だが、cwd 一致を前提にしないため claude 以外（プロファイルが
  // 定義されたエージェント種別）にも許可する。新機能のためレガシー :id ルートには追加しない。
  fastify.post<{ Params: { agent: string; id: string }; Body: { paneId?: unknown; action?: unknown; key?: unknown } }>(
    '/api/transcripts/:agent/:id/signal',
    async (request, reply) => {
      const source = findSource(sources, request.params.agent);
      if (!source) return reply.status(404).send({ error: 'Unknown agent type' });
      return handleSendSignal(transcriptPaneService, source, request.params.agent, request.params.id, request.body, reply);
    },
  );

  // ── 後方互換ルート（旧 UUID 直下パス、claude 固定） ──

  fastify.get<{ Params: { sessionId: string }; Querystring: { offset?: string; before?: string } }>(
    '/api/transcripts/:sessionId',
    async (request, reply) => {
      const source = findSource(sources, PANE_CAPABLE_AGENT_TYPE);
      if (!source) return reply.status(404).send({ error: 'Unknown agent type' });

      return handleReadSession(source, request.params.sessionId, request.query, reply, readDeps);
    },
  );

  fastify.get<{ Params: { sessionId: string } }>('/api/transcripts/:sessionId/panes', async (request, reply) => {
    const result = await transcriptPaneService.listPaneCandidates(request.params.sessionId);
    if (!result) return reply.status(404).send({ error: 'Session not found' });
    return result;
  });

  fastify.post<{ Params: { sessionId: string }; Body: { paneId?: unknown; text?: unknown } }>(
    '/api/transcripts/:sessionId/input',
    async (request, reply) => handleSendInput(transcriptPaneService, request.params.sessionId, request.body, reply),
  );

  done();
};

async function handleSendInput(
  transcriptPaneService: TranscriptPaneService,
  sessionId: string,
  body: { paneId?: unknown; text?: unknown } | undefined,
  reply: FastifyReply,
) {
  const { paneId, text } = body ?? {};

  if (typeof paneId !== 'string' || !isPaneHandle(paneId)) {
    return reply.status(400).send({ error: 'Invalid paneId' });
  }
  if (typeof text !== 'string' || text.length < INPUT_TEXT_MIN_LENGTH || text.length > INPUT_TEXT_MAX_LENGTH) {
    return reply.status(400).send({ error: 'Invalid text' });
  }

  const result = await transcriptPaneService.sendInput(sessionId, asPaneHandle(paneId), text);
  if (result === 'session_not_found') return reply.status(404).send({ error: 'Session not found' });
  if (result === 'pane_not_found') return reply.status(404).send({ error: 'Pane not found' });
  if (typeof result === 'object') return reply.status(409).send(result);
  return { ok: true };
}

function isInterruptKey(value: unknown): value is InterruptKey {
  return value === 'Escape' || value === 'C-c';
}

/**
 * AskUserQuestion ピッカーの選択肢番号キー（'1'〜'9'）。ピッカーは数字キー1発で該当選択肢を
 * 確定するため、回答として送出してよいのはこの9キーだけ — それ以外（Enter・矢印・文字）は
 * ピッカーの状態遷移が選択肢の並びから決まらなくなるので受け付けない。
 */
function isAnswerKey(value: unknown): value is AnswerKey {
  return typeof value === 'string' && /^[1-9]$/.test(value);
}

async function handleSendSignal(
  transcriptPaneService: TranscriptPaneService,
  source: TranscriptSource,
  agentType: string,
  sessionId: string,
  body: { paneId?: unknown; action?: unknown; key?: unknown } | undefined,
  reply: FastifyReply,
) {
  const { paneId, action, key } = body ?? {};

  if (typeof paneId !== 'string' || !isPaneHandle(paneId)) {
    return reply.status(400).send({ error: 'Invalid paneId' });
  }
  if (action !== 'interrupt' && action !== 'key') {
    return reply.status(400).send({ error: 'Invalid action' });
  }

  let resolvedKey: InterruptKey;
  if (action === 'interrupt') {
    const profile = getAgentTranscriptProfile(agentType);
    if (!profile) return reply.status(400).send({ error: `No transcript profile for agent type "${agentType}"` });
    resolvedKey = profile.interruptKey;
  } else {
    if (!isInterruptKey(key)) return reply.status(400).send({ error: 'Invalid key' });
    resolvedKey = key;
  }

  const result = await transcriptPaneService.sendSignal(source, sessionId, asPaneHandle(paneId), resolvedKey);
  if (result === 'session_not_found') return reply.status(404).send({ error: 'Session not found' });
  if (result === 'pane_not_found') return reply.status(404).send({ error: 'Pane not found' });
  return { ok: true };
}

export default transcriptsRoutes;
