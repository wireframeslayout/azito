import { configDirForSession } from './windowConfigDir';
import { savedPaneOrdinal, type Window, type PaneLayout } from '../windows/Window';
import type { ITaskRepository } from '../tasks/Task';
import type { MuxPaneInfo } from '@azito/shared';
import { asPaneHandle, muxRefFromTmuxTarget } from '@azito/shared';
import type { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';
import { paneInfoMatchesRef, windowInfoMatchesRef } from '../tmux/types';
import type { IServerRepository, ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { SessionCaptureService } from '../windows/SessionCaptureService';
import type { TailState, TranscriptSource } from './sources/TranscriptSource';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import { TranscriptAgentBadResponseError, TranscriptAgentOutdatedError } from './sources/AgentTranscriptSource';
import type { TranscriptSourceProvider } from './sources/TranscriptSourceProvider';
import { isAgentProcessRunning, findAgentProcessStartMs, findAgentProcessTypes, argsContainSessionId } from './agentProcessDetection';
import type { ProcessEntry } from '../../shared/os/processList';

// ─── Types ───

/**
 * セッションを解決できなかった理由。
 * - unsupported_server: 会話ログを読めないサーバー種別（ssh）、またはサーバーが見つからない。
 * - no_recent_session: 読めるが、このウィンドウに対応するセッションが見つからない。
 * - agent_unreachable: エージェントサーバーに届かない（offline、タイムアウト、サーキットブレーカー開放中）。
 * - agent_outdated: エージェントが会話ログ API を持たない（エージェントの更新が必要）。
 * - agent_bad_response: エージェントの応答が取り決め（スキーマ）に合わない。応答は使わない。
 */
export type UnresolvedReason = 'unsupported_server' | 'no_recent_session' | 'agent_unreachable' | 'agent_outdated' | 'agent_bad_response';

export type WindowSessionResolution =
  | { resolved: true; agentType: string; sessionId: string; paneId: string; agentDetected: boolean }
  | {
      resolved: false;
      reason: UnresolvedReason;
      /** best-effort な pane 解決結果（セッション未解決でもウィンドウ直接入力のために提供する。Issue #69 仕様調整3）。 */
      paneId?: string;
      agentType?: string;
      agentDetected: boolean;
    };

/**
 * `getActivityStatus()` の結果（P3）。status は従来通りの三値、completedAt は「このウィンドウの
 * セッションで最終応答（terminal_final）が書かれた時刻（epoch ms、再新性の窓内のもののみ）」で、
 * 完了を観測できなかった場合は null。AgentActivityMonitor の Tier 4 がこれを reason='completed'
 * 遷移の根拠に使う。
 */
export interface WindowActivityProbeResult {
  status: 'working' | 'idle' | 'offline';
  completedAt: number | null;
  /**
   * 末尾の意味あるエントリが terminal_interrupted（停止ボタン等によるユーザー中断）だったときの
   * その timestamp（epoch ms、再新性の窓内のもののみ）。中断は「完了」ではないため、上位は
   * reason='interrupted' として完了行を作らない根拠に使う。
   */
  interruptedAt: number | null;
  /**
   * 診断専用（GET /api/debug/activity）: この判定の根拠になった transcript 末尾の分類と、その
   * エントリ自身の timestamp。tail を読む前に return した経路（プロセス不在・セッション未紐付け等）
   * では undefined になる。判定ロジックはこの2フィールドを一切参照しない。
   */
  tailState?: TailState;
  lastEntryTimestampMs?: number | null;
}

const OFFLINE_PROBE_RESULT: WindowActivityProbeResult = { status: 'offline', completedAt: null, interruptedAt: null };
const IDLE_PROBE_RESULT: WindowActivityProbeResult = { status: 'idle', completedAt: null, interruptedAt: null };

// ─── Constants ───

/** 直近この時間以内に更新されたセッションのみ「動作中」とみなす（cwd 照合フォールバック、優先順位3）。 */
const RECENT_SESSION_WINDOW_MS = 30 * 60 * 1000;
/** pane_current_command がこれに一致すれば「エージェントが動いていそうな pane」として優先する（node 系フォールバック、下記 selectPane 参照）。 */
const AGENT_COMMAND_PATTERN = /^(node|claude|codex)/i;
/** ソースとして自動解決に対応する workerType（= TranscriptSource.agentType と一致するもの）。generic 等は非対応。 */
const SUPPORTED_WORKER_TYPES = new Set(['claude', 'codex']);
/** pane_current_command がこれと完全一致すれば最優先でエージェント pane とみなす。 */
const AGENT_COMMAND_EXACT = new Set(['claude', 'codex']);
/**
 * agentDetected 判定レイヤー3（セッション活動シグナル）: 解決済みセッションの JSONL がこの時間
 * 以内に更新されていれば、エージェントが実際に書き込み中＝生きているとみなす。
 */
export const SESSION_ACTIVITY_WINDOW_MS = 120 * 1000;

/**
 * サーバー単位で一度だけ取得し、そのサーバーの全ウィンドウの `getActivityStatus()` で共有する
 * スナップショット（`captureActivityProbeSnapshot()` が作る）。ウィンドウごとに `list-panes -a` と
 * `ps` を引き直すと監視ポーリングのコストが O(ウィンドウ数) で効くため、呼び出し元
 * （WindowActivityStatusService）がサーバー単位で1回だけ取得して渡す。
 */
export interface ActivityProbeSnapshot {
  allPanes: MuxPaneInfo[];
  psEntries: ProcessEntry[];
}

/**
 * プロセス起動時刻ゲート（Issue #338 フォロー）: tier1（window 由来）/tier2（task 由来）の猶予。
 * この2層はウィンドウ/タスクがそのセッションIDと明示的に紐付いている記録（誤紐付けの事前確率が
 * 低い）なので、tier3（cwd 照合フォールバック、事前確率が高い＝厳格に絞るべき）より大きく取る。
 * supervisor 経由の起動は「セッションファイル作成 → プロセス起動」の順になり得（実機確認: resume/
 * 事前作成セッションでファイル mtime がプロセス起動より前で、その後書き込みが無い限りその前後関係が
 * 維持される）、この逆転が正常系で数十秒規模で起き得るため、mtime 単独では tier1/2 を安全に絞れない
 * （このゲートは主に「別の（無関係な）古いセッション」の誤紐付け防止が目的で、tier1/2 は既に
 * 明示的な紐付け記録がある分、より広い猶予を許容できる）。
 */
const EXPLICIT_LINK_SKEW_MS = 180 * 1000;
/**
 * プロセス起動時刻ゲート（Issue #338）: tier3（cwd 照合フォールバック）の猶予。cwd が一致するだけの
 * 推測的な紐付けなので、厳格な猶予を維持する。
 */
const CWD_MATCH_SKEW_MS = 15 * 1000;
/**
 * tier3 作成時刻一致の猶予（Issue #338 フォロー）: 「このプロセスが作ったセッション」を mtime の
 * 古さに関わらず正当な候補として拾うための判定に使う。セッションの作成時刻がプロセス起動時刻の
 * この範囲内であれば、そのプロセスが作ったセッションとみなす（アイドルで長時間 mtime が更新されて
 * いない既存会話でも正しく拾える）。CWD_MATCH_SKEW_MS（mtime 側、15秒）より広く取る — こちらは
 * 作成時刻という決定的に近い証拠を使うため、通常の起動オーバーヘッドのブレを許容してよい。
 */
const SESSION_CREATION_SKEW_MS = 5 * 60 * 1000;

/**
 * プロセス起動時刻ゲート（Issue #338）の状態。resolve() の先頭で一度だけ計算し、window/task/cwd
 * 各解決層の候補セッション受理判定に使い回す:
 * - 'unavailable': ゲート適用不可（非local サーバー、または tmux/ps 呼び出し失敗）。全層で従来
 *   挙動（実在確認のみ／cwd 層は30分ルール）を維持する — ゲート不能を理由に unresolved に倒すと
 *   非local 等でセッション解決が機能全損するため。
 * - 'not_detected': ps 実行は成功したが、このウィンドウのどの pane にも claude/codex プロセスが
 *   見つからなかった（=単なる bash pane 等）。window/task 直接リンク層（1/2）はウィンドウ自身の
 *   明示的な紐付けなので実在確認のみで従来通り通す一方、cwd 照合フォールバック層（3）は無効化する
 *   — bash pane が cwd 一致だけで無関係な古いセッションに紐付いてしまう、今回の報告と同型の誤爆を
 *   防ぐため。
 * - 'detected': claude/codex プロセスを検出できた。processStartMs 以降に更新されていない候補は
 *   全層で拒否する。agentTypes は実際にこのウィンドウの pane 群で見つかった実行体の種別集合
 *   （通常は単一。claude/codex 両方を別 pane で動かしている場合のみ2件）— cwd 照合フォールバック
 *   （優先順位3）の候補ソースをこの集合に限定するために使う（下記 resolveViaCwdMatch 参照。
 *   Issue #338フォロー: 同 cwd に存在する「別ウィンドウで生きている別種エージェントのセッション」
 *   を、mtime が新しいというだけで誤って拾ってしまうバグの修正）。
 */
type ProcessGateState =
  | { kind: 'unavailable' }
  | { kind: 'not_detected' }
  | { kind: 'detected'; processStartMs: number; agentTypes: Set<'claude' | 'codex'> };

function toGateState(
  detection: { entries: ProcessEntry[]; processStartMs: number | null; agentTypes: Set<'claude' | 'codex'> } | null,
): ProcessGateState {
  if (detection === null) return { kind: 'unavailable' };
  if (detection.processStartMs === null) return { kind: 'not_detected' };
  return { kind: 'detected', processStartMs: detection.processStartMs, agentTypes: detection.agentTypes };
}

// ─── Helpers ───

function resolveWindowRef(window: Pick<Window, 'muxRef' | 'tmuxTarget'>) {
  return window.muxRef ?? muxRefFromTmuxTarget(window.tmuxTarget);
}

export function splitWindowTarget(tmuxTarget: string): { sessionName: string; windowSpec: string } {
  const colonIndex = tmuxTarget.indexOf(':');
  if (colonIndex === -1) return { sessionName: tmuxTarget, windowSpec: '' };
  return { sessionName: tmuxTarget.slice(0, colonIndex), windowSpec: tmuxTarget.slice(colonIndex + 1) };
}

/**
 * window.paneLayout に、解決済みセッション（sessionId優先、なければ workerType）に対応するメタがあれば
 * そのペインを返す（優先順位・最優先）。paneLayout はウィンドウ作成時に確定したペイン構成のメタデータで、
 * pane_current_command のようなランタイム状態のブレに影響されない。
 */
export function findPaneLayoutMatch(
  paneLayout: PaneLayout | null,
  windowPanes: MuxPaneInfo[],
  resolvedSessionId: string,
  resolvedAgentType: string,
): string | null {
  if (!paneLayout) return null;

  const bySessionId = paneLayout.panes.find((p) => p.agentSessionId === resolvedSessionId);
  const metaPane = bySessionId ?? paneLayout.panes.find((p) => p.workerType === resolvedAgentType);
  if (!metaPane) return null;

  // By place, not by tmux's number: a window made again may be numbered otherwise than the one the layout was saved on.
  const inOrder = [...windowPanes].sort((a, b) => a.paneIndex - b.paneIndex);
  const match = inOrder[savedPaneOrdinal(paneLayout, metaPane) - 1];
  return match?.paneId ?? null;
}

/** 「エージェントが動いていそうな pane」を選ぶ。paneLayout メタ → command 完全一致 → アクティブ pane → node 系 → 先頭 pane の順。 */
function selectPane(
  panes: MuxPaneInfo[],
  activePaneIndex: number | null,
  paneLayout: PaneLayout | null,
  resolvedSessionId: string,
  resolvedAgentType: string,
): string | null {
  const metaMatch = findPaneLayoutMatch(paneLayout, panes, resolvedSessionId, resolvedAgentType);
  if (metaMatch) return metaMatch;

  const exactMatch = panes.find((p) => AGENT_COMMAND_EXACT.has(p.currentCommand.toLowerCase()));
  if (exactMatch) return exactMatch.paneId;

  if (activePaneIndex !== null) {
    const active = panes.find((p) => p.paneIndex === activePaneIndex);
    if (active) return active.paneId;
  }

  const nodeMatch = panes.find((p) => AGENT_COMMAND_PATTERN.test(p.currentCommand));
  if (nodeMatch) return nodeMatch.paneId;

  return panes[0]?.paneId ?? null;
}

// ─── Service ───

/**
 * windows テーブルの1行から「そのウィンドウで動いているエージェントの会話セッション」を自動解決する
 * サービス（Issue #69 Phase E-1）。手動のセッション選択（TranscriptPaneService.listPaneCandidates に
 * よるユーザー選択）の前段として、優先順位つきで自動判定を試みる:
 *
 * 1. ウィンドウ自身のセッション: window.agentSessionId があれば、window.workerType に対応するソース
 *    （claude/codex。generic 等未対応 workerType は次の優先順位へ）で実在確認して採用する。プロジェクト
 *    直属ウィンドウ（taskId が null）もここで解決できる。
 * 2. タスク連携: window.taskId に紐づく task の agent_session_id を採用する。ソース選択は window.workerType
 *    に従い（claude/codex ならそれ固定）、workerType が不明/未対応な場合は全ソースを実在確認で総当たりする。
 * 3. cwd 照合フォールバック: このウィンドウの pane の cwd と、全 TranscriptSource のセッション一覧の cwd を
 *    突合し、直近 30 分以内に更新された最新セッションを採用（claude/codex 横断）。
 * 4. pane 選定: 上記いずれかで解決したセッションに対し、window.paneLayout にそのセッション/workerType の
 *    メタがあれば最優先で採用し、無ければ pane_current_command が claude/codex に完全一致する pane、
 *    無ければアクティブ pane、それも無ければ node 系 pane、最後に先頭 pane を返す。選定した pane の
 *    agentDetected は detectAgent() が別途多層判定する（コマンド完全一致 → プロセス実体検査 →
 *    セッション活動シグナル）。
 *
 * セッション自動解決は、会話ログを読めるサーバー（local と agent。TranscriptSourceProvider.forServer が
 * 非 null を返すもの）で行う。agent サーバーの会話ログ・プロセス検出（ps）はエージェント経由（Issue #361）。
 * 読めないサーバー種別は 'unsupported_server'、エージェントに届かなければ 'agent_unreachable'、会話ログ API を
 * 持たない古いエージェントは 'agent_outdated'。pane 解決（優先順位4のロジック）自体は mux driver の
 * 抽象化により全サーバー種別で動作するため、セッションが解決できない場合でも
 * best-effort で paneId・window.workerType 由来の agentType を返す（Issue #69 仕様調整3。
 * ウィンドウ直接入力 API がセッション JSONL 未作成でもチャットを開始できるようにするため）。
 * server 自体が見つからない場合（window.serverName が指す ServerConfig が存在しない）は
 * tmux コマンドを打つ先すら無いため best-effort もできない。
 *
 * プロセス起動時刻ゲート（Issue #338）: 優先順位1〜3で見つかった候補セッションは、採用前に
 * 「mtime ≧ 現在のこのウィンドウで動作中のエージェントプロセスの起動時刻 − 猶予」を満たすか
 * 検査される（`claude --resume` 等の再開は書き込みが継続するため mtime が更新され続け、正しく
 * 通る）。ウィンドウを閉じて同じ cwd で新しい claude を開いた直後（旧セッションの mtime がプロセス
 * 開始より前で止まっている）はこの検査で棄却され、unresolved（pane-only モード）へ倒れる —
 * 新セッションの JSONL が実際に書かれ始めれば、次回の解決（既存のポーリング）で新セッションに
 * 昇格する。詳細は ProcessGateState のコメントを参照。
 */
export class WindowSessionResolver {
  constructor(
    private readonly taskRepo: ITaskRepository,
    private readonly muxDriverRegistry: MuxDriverRegistry,
    private readonly serverRepo: IServerRepository,
    private readonly sourceProvider: TranscriptSourceProvider,
    private readonly sessionCaptureService: SessionCaptureService,
    private readonly transportFactory: TransportFactory,
    /** Conversations of headless chats: a shared folder never makes one a window's. */
    private readonly isReservedConversation: (sessionId: string) => boolean,
  ) {}

  async resolve(window: Window): Promise<WindowSessionResolution> {
    try {
      return await this.resolveWindow(window);
    } catch (err) {
      // pane の解決（mux 経由）がエージェントに届かない。ハブ全体を遅くしないよう、例外ではなく
      // 「届かない」という未解決として返す（フロントは offline 表示にする）。
      if (err instanceof AgentUnreachableError) return { resolved: false, reason: 'agent_unreachable', agentDetected: false };
      throw err;
    }
  }

  private async resolveWindow(window: Window): Promise<WindowSessionResolution> {
    const server = this.serverRepo.findByName(window.serverName);
    if (!server) {
      return { resolved: false, reason: 'unsupported_server', agentDetected: false };
    }

    const windowPanes = await this.getWindowPanes(server, window);
    // null = このサーバー種別は会話ログを読めない（ssh）。session の自動解決もプロセス検出も行わない。
    const sources = this.sourceProvider.forServer(server);

    let gate: ProcessGateState = { kind: 'unavailable' };
    let psEntries: ProcessEntry[] | null = null;
    let rootPids: number[] = [];
    let unresolvedReason: UnresolvedReason = sources !== null ? 'no_recent_session' : 'unsupported_server';

    if (sources !== null) {
      const detection = await this.detectWindowAgentProcess(server, windowPanes);
      gate = toGateState(detection);
      psEntries = detection?.entries ?? null;
      rootPids = detection?.rootPids ?? [];

      try {
        const resolved = await this.resolveSessionTiers(server, sources, window, windowPanes, gate, psEntries, rootPids);
        if (resolved) return resolved;
      } catch (err) {
        // 会話ログの読み取り先（エージェント）に届かない／会話ログ API を持たない古いエージェント。
        // 会話ログは読めないが、pane の解決とウィンドウ直接入力は下の best-effort で続ける。
        if (err instanceof AgentUnreachableError) unresolvedReason = 'agent_unreachable';
        else if (err instanceof TranscriptAgentOutdatedError) unresolvedReason = 'agent_outdated';
        else if (err instanceof TranscriptAgentBadResponseError) unresolvedReason = 'agent_bad_response';
        else throw err;
      }
    }

    // best-effort な agentType の既定は workerType > プロセス検出（単一種別のみ判明している場合）
    // > 既定なし。既定を 'claude' 等に倒すと未検出時に誤表示するため、判明しなければ undefined のまま
    // フロントの警告表示に委ねる（Issue #338フォロー）。
    const detectedType = gate.kind === 'detected' && gate.agentTypes.size === 1 ? [...gate.agentTypes][0] : undefined;
    const fallbackAgentType = window.workerType ?? detectedType;
    const fallback = await this.resolvePaneWithDetection(server, sources, window, windowPanes, '', fallbackAgentType ?? '', psEntries);
    if (!fallback) return { resolved: false, reason: unresolvedReason, agentDetected: false };
    return { resolved: false, reason: unresolvedReason, paneId: fallback.paneId, agentType: fallbackAgentType, agentDetected: fallback.agentDetected };
  }

  /**
   * 優先順位1〜3（window 由来 → task 由来 → cwd 照合）でセッションを解決する。どの層でも解決できなければ null。
   * 会話ログの読み取りに失敗した場合（エージェントに届かない等）は例外をそのまま投げ、呼び出し元（resolve）が
   * 未解決の理由に変換する。
   */
  private async resolveSessionTiers(
    server: ServerConfig,
    sources: TranscriptSource[],
    window: Window,
    windowPanes: MuxPaneInfo[],
    gate: ProcessGateState,
    psEntries: ProcessEntry[] | null,
    rootPids: number[],
  ): Promise<WindowSessionResolution | null> {
    const linkedSources = this.sourceProvider.forServer(server, configDirForSession(window, window.agentSessionId)) ?? sources;
    const windowLinked = await this.resolveViaWindow(linkedSources, window);
    if (windowLinked && await this.passesSessionGate(linkedSources, gate, windowLinked.agentType, windowLinked.sessionId, EXPLICIT_LINK_SKEW_MS, psEntries, rootPids)) {
      const pane = await this.resolvePaneWithDetection(server, linkedSources, window, windowPanes, windowLinked.sessionId, windowLinked.agentType, psEntries);
      if (pane) return { resolved: true, agentType: windowLinked.agentType, sessionId: windowLinked.sessionId, ...pane };
    }

    const taskLinked = await this.resolveViaTask(sources, window);
    if (taskLinked && await this.passesSessionGate(sources, gate, taskLinked.agentType, taskLinked.sessionId, EXPLICIT_LINK_SKEW_MS, psEntries, rootPids)) {
      const pane = await this.resolvePaneWithDetection(server, sources, window, windowPanes, taskLinked.sessionId, taskLinked.agentType, psEntries);
      if (pane) return { resolved: true, agentType: taskLinked.agentType, sessionId: taskLinked.sessionId, ...pane };
    }

    // gate が 'not_detected'（このウィンドウのどの pane にも claude/codex が居ない）の場合、
    // cwd 照合フォールバックは行わない。tier1/2 はウィンドウ/タスクがそのセッションと明示的に
    // 紐付いている記録なので存置する一方、tier3 は cwd が一致するだけで他ウィンドウ由来の
    // セッションを拾ってしまい得るため、エージェントが実際には動いていない pane（bash に戻った
    // 等）に別セッションの会話を誤って紐付けるバグ（今回の実機報告と同型）を再発させないため。
    if (gate.kind !== 'not_detected') {
      // gate が 'detected' の場合、cwd 照合フォールバックの候補ソースを実際にこのウィンドウで
      // 検出できたエージェント種別に限定する（Issue #338フォロー）。同 cwd に「別ウィンドウで
      // 生きている別種エージェントのセッション」が存在しても、そちらは mtime が新しいだけで
      // このウィンドウの実行体とは無関係なため拾わない。
      const allowedAgentTypes = gate.kind === 'detected' ? gate.agentTypes : null;
      const processStartMs = gate.kind === 'detected' ? gate.processStartMs : null;
      const cwdMatched = await this.resolveViaCwdMatch(sources, windowPanes, allowedAgentTypes, processStartMs);
      // 作成時刻一致で採用した候補（cwdMatched.viaCreationMatch）は、mtime が古くても
      // 「このプロセスが作ったセッション」という決定的な証拠で既に採用可否を判定済みなので、
      // 通常の mtime ベースの passesSessionGate は再適用しない（適用すると古い mtime で
      // 棄却されてしまい、この tier3 拡張の意味がなくなる）。
      if (cwdMatched && (cwdMatched.viaCreationMatch || await this.passesSessionGate(sources, gate, cwdMatched.agentType, cwdMatched.sessionId, CWD_MATCH_SKEW_MS, psEntries, rootPids))) {
        const pane = await this.resolvePaneWithDetection(server, sources, window, windowPanes, cwdMatched.sessionId, cwdMatched.agentType, psEntries);
        if (pane) {
          // tier3（cwd 照合フォールバック）でのみ解決結果を windows テーブルへ書き戻す（Issue #338）。
          // window.agentSessionId が未設定のウィンドウで respawn 後の再解決コストを下げるため。
          // tier1（window 由来）は既に書き込み済みで対象外。tier2（task 由来）は
          // SessionCaptureService.adoptResolvedSession 内の isAssigned ガードが「そのタスク自身への
          // 割当」を検出して常に書き込みを拒否するため、自然に書き戻しをスキップする。
          this.sessionCaptureService.adoptResolvedSession(window.id, cwdMatched.sessionId);
          return { resolved: true, agentType: cwdMatched.agentType, sessionId: cwdMatched.sessionId, ...pane };
        }
      }
    }
    return null;
  }

  /**
   * 軽量な稼働判定（Issue #338 フォロー、AZITO監視強化: agent-activity が hook/supervisor
   * 接続を前提とするのに対し、こちらは resolve() のレイヤー2（プロセス実体検査）・レイヤー3
   * （セッション活動シグナル、SESSION_ACTIVITY_WINDOW_MS を共有）だけを使い、hook/supervisor
   * の配線が無いウィンドウ（手動で立てた codex/claude ペイン等）でも「実際に動いているか」を
   * 判定できるようにする。resolve() 自体（セッション*解決*のための優先順位付きロジック）とは別の
   * 軽量パスとして独立させてある — 呼び出し元（WindowActivityStatusService）は「このウィンドウの
   * どれかの pane に claude/codex プロセスが存在するか」「window/task に紐づくセッションが直近
   * 書き込まれているか」だけを知りたく、cwd 照合フォールバック等の解決優先順位は不要なため。
   *
   * status:
   * - 'offline': server が見つからない／非local／pane が無い／ps 呼び出し失敗／どの pane にも
   *   claude/codex プロセスが見当たらない。
   * - 'working': プロセスが見つかり、かつ末尾の**意味あるエントリ**が in_progress（応答待ち／
   *   実行中）で、そのエントリ自身の timestamp が SESSION_ACTIVITY_WINDOW_MS 以内。
   * - 'idle': 上記以外。プロセスは生きているがターンが終わっている／中断された／ローカルコマンド
   *   完了／セッション未紐付け／意味あるエントリの再新性が無い、のいずれか。
   *
   * terminal_final を working 扱いしない理由（P3: 完了意味論の reason 駆動化）: 以前はここで
   * terminal_final を「再新性の窓（120秒）の間 working を見せ続ける」ことで、短いターンでも
   * フロントが working→非working 遷移を観測でき完了行を合成できるようにしていた。これは
   * 「最下位 Tier が実際には終わっているものを working と偽装する」観測窓ハックであり、
   * 上位 Tier の沈黙中に偽の稼働を注入する唯一の残存経路だった。完了の可視化は偽装ではなく
   * `completedAt`（下記）→ AgentActivityMonitor の reason='completed' 遷移が担う。
   *
   * completedAt: 末尾の意味あるエントリが terminal_final（エージェントの最終応答で終わっている）で、
   * その timestamp が SESSION_ACTIVITY_WINDOW_MS 以内なら、その timestamp（epoch ms）。それ以外は
   * null。呼び出し元（AgentActivityMonitor の Tier 4）はこれを「このウィンドウで完了が起きた時刻」
   * として使い、completed 遷移を発行する。
   *
   * 再新性の根拠は tailState.lastEntryTimestampMs（末尾の意味あるエントリ自身の timestamp）**のみ**
   * とし、mtime へはフォールバックしない（P3、codex Important 5 の封鎖）。mtime は「粗い足切り」
   * （これが古ければ tail 読み自体を省略できる）にしか使わない。`claude --resume` が起動時に書き込む
   * housekeeping レコード（ai-title/mode/permission-mode/file-history-snapshot 等）は mtime を更新
   * するが TranscriptEntry へ正規化されない＝意味あるエントリではないため、mtime を再新性の根拠に
   * すると「意味あるエントリが一度も無い／古いだけ」のセッションがリスポーン直後に working へ
   * 誤判定される（実観測）。lastEntryTimestampMs が無い（tail が 'unknown' = ファイルなし／読めない／
   * parse 失敗／末尾窓に意味あるレコードなし、あるいはエントリに timestamp が無い）場合は
   * **working の根拠なし** として idle に倒す。
   */
  async getActivityStatus(window: Window, snapshot?: ActivityProbeSnapshot): Promise<WindowActivityProbeResult> {
    const server = this.serverRepo.findByName(window.serverName);
    if (!server || server.type !== 'local') return OFFLINE_PROBE_RESULT;
    const windowPanes = await this.getWindowPanes(server, window, snapshot?.allPanes);
    const detection = await this.detectWindowAgentProcess(server, windowPanes, snapshot?.psEntries);
    if (!detection || detection.processStartMs === null) return OFFLINE_PROBE_RESULT;

    const sessionId = window.agentSessionId
      ?? (window.taskId !== null ? this.taskRepo.findForWindow(window.id)?.agentSessionId ?? null : null);
    if (!sessionId) return IDLE_PROBE_RESULT;
    const sources = this.sourceProvider.forServer(server, configDirForSession(window, sessionId));
    if (!sources) return OFFLINE_PROBE_RESULT;

    const agentType = window.workerType
      ?? (detection.agentTypes.size === 1 ? [...detection.agentTypes][0] : null);
    if (!agentType) return IDLE_PROBE_RESULT;

    const source = sources.find((s) => s.agentType === agentType);
    if (!source) return IDLE_PROBE_RESULT;
    const mtimeMs = await source.getSessionMtimeMs(sessionId);
    // 粗い足切り: mtime 自体が古ければ、意味あるエントリはそれよりさらに古いはずなので tail 読みは不要。
    if (mtimeMs === null || Date.now() - mtimeMs > SESSION_ACTIVITY_WINDOW_MS) return IDLE_PROBE_RESULT;

    const tail = await source.getSessionTailState(sessionId);
    // 診断用の付帯情報。判定には使わない（下の分岐は従来どおり tail.state / timestamp のみで決まる）。
    const diag = { tailState: tail.state, lastEntryTimestampMs: tail.lastEntryTimestampMs };
    // 意味あるエントリの timestamp が無い＝再新性の根拠が無い（mtime へは倒さない。上記コメント参照）。
    if (tail.lastEntryTimestampMs === null) return { ...IDLE_PROBE_RESULT, ...diag };
    if (Date.now() - tail.lastEntryTimestampMs > SESSION_ACTIVITY_WINDOW_MS) return { ...IDLE_PROBE_RESULT, ...diag };

    if (tail.state === 'terminal_final') {
      return { status: 'idle', completedAt: tail.lastEntryTimestampMs, interruptedAt: null, ...diag };
    }
    if (tail.state === 'terminal_interrupted') {
      return { status: 'idle', completedAt: null, interruptedAt: tail.lastEntryTimestampMs, ...diag };
    }
    if (tail.state === 'in_progress') return { status: 'working', completedAt: null, interruptedAt: null, ...diag };
    // terminal_local（/model 等のローカルコマンド完了）／unknown: working の根拠にも
    // 完了・中断の根拠にもしない。
    return { ...IDLE_PROBE_RESULT, ...diag };
  }

  /**
   * プロセス起動時刻ゲート（Issue #338）: 候補セッションが「現在動作中のエージェントプロセスの
   * 起動より後に更新されているか」を検査する。gate.kind !== 'detected' の場合はゲート適用不能
   * （非local／ps失敗／エージェント不検出）として常に true を返し、呼び出し元の従来挙動に委ねる
   * （'not_detected' 時の tier3 無効化は resolve() 側で別途行う）。
   *
   * 最優先の証拠として、まずプロセス引数によるセッションID照合（argsContainSessionId、Issue #338
   * フォロー）を試みる。ウィンドウの pane 群の子孫プロセスの実引数に candidate sessionId がそのまま
   * 含まれていれば（`codex resume <id>` / `claude --resume <id>` 等）、mtime の前後関係に関わらず
   * 「このプロセスが実際にこのセッションを再開して動いている」決定的な証拠として即座に受理する
   * （supervisor 経由の起動でファイル作成がプロセス起動に先行するケースを正しく拾うため）。
   *
   * 引数照合で判定できなければ mtime ゲートにフォールバックする。mtime が取得できない候補は
   * 安全側で棄却する（resume で書き込み継続中のセッションなら mtime は必ず取得できるはずで、
   * 取れない＝別のセッションとみなせる）。skewMs は呼び出し元の tier（tier1/2 か tier3 か）で
   * 異なる猶予を渡す。
   */
  private async passesSessionGate(
    sources: TranscriptSource[],
    gate: ProcessGateState,
    agentType: string,
    sessionId: string,
    skewMs: number,
    psEntries: ProcessEntry[] | null,
    rootPids: number[],
  ): Promise<boolean> {
    if (gate.kind !== 'detected') return true;
    if (psEntries && argsContainSessionId(psEntries, rootPids, sessionId)) return true;
    const source = sources.find((s) => s.agentType === agentType);
    const mtimeMs = (await source?.getSessionMtimeMs(sessionId)) ?? null;
    if (mtimeMs === null) return false;
    return mtimeMs >= gate.processStartMs - skewMs;
  }

  /**
   * プロセス起動時刻ゲート用の検出。ウィンドウの pane 群の pid を辿り、プロセス一覧（transport.listProcesses()）を
   * 1回取得してその子孫に claude/codex 実行体が無いか調べる
   * （detectAgent() のレイヤー2と同じ探索ロジック／同じ ps 結果を再利用し、ps を二重実行しない
   * — 呼び出し元がここで得た entries を resolvePaneWithDetection 経由で detectAgent() にも渡す）。
   * 検出できれば起動時刻（複数一致時は最古。findAgentProcessStartMs 参照）を processStartMs として
   * 返す。pane ごとに解決できた pid（rootPids）も合わせて返す — 引数によるセッションID照合
   * （argsContainSessionId、Issue #338フォロー）が、このウィンドウの pane 群の子孫プロセスに限定して
   * 探索するために使う。
   *
   * 戻り値 null は「ゲート適用不能」（tmux/ps 呼び出し失敗）。processStartMs が null（entries は
   * 取得できたがどの pane にも一致が無い）は「不検出」を意味し、resolve() 側でゲートの意味が
   * 変わる（'not_detected' として tier3 を無効化する）。
   */
  private async detectWindowAgentProcess(
    server: ServerConfig,
    windowPanes: MuxPaneInfo[],
    sharedPsEntries?: ProcessEntry[],
  ): Promise<{ entries: ProcessEntry[]; processStartMs: number | null; agentTypes: Set<'claude' | 'codex'>; rootPids: number[] } | null> {
    if (windowPanes.length === 0) return null;
    try {
      let entries: ProcessEntry[];
      if (sharedPsEntries) {
        entries = sharedPsEntries;
      } else {
        entries = await this.transportFactory.getTransport(server).listProcesses();
      }

      const driver = this.muxDriverRegistry.resolve(server);
      let processStartMs: number | null = null;
      const agentTypes = new Set<'claude' | 'codex'>();
      const rootPids: number[] = [];
      for (const pane of windowPanes) {
        const pid = await driver.panePidByHandle(server, asPaneHandle(pane.paneId));
        if (pid === null) continue;
        rootPids.push(pid);
        const startMs = findAgentProcessStartMs(entries, pid);
        if (startMs !== null && (processStartMs === null || startMs < processStartMs)) {
          processStartMs = startMs;
        }
        for (const type of findAgentProcessTypes(entries, pid)) agentTypes.add(type);
      }
      return { entries, processStartMs, agentTypes, rootPids };
    } catch {
      return null;
    }
  }

  /** 優先順位1: ウィンドウ自身のセッション。session が存在しなければ null（呼び出し元がフォールバックする）。 */
  private async resolveViaWindow(sources: TranscriptSource[], window: Window): Promise<{ agentType: string; sessionId: string } | null> {
    if (!window.agentSessionId) return null;
    return this.resolveSessionForId(sources, window.agentSessionId, window.workerType);
  }

  /** 優先順位2: タスク連携。session が存在しなければ null（呼び出し元がフォールバックする）。 */
  private async resolveViaTask(sources: TranscriptSource[], window: Window): Promise<{ agentType: string; sessionId: string } | null> {
    if (window.taskId === null) return null;
    const task = this.taskRepo.findForWindow(window.id);
    if (!task || !task.agentSessionId) return null;
    return this.resolveSessionForId(sources, task.agentSessionId, window.workerType);
  }

  /**
   * sessionId が実在するソースを、workerType（対応: claude/codex）で選ぶ。workerType が未対応/不明な
   * 場合は全ソースを実在確認で総当たりする。
   */
  private async resolveSessionForId(
    sources: TranscriptSource[],
    sessionId: string,
    workerType: string | null,
  ): Promise<{ agentType: string; sessionId: string } | null> {
    if (workerType !== null && SUPPORTED_WORKER_TYPES.has(workerType)) {
      const source = sources.find((s) => s.agentType === workerType);
      if (!source) return null;
      const meta = await source.getSessionCwd(sessionId);
      if (!meta) return null; // セッションファイルが実在しない（不正な session id を含む）
      return { agentType: workerType, sessionId };
    }

    for (const source of sources) {
      const meta = await source.getSessionCwd(sessionId);
      if (meta) return { agentType: source.agentType, sessionId };
    }
    return null;
  }

  /**
   * 優先順位3: cwd 照合フォールバック。
   * allowedAgentTypes が渡された場合（プロセス検出でこのウィンドウの実行体種別が判明している
   * 場合）、候補をその種別のソースに限定する（Issue #338フォロー）。同 cwd で別ウィンドウの
   * 別種エージェントが活動中でも、そのセッションは対象外にする — mtime だけで選ぶと、そちらが
   * より新しいというだけで誤って採用してしまう（実機報告: codex ペインに claude セッションが
   * 紐付く）。null（プロセス検出不能、gate.kind !== 'detected'）の場合は従来通り全ソース対象。
   *
   * 採用順位（Issue #338 フォロー）:
   * 1. 作成時刻一致: processStartMs が判明していれば、候補の作成時刻がその ±SESSION_CREATION_SKEW_MS
   *    以内のものを最優先で採用する（複数あれば最も近いもの）。「このプロセスが作ったセッション」なら
   *    mtime がどれだけ古くても（アイドルで長時間書き込みが無くても）正当な候補 — 30分ルール
   *    （RECENT_SESSION_WINDOW_MS）より優先する。呼び出し元に viaCreationMatch:true を返し、
   *    通常の mtime ベースの起動時刻ゲート（passesSessionGate）を再適用させない。
   * 2. mtime 最新: 上記が無ければ従来通り、直近 RECENT_SESSION_WINDOW_MS 以内で mtime 最新のものを
   *    採用する（呼び出し元が passesSessionGate で追加検査する）。
   */
  private async resolveViaCwdMatch(
    sources: TranscriptSource[],
    windowPanes: MuxPaneInfo[],
    allowedAgentTypes: Set<'claude' | 'codex'> | null,
    processStartMs: number | null,
  ): Promise<{ agentType: string; sessionId: string; viaCreationMatch: boolean } | null> {
    const windowCwds = new Set(windowPanes.map((p) => p.currentPath).filter((cwd) => cwd.length > 0));
    if (windowCwds.size === 0) return null;

    const eligibleSources = sources.filter(
      (source) => allowedAgentTypes === null || allowedAgentTypes.has(source.agentType as 'claude' | 'codex'),
    );
    const candidates = (await Promise.all(eligibleSources.map((source) => source.listSessions(undefined, { metadataOnly: true }))))
      .flat()
      .filter((session) => session.cwd !== null && windowCwds.has(session.cwd) && !this.isReservedConversation(session.sessionId));
    if (candidates.length === 0) return null;

    if (processStartMs !== null) {
      let best: { agentType: string; sessionId: string; diffMs: number } | null = null;
      for (const candidate of candidates) {
        const source = eligibleSources.find((s) => s.agentType === candidate.agentType);
        const createdMs = (await source?.getSessionCreatedMs(candidate.sessionId)) ?? null;
        if (createdMs === null) continue;
        const diffMs = Math.abs(createdMs - processStartMs);
        if (diffMs > SESSION_CREATION_SKEW_MS) continue;
        if (best === null || diffMs < best.diffMs) {
          best = { agentType: candidate.agentType, sessionId: candidate.sessionId, diffMs };
        }
      }
      if (best) return { agentType: best.agentType, sessionId: best.sessionId, viaCreationMatch: true };
    }

    const latest = candidates.reduce((a, b) => (b.mtimeMs > a.mtimeMs ? b : a));
    if (Date.now() - latest.mtimeMs > RECENT_SESSION_WINDOW_MS) return null;

    return { agentType: latest.agentType, sessionId: latest.sessionId, viaCreationMatch: false };
  }

  private async getWindowPanes(server: ServerConfig, window: Window, allPanes?: MuxPaneInfo[]): Promise<MuxPaneInfo[]> {
    const ref = resolveWindowRef(window);
    const panes = allPanes ?? await this.muxDriverRegistry.resolve(server).listAllPanes(server);
    return panes.filter((p) => paneInfoMatchesRef(p, ref));
  }

  /**
   * サーバー単位の共有スナップショット（`list-panes -a` ＋ `ps` を各1回）を取得する。
   * どちらかが失敗したら null を返し、呼び出し元はウィンドウ単位の従来経路にフォールバックする
   * のではなく、そのサーバーを 'offline' として扱う（ps が引けない＝プロセス実体を確認できない）。
   */
  async captureActivityProbeSnapshot(server: ServerConfig): Promise<ActivityProbeSnapshot | null> {
    try {
      const driver = this.muxDriverRegistry.resolve(server);
      const [allPanes, psEntries] = await Promise.all([
        driver.listAllPanes(server),
        this.transportFactory.getTransport(server).listProcesses(),
      ]);
      return { allPanes, psEntries };
    } catch {
      return null;
    }
  }

  /**
   * pane 選定（優先順位4）＋ agentDetected 判定を一度に行う。sessionId/agentType は解決済みセッションが
   * あれば渡す。best-effort 呼び出し時（セッション未解決）は sessionId='' / agentType=window.workerType ?? ''
   * を渡す — paneLayout メタは sessionId 空文字ではマッチせず、workerType 一致のみで判定される。
   * pane 未取得ならアクティブ pane 判定のため list-sessions を追加で1回引く（遅延評価）。
   * agentDetected の判定は detectAgent() に委譲する（多層判定、下記参照）。
   */
  private async resolvePaneWithDetection(
    server: ServerConfig,
    sources: TranscriptSource[] | null,
    window: Window,
    windowPanes: MuxPaneInfo[],
    sessionId: string,
    agentType: string,
    psEntries: ProcessEntry[] | null,
  ): Promise<{ paneId: string; agentDetected: boolean } | null> {
    if (windowPanes.length === 0) return null;

    // pane 選択には paneLayout メタを引き続き使う（Important #3 修正前と同じ優先順位）。ただし
    // agentDetected はここでは決定しない — メタは「作成時点でエージェント用と確定していた」ことしか
    // 示さず、その後エージェントが落ちて bash に戻った pane でも一致し続けるため、警告を誤って
    // 抑制してしまう。agentDetected は選択後に live な状態（コマンド／プロセス／セッション活動）から
    // 判定し直す。
    const metaMatch = findPaneLayoutMatch(window.paneLayout, windowPanes, sessionId, agentType);

    let paneId: string | null;
    if (metaMatch) {
      paneId = metaMatch;
    } else if (windowPanes.some((p) => AGENT_COMMAND_EXACT.has(p.currentCommand.toLowerCase()))) {
      paneId = selectPane(windowPanes, null, window.paneLayout, sessionId, agentType);
    } else {
      const activePaneIndex = await this.findActivePaneIndex(server, window);
      paneId = selectPane(windowPanes, activePaneIndex, window.paneLayout, sessionId, agentType);
    }
    if (!paneId) return null;

    const pane = windowPanes.find((p) => p.paneId === paneId);
    const agentDetected = await this.detectAgent(server, sources, pane, sessionId, agentType, psEntries);
    return { paneId, agentDetected };
  }

  /**
   * agentDetected の多層判定。上位が真ならそこで確定し、下位の検査は行わない（無駄な ps/statSync を
   * 避ける）:
   *
   * 1. pane_current_command が claude/codex に完全一致（環境によってはこれで十分）。
   * 2. プロセス実体検査（local サーバーのみ）: Claude Code は node スクリプトとして起動するため、
   *    シェバン経由の exec では pane_current_command が "node" になり得る（実機確認済み）。pane_pid
   *    の子孫プロセスの実引数（ps args）を辿り、claude/codex 実行体があるか調べる。
   * 3. セッション活動シグナル: 解決済みセッション（sessionId 非空）の JSONL が直近
   *    SESSION_ACTIVITY_WINDOW_MS 以内に更新されていれば、エージェントが書き込み中＝生きているとみなす。
   * 4. いずれも偽なら false（警告表示は正当）。
   *
   * レイヤー2/3 は「検出できなかった」ことしか意味しない（tmux/ps 呼び出し失敗・非対応サーバー種別・
   * セッション未解決を含む）ため、下位レイヤーに委ねるだけで、誤って agentDetected を確定させることはない。
   *
   * レイヤー2が使う ps 結果（psEntries）は resolve() 側でプロセス起動時刻ゲート用に既に1回実行済みの
   * ものをそのまま受け取る（detectWindowAgentProcess 参照）。ここで改めて ps を実行しない。
   */
  private async detectAgent(
    server: ServerConfig,
    sources: TranscriptSource[] | null,
    pane: MuxPaneInfo | undefined,
    sessionId: string,
    agentType: string,
    psEntries: ProcessEntry[] | null,
  ): Promise<boolean> {
    if (pane === undefined) return false;

    if (AGENT_COMMAND_EXACT.has(pane.currentCommand.toLowerCase())) return true;

    if (sources !== null && (await this.detectAgentProcess(server, pane.paneId, psEntries))) return true;

    if (sessionId && sources !== null) {
      const source = sources.find((s) => s.agentType === agentType);
      const mtimeMs = (await source?.getSessionMtimeMs(sessionId)) ?? null;
      if (mtimeMs !== null && Date.now() - mtimeMs <= SESSION_ACTIVITY_WINDOW_MS) return true;
    }

    return false;
  }

  /**
   * レイヤー2の実処理。pane_pid を取得し、resolve() 側で1回実行済みの ps 結果（psEntries）から
   * その子孫に claude/codex 実行体が無いか調べる。psEntries が null（ゲート側で ps 自体が失敗した）
   * ならこのレイヤーの「検出できず」として false を返す（detectAgent 側のコメントの通り、これは
   * 誤って警告を消す方向には働かない）。
   */
  private async detectAgentProcess(server: ServerConfig, paneId: string, psEntries: ProcessEntry[] | null): Promise<boolean> {
    if (psEntries === null) return false;
    try {
      const driver = this.muxDriverRegistry.resolve(server);
      const pid = await driver.panePidByHandle(server, asPaneHandle(paneId));
      if (pid === null) return false;
      return isAgentProcessRunning(psEntries, pid);
    } catch {
      return false;
    }
  }

  private async findActivePaneIndex(server: ServerConfig, window: Window): Promise<number | null> {
    const ref = resolveWindowRef(window);
    const driver = this.muxDriverRegistry.resolve(server);
    const workspaces = await driver.listWorkspaces(server);
    // Same-named workspaces can exist in tmux and misao: only the ref's own mux is searched.
    const ws = workspaces.find((s) => s.name === ref.workspace && (s.kind ?? ref.kind) === ref.kind);
    if (!ws) return null;
    const win = ws.windows.find((w) => windowInfoMatchesRef(w, ref));
    if (!win) return null;
    return win.panes.find((p) => p.active)?.index ?? null;
  }
}
