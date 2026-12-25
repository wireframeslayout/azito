import { randomUUID } from 'node:crypto';
import type { ExecResult, ITerminalStream } from '../servers/transport/ServerTransport';
import type { TransportFactory } from '../servers/transport/TransportFactory';
export { ServerConfig } from '../servers/Server';
import type { ServerConfig } from '../servers/Server';
import { generateWindowName, extractWindowId } from './windowNameUtils';
import type { IMuxClient, PaneLocation, PaneProgram, PaneWindowLabels } from './IMuxClient';
import { MuxDriverUnavailableError, MuxOperationUnsupportedError } from './MuxCapabilityError';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import { HostProfileError } from '../../shared/os/hostProfile';
import { composePaneEnv, type HubPaneEnvConfig } from './hubPaneEnv';
import { type MuxRef, type PaneHandle, type PaneOrdinal, type MuxCapabilities, type MuxDriverKind, asPaneHandle, muxRefFromTmuxTarget, tmuxTargetFromMuxRef } from '@azito/shared';
import { windowSpecMatches, type TmuxPane, type TmuxWindow, type TmuxSession, type TmuxPaneInfo, type MuxWorkspace, type MuxWindowInfo, type MuxPane, type MuxPaneInfo } from './types';
import { sanitizedTmuxError, tmuxFailureReason } from './tmuxFailureReason';
import { HOOK_EVENTS, buildHookValue, buildHookSetArgs, buildHookUnsetArgs } from './tmuxHooks';

export type { TmuxPane, TmuxWindow, TmuxSession, TmuxPaneInfo, MuxWorkspace, MuxWindowInfo, MuxPane, MuxPaneInfo };

// ─── Special keys for send-keys ───

const SPECIAL_KEYS = new Set([
  'Enter', 'Escape', 'Tab', 'Space', 'BSpace',
  'Up', 'Down', 'Left', 'Right',
  'Home', 'End', 'PageUp', 'PageDown',
  'C-c', 'C-d', 'C-z', 'C-a', 'C-e', 'C-k', 'C-l', 'C-u', 'C-w', 'C-r',
  'M-b', 'M-f',
]);

// ─── Window spec matching (moved to types.ts; re-exported for compatibility) ───

export { windowSpecMatches } from './types';

// ─── Session listing (shared by listSessions / listSessionsForSecurityGate) ───

const TMUX_LIST_PANES_FORMAT = [
  '#{session_name}', '#{session_windows}', '#{session_attached}', '#{session_created}',
  '#{window_index}', '#{window_name}', '#{window_active}', '#{window_activity}',
  '#{pane_index}', '#{pane_current_command}', '#{pane_width}', '#{pane_height}', '#{pane_active}', '#{pane_pid}', '#{pane_id}', '#{pane_title}',
].join('|||');

/** Parses `tmux list-panes -a -F <TMUX_LIST_PANES_FORMAT>` stdout into sessions (unfiltered). */
function parseSessionLines(stdout: string): TmuxSession[] {
  const sessionMap = new Map<string, {
    name: string;
    windowCount: number;
    attached: boolean;
    created: number;
    windows: Map<number, TmuxWindow>;
  }>();

  for (const line of stdout.trim().split('\n')) {
    if (!line) continue;
    const parts = line.split('|||');
    const [sName, sWindows, sAttached, sCreated, wIndex, wName, wActive, wActivity, pIndex, pCommand, pWidth, pHeight, pActive, pPid, pId] = parts;

    if (!sessionMap.has(sName)) {
      sessionMap.set(sName, {
        name: sName,
        windowCount: parseInt(sWindows, 10),
        attached: sAttached === '1',
        created: parseInt(sCreated, 10),
        windows: new Map(),
      });
    }

    const session = sessionMap.get(sName)!;
    const wIdx = parseInt(wIndex, 10);
    if (!session.windows.has(wIdx)) {
      session.windows.set(wIdx, {
        index: wIdx,
        name: wName,
        active: wActive === '1',
        activity: parseInt(wActivity, 10),
        panes: [],
      });
    }

    const { panes } = session.windows.get(wIdx)!;
    panes.push({
      index: parseInt(pIndex, 10),
      // tmux lists a window's panes in index order.
      ordinal: panes.length + 1,
      command: pCommand,
      title: parts.slice(15).join('|||'),
      width: parseInt(pWidth, 10),
      height: parseInt(pHeight, 10),
      active: pActive === '1',
      pid: parseInt(pPid, 10),
      handle: pId || undefined,
    });
  }

  return Array.from(sessionMap.values()).map((s) => ({
    ...s,
    windows: Array.from(s.windows.values()),
  }));
}

/**
 * Matches the two `tmux list-panes -a` failure wordings that mean "there is
 * no tmux server to list sessions from" — verified against a live tmux 3.4
 * binary (this project's target version, see AGENTS.md):
 *   - `error connecting to <sock> (No such file or directory)` — socket file
 *     never existed (server never started).
 *   - `no server running on <sock>` — socket file exists but the server
 *     process behind it is gone.
 * See `TmuxClient.listSessionsForSecurityGate` for why this distinction
 * matters: anything NOT matching one of these two is an unverifiable failure
 * that must be treated as "cannot confirm no sessions," not as "no sessions."
 */
function isTmuxNoServerRunning(output: string): boolean {
  return /no server running on|error connecting to .*\(no such file or directory\)/i.test(output);
}

// ─── TmuxClient ───

const LINKED_SESSION_PREFIX = '_azito_';

/** tmux reads an argument that ends with `;` as a command separator and drops the `;`; a `\;` ending keeps it. */
const tmuxLiteralArg = (text: string): string => (text.endsWith(';') ? `${text.slice(0, -1)}\\;` : text);

export class TmuxClient implements IMuxClient {
  readonly kind: MuxDriverKind = 'tmux';
  readonly caps: MuxCapabilities = {
    changeEvents: true, agentState: false,
    independentClients: true, copyMode: true,
  };
  readonly supportsPaneLabels = false;
  private readonly hubEnvConfig: HubPaneEnvConfig;

  constructor(
    private transportFactory: TransportFactory,
    publicUrl: string,
    private uiToken: string,
    /** Loopback URL of this hub (`http://127.0.0.1:<port>`). */
    private localUrl: string,
    private webhookToken: string,
    harnessPrefix: string,
  ) {
    this.hubEnvConfig = { publicUrl, localUrl, webhookToken, harnessPrefix };
  }

  // Env args injected into every new-session / new-window via `-e` (the rule is shared with every mux driver: hubPaneEnv).
  private envArgs(server: ServerConfig, extraEnv: Record<string, string> | undefined): string[] {
    return Object.entries(composePaneEnv(this.hubEnvConfig, server, extraEnv)).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  }

  /** A split gets the hub env explicitly (it must not depend on the session env or the tmux version), the caller's on top, the isolation mask last. */
  private splitEnv(server: ServerConfig, extraEnv: Record<string, string> | undefined): Record<string, string> {
    return composePaneEnv(this.hubEnvConfig, server, extraEnv);
  }

  private async runTmuxCommand(server: ServerConfig, args: string[]): Promise<ExecResult> {
    let result: ExecResult;
    try {
      result = await this.transportFactory.getTransport(server).execMux({ kind: 'tmux', args });
    } catch (err) {
      if (err instanceof AgentUnreachableError || err instanceof MuxDriverUnavailableError || err instanceof HostProfileError) throw err;
      throw sanitizedTmuxError(args[0], err);
    }
    if (result.code === 0) return result;
    const output = `${result.stderr}\n${result.stdout}`;
    const reason = tmuxFailureReason(output, result.code);
    return { code: result.code, stdout: '', stderr: `tmux ${args[0]} failed: ${reason}` };
  }

  /** For commands whose result no caller looks at: a failure rejects on an agent server as it does on a local one. */
  private async runTmuxOrThrow(server: ServerConfig, args: string[]): Promise<ExecResult> {
    const result = await this.runTmuxCommand(server, args);
    if (result.code !== 0) throw new Error(result.stderr);
    return result;
  }

  async listSessions(server: ServerConfig): Promise<TmuxSession[]> {
    try {
      const stdout = await this.execListPanesAll(server);
      return parseSessionLines(stdout).filter((s) => !s.name.startsWith('_azito_'));
    } catch (err: unknown) {
      const e = err as { message?: string; stderr?: string };
      const output = `${e.message ?? ''}\n${e.stderr ?? ''}`;
      if (output.includes('no server running') && !output.includes('no such socket file')) {
        return [];
      }
      throw err;
    }
  }

  /**
   * Security-gate-only variant of {@link listSessions}, used exclusively by
   * the isolation-enablement check in `servers/routes.ts` (Issue #29 review,
   * Critical finding 1). Two deliberate differences from the display-oriented
   * `listSessions()`:
   *
   * 1. Exit code is authoritative. `LocalTransport.execTmux` rejects the
   *    promise on ANY non-zero tmux exit, but `AgentTransport.execTmux` never
   *    rejects on the remote command's own exit code — it resolves with
   *    whatever `ExecResult` (including non-zero `code`) the agent process's
   *    tmux run produced, only rejecting on an HTTP-level failure (see
   *    `AgentTransport.post` / `agent/routes.ts`'s `execTmuxCommand`, and the
   *    same normalization already used by `resolveKillOutcome`/
   *    `checkPaneLiveness`). `listSessions()` only inspects `stdout`, so on an
   *    `agent`-type server a connection/permission failure that still HTTP
   *    200s with an empty `stdout` reads as "no sessions" — fail open. Here,
   *    ANY non-zero code is treated as "cannot verify" (thrown) UNLESS the
   *    output matches one of the two tmux-no-server-running wordings verified
   *    against a live tmux 3.4 binary below.
   * 2. `_azito_` linked sessions (the temporary sessions `openTerminal`
   *    creates) are NOT excluded. `listSessions()` hides them because they're
   *    display noise, but if the original session they link to disappeared
   *    while the linked one is still alive, a pane carrying credentials can
   *    still be live under that name — the isolation gate must count it.
   *
   * No-server confirmation is limited to the two wordings actually produced
   * by `tmux list-panes -a` when there is nothing to list (verified by
   * running both scenarios against tmux 3.4, the version this project
   * targets — see AGENTS.md):
   *   - `error connecting to <sock> (No such file or directory)` — the tmux
   *     socket file itself has never been created (server never started).
   *   - `no server running on <sock>` — the socket file exists but the tmux
   *     server process behind it is gone (e.g. it exited after its last
   *     session was killed).
   * Any other failure (auth rejection, network unreachable, timeout, a
   * genuinely unexpected tmux error) does NOT match either wording and is
   * therefore re-thrown, so the caller fails closed (409) instead of
   * treating an unverifiable state as "no sessions."
   */
  async listSessionsForSecurityGate(server: ServerConfig): Promise<TmuxSession[]> {
    const format = TMUX_LIST_PANES_FORMAT;
    let result: ExecResult;
    try {
      result = await this.runTmuxCommand(server, ['list-panes', '-a', '-F', format]);
    } catch (err) {
      result = { stdout: '', stderr: err instanceof Error ? err.message : String(err), code: 1 };
    }
    if (result.code === 0) {
      return parseSessionLines(result.stdout);
    }
    const output = `${result.stderr || ''}${result.stdout || ''}`;
    if (isTmuxNoServerRunning(output)) {
      return [];
    }
    // runTmuxCommand already words a tmux failure as `tmux list-panes failed: <class>`; only an error it rethrows
    // as it is (unreachable agent, unavailable driver, host profile) still needs the prefix.
    throw new Error(output.startsWith('tmux list-panes failed') ? output : `tmux list-panes failed: ${output || `exit ${result.code}`}`);
  }

  private async execListPanesAll(server: ServerConfig): Promise<string> {
    const result = await this.runTmuxCommand(server, ['list-panes', '-a', '-F', TMUX_LIST_PANES_FORMAT]);
    // A host where no tmux server has started yet has no sessions; any other failure is not an empty list.
    if (result.code !== 0 && !isTmuxNoServerRunning(result.stderr)) throw new Error(result.stderr);
    return result.stdout;
  }

  /**
   * `tmux new-session` always creates one window — there is no such thing as a
   * session with zero windows. Callers that immediately want a specific window
   * should pass `windowName` + `exactName` so that first window *is* the one
   * they want; otherwise the generated `win--xxxx` shell is left behind as an
   * orphan nobody manages.
   */
  async createSession(server: ServerConfig, sessionName: string, options?: { command?: string; windowName?: string; exactName?: boolean; extraEnv?: Record<string, string> }): Promise<{ result: ExecResult; windowName: string }> {
    const windowName = options?.exactName && options?.windowName
      ? options.windowName
      : generateWindowName(options?.windowName || 'win');
    const args = ['new-session', '-d', '-s', sessionName, '-n', windowName, ...this.envArgs(server, options?.extraEnv)];
    if (options?.command) args.push(options.command);
    const result = await this.runTmuxCommand(server, args);
    await this.setPaneNumbering(server, sessionName, windowName);
    await this.setWindowStatusFormat(server, sessionName, windowName);
    if (result.code === 0) await this.restoreChangeHooks(server);
    return { result, windowName };
  }

  async createWindow(server: ServerConfig, sessionName: string, baseName?: string, options?: { exactName?: boolean; extraEnv?: Record<string, string> }): Promise<{ result: ExecResult; windowName: string }> {
    const windowName = options?.exactName && baseName ? baseName : generateWindowName(baseName || 'win');
    // `-t <session>:` (trailing colon) pins the target to the SESSION and lets
    // tmux pick the next free window index. A bare `-t <session>` is resolved
    // as a target-window first, and tmux matches window NAMES by prefix — so a
    // window named e.g. `azito-rc` inside session `azito` made `new-window -t
    // azito` try to create AT that window's index and fail with
    // "create window failed: index 1 in use" (observed on the server001 hub
    // when respawning a window while the RC hub ran in a window named azito-rc).
    const args = ['new-window', '-t', `${sessionName}:`, '-n', windowName, ...this.envArgs(server, options?.extraEnv)];
    const result = await this.runTmuxCommand(server, args);
    await this.setPaneNumbering(server, sessionName, windowName);
    await this.setWindowStatusFormat(server, sessionName, windowName);
    return { result, windowName };
  }

  /**
   * AZITO addresses the first pane as 1 (`<session>:<window>.1`, the pane of a terminal ref), while tmux numbers from 0
   * unless the person's configuration says otherwise: set on the window AZITO makes, not on the person's other windows.
   * After the window exists, so a failure is only said, not thrown (see `setWindowStatusFormat`).
   */
  private async setPaneNumbering(server: ServerConfig, sessionName: string, windowName: string): Promise<void> {
    const target = `${sessionName}:${windowName}`;
    await this.runTmuxCommand(server, ['set-window-option', '-t', target, 'pane-base-index', '1']).catch(() => {
      console.warn(`[tmux] Failed to set pane-base-index for ${target}`);
    });
  }

  /**
   * `set-hook -g` lives in the tmux server: a hub that started when there was none (a new machine, after a reboot) has
   * installed nothing, and `new-session` is what starts one. Local only: the hooks call this hub on its own machine.
   */
  private async restoreChangeHooks(server: ServerConfig): Promise<void> {
    if (server.type !== 'local') return;
    await this.installChangeHooks(server).catch(() => {
      // The reason may quote the command, whose hook carries the webhook token.
      console.warn(`[tmux] Failed to install change hooks on ${server.name}`);
    });
  }

  /**
   * Post-creation decoration only (the tmux status-bar window label), called
   * by both `createSession` and `createWindow` right after the window itself
   * is already up. Deliberately best-effort (Issue #28 Phase A last-round
   * fix): a failure here is a cosmetic status-bar miss, not a reason to fail
   * the whole `createWindow`/`createSession` call — the caller's window was
   * already created, and `WindowRotation.createRotatedWindow` treats any
   * rejection out of its `create` callback as "nothing was actually
   * created," revoking the just-issued task-token generation. Letting this
   * decoration failure propagate would misreport a real, live, untracked
   * pane as never having been created, leaving it holding a revoked token.
   * Failures are still surfaced via a warn log rather than swallowed
   * silently, so they remain visible for diagnosis.
   */
  private async setWindowStatusFormat(server: ServerConfig, sessionName: string, windowName: string): Promise<void> {
    const id = extractWindowId(windowName);
    if (!id) return;
    await this.runTmuxCommand(server, [
      'set-window-option', '-t', `${sessionName}:${windowName}`,
      'window-status-format', `#I:${windowName}`,
    ]).catch((err: unknown) => {
      console.warn(`[tmux] Failed to set window-status-format for ${sessionName}:${windowName}: ${err instanceof Error ? err.message : err}`);
    });
  }

  /**
   * display-message silently falls back to the session's active window when the
   * window part of the target doesn't match anything — reject such answers, or a
   * caller would mistake a nonexistent window for its session's active one.
   * A session-only target (no window part) is accepted: the active window is
   * then exactly what the caller addressed.
   */
  private matchesWindowSpec(target: string, windowIndex: number, windowName: string): boolean {
    const colonIdx = target.indexOf(':');
    const windowSpec = colonIdx === -1 ? '' : target.slice(colonIdx + 1);
    return !windowSpec || windowSpecMatches(windowSpec, windowIndex, windowName);
  }


  async getWindowActivity(server: ServerConfig, target: string): Promise<number | null> {
    try {
      const { stdout, code } = await this.runTmuxCommand(server, [
        'display-message', '-p', '-t', target, '#{window_activity}|#{window_index}|#{window_name}',
      ]);
      if (code !== 0) return null;
      const [activityStr, windowIndexStr, windowName] = stdout.trim().split('|');
      const activity = parseInt(activityStr, 10);
      const windowIndex = parseInt(windowIndexStr, 10);
      if (Number.isNaN(activity) || !windowName || Number.isNaN(windowIndex)) return null;
      if (!this.matchesWindowSpec(target, windowIndex, windowName)) return null;
      return activity;
    } catch {
      return null;
    }
  }

  /** Resolve a window target to its canonical identity. Returns null when the target doesn't exist. */
  async getWindowIdentity(server: ServerConfig, target: string): Promise<{ sessionName: string; windowIndex: number; windowName: string } | null> {
    try {
      const { stdout, code } = await this.runTmuxCommand(server, [
        'display-message', '-p', '-t', target, '#{session_name}|#{window_index}|#{window_name}',
      ]);
      if (code !== 0) return null;
      const [sessionName, windowIndexStr, windowName] = stdout.trim().split('|');
      const windowIndex = parseInt(windowIndexStr, 10);
      if (!sessionName || !windowName || Number.isNaN(windowIndex)) return null;
      if (!this.matchesWindowSpec(target, windowIndex, windowName)) return null;
      return { sessionName, windowIndex, windowName };
    } catch {
      return null;
    }
  }

  /**
   * Foreground command of the target pane (`#{pane_current_command}`, e.g.
   * "claude", "bash"). Returns null when the pane doesn't exist or tmux
   * errors — callers decide how to treat the unknown case.
   */
  async getPaneCurrentCommand(server: ServerConfig, target: string): Promise<string | null> {
    try {
      const { stdout, code } = await this.runTmuxCommand(server, [
        'display-message', '-p', '-t', target, '#{pane_current_command}',
      ]);
      if (code !== 0) return null;
      const command = stdout.trim();
      return command.length > 0 ? command : null;
    } catch {
      return null;
    }
  }

  /**
   * Target pane の OS プロセスID（`#{pane_pid}`）。WindowSessionResolver のプロセス実体検査
   * （agentDetected 判定レイヤー2）で、pane の子孫プロセスを辿る起点として使う。pane が存在しない/
   * tmux エラー時は null。
   */
  async getPanePid(server: ServerConfig, target: string): Promise<number | null> {
    try {
      const { stdout, code } = await this.runTmuxCommand(server, [
        'display-message', '-p', '-t', target, '#{pane_pid}',
      ]);
      if (code !== 0) return null;
      const pid = parseInt(stdout.trim(), 10);
      return Number.isNaN(pid) ? null : pid;
    } catch {
      return null;
    }
  }

  async listPaneIds(server: ServerConfig, windowTarget: string): Promise<Array<{ index: number; paneId: string }>> {
    const { stdout, code } = await this.runTmuxCommand(server, [
      'list-panes', '-t', windowTarget, '-F', '#{pane_index}|||#{pane_id}',
    ]);
    if (code !== 0) {
      throw new Error(`Failed to list pane IDs for target "${windowTarget}"`);
    }
    return stdout.trim().split('\n').filter(Boolean).map((line) => {
      const [idx, id] = line.split('|||');
      return { index: parseInt(idx, 10), paneId: id };
    });
  }

  /**
   * 全セッション・全ウィンドウのペインを列挙する（pane_current_path 込み）。
   * `_azito_` プレフィックスのリンクドセッション（ブラウザタブごとの一時セッション）は
   * 実ペインの重複表示になるため除外する。
   */
  async listAllPanes(server: ServerConfig): Promise<TmuxPaneInfo[]> {
    const format = [
      '#{pane_id}', '#{session_name}', '#{window_index}', '#{window_name}', '#{pane_index}', '#{pane_current_path}', '#{pane_current_command}',
    ].join('|||');

    try {
      const { stdout } = await this.runTmuxOrThrow(server, ['list-panes', '-a', '-F', format]);
      return stdout.trim().split('\n').filter(Boolean)
        .map((line) => {
          const [paneId, sessionName, windowIndex, windowName, paneIndex, currentPath, currentCommand] = line.split('|||');
          return {
            paneId,
            sessionName,
            windowIndex: parseInt(windowIndex, 10),
            windowName,
            paneIndex: parseInt(paneIndex, 10),
            currentPath,
            currentCommand,
          };
        })
        .filter((pane) => !pane.sessionName.startsWith('_azito_'));
    } catch (err: unknown) {
      const e = err as { message?: string; stderr?: string };
      const output = `${e.message ?? ''}\n${e.stderr ?? ''}`;
      if (output.includes('no server running') && !output.includes('no such socket file')) {
        return [];
      }
      throw err;
    }
  }

  /**
   * Whether tmux has the target. `false` only when that is certain (tmux does not know it, or no server is running);
   * rejects when tmux cannot be asked (unreachable agent, timeout, ...), so that no caller drops or re-creates a window
   * that may still be there. The exit code is looked at because an agent answers a failed tmux command instead of rejecting.
   */
  async checkPaneExists(server: ServerConfig, target: string): Promise<boolean> {
    try {
      await this.runTmuxOrThrow(server, ['list-panes', '-t', target]);
      return true;
    } catch (err) {
      const output = err instanceof Error ? err.message : '';
      if (/can't find|no such session/.test(output) || isTmuxNoServerRunning(output)) return false;
      throw err;
    }
  }

  /**
   * Like {@link checkPaneExists}, but distinguishes "confirmed gone" from
   * "couldn't verify" instead of collapsing both into `false` (Issue #28
   * third-party review finding — `azito auth doctor`'s drain check: a caller
   * that treats every failure as "pane gone" reports a clean/green result
   * for a server it in fact could never reach, e.g. an `agent` server that's
   * down, or a token mismatch). Mirrors `resolveKillOutcome`'s local-throws
   * vs agent-resolves-with-nonzero-code normalization (see its doc comment):
   * `LocalTransport.execTmux` rejects on ANY non-zero tmux exit, so a local
   * "pane not found" and a local "tmux binary missing" are both caught here
   * and must be told apart by message content, while `AgentTransport.execTmux`
   * only rejects on an HTTP-level failure (network unreachable, auth
   * rejected) and otherwise resolves with whatever `ExecResult` (including a
   * non-zero `code`) the remote agent's own tmux run produced.
   */
  async checkPaneLiveness(server: ServerConfig, target: string): Promise<{ alive: boolean; verified: boolean }> {
    let result: ExecResult;
    try {
      result = await this.runTmuxCommand(server, ['list-panes', '-t', target]);
    } catch (err) {
      result = { stdout: '', stderr: err instanceof Error ? err.message : String(err), code: 1 };
    }
    if (result.code === 0) return { alive: true, verified: true };
    const output = `${result.stderr || ''}${result.stdout || ''}`;
    // Same "confirmed absent" phrasing `resolveKillOutcome` matches — see its
    // doc comment for why each of these three strings means "definitely not
    // there" rather than "we couldn't tell."
    const confirmedAbsent =
      output.includes("can't find") ||
      output.includes('no such session') ||
      (output.includes('no server running') && !output.includes('no such socket file'));
    return { alive: false, verified: confirmedAbsent };
  }

  /**
   * `extraEnv` (Issue #28 review Critical finding): `tmux new-window -e` only
   * affects the FIRST pane of a newly-created window — every pane a
   * subsequent `split-window` adds to that window inherits the tmux
   * SESSION's environment instead (verified against tmux 3.4, same
   * inheritance behavior TaskPaneEnvironmentService.buildEnvForNewWindow's
   * denylist-override comment documents for `new-window` into an existing
   * session). A task-owned window with more than one pane therefore left
   * every pane after the first authenticating with whatever the session
   * happened to carry (the operator's own AZITO_UI_TOKEN in a pre-existing
   * session) instead of the task's scoped AZITO_TASK_TOKEN, and never
   * received the task token at all. `split-window -e` accepts the same
   * `-e KEY=VALUE` env override `new-window`/`new-session` do — supported
   * since tmux 3.0 (`new-window -e` and `split-window -e` were added
   * together in that release; this codebase targets tmux 3.4, see
   * AGENTS.md). Callers that (re)create panes for a task-owned window MUST
   * pass the same env `createRotatedWindow()` used for the window's first
   * pane so every pane in the window carries an identical, correctly-scoped
   * environment; every caller passes the env that
   * fits the window's kind (resolvePaneAddEnv), and on an isolated server the credential mask is laid over it last,
   * as for a new window.
   */
  async splitPane(server: ServerConfig, target: string, direction: 'h' | 'v', extraEnv?: Record<string, string>): Promise<ExecResult> {
    const flag = direction === 'h' ? '-h' : '-v';
    const args = ['split-window', flag, '-t', target];
    for (const [k, v] of Object.entries(this.splitEnv(server, extraEnv))) args.push('-e', `${k}=${v}`);
    return this.runTmuxCommand(server, args);
  }

  async killSession(server: ServerConfig, sessionName: string): Promise<ExecResult> {
    return this.runTmuxCommand(server, ['kill-session', '-t', sessionName]);
  }

  async killPane(server: ServerConfig, target: string): Promise<ExecResult> {
    return this.runTmuxCommand(server, ['kill-pane', '-t', target]);
  }

  /**
   * `sendKeys` は "Enter"/"C-c"/"Escape" 等の完全一致文字列を特殊キーとして解釈するため、
   * ユーザーが自由入力した本文（例: "C-c" という一行）をそのまま渡すと割り込み等の制御シーケンスに
   * 誤解釈されうる。任意テキストを送る場合は必ずこちらを使い、特殊キー判定を一切通さない。
   */
  async sendLiteralText(server: ServerConfig, target: string, text: string): Promise<void> {
    if (Buffer.byteLength(text, 'utf8') > 500) {
      await this.sendLongText(server, target, text);
    } else {
      await this.runTmuxOrThrow(server, ['send-keys', '-t', target, '-l', tmuxLiteralArg(text)]);
    }
  }

  /**
   * ペインが copy-mode（スクロールバック閲覧中）かどうかを判定する（Issue #69 T12）。copy-mode 中は
   * `send-keys -l` のリテラル入力がバッファへの選択操作として吸収され、対象アプリケーションに届かない
   * ため、送信前にこの判定を挟んで {@link cancelPaneMode} で解除する必要がある。tmux 側のエラー・
   * 対象ペイン不在時は「モード不明」として false を返し、呼び出し元は通常の送信を続行する
   * （in-mode 判定ができないことを理由に送信自体をブロックしない）。
   */
  async isPaneInMode(server: ServerConfig, target: string): Promise<boolean> {
    try {
      const { stdout, code } = await this.runTmuxCommand(server, [
        'display-message', '-p', '-t', target, '#{pane_in_mode}',
      ]);
      if (code !== 0) return false;
      return stdout.trim() === '1';
    } catch {
      return false;
    }
  }

  /**
   * copy-mode を解除する（`send-keys -X cancel`）。`-X` は copy-mode 中のペインにのみ有効なコマンド
   * ディスパッチのため、呼び出し元は必ず {@link isPaneInMode} で in-mode を確認してから呼ぶこと
   * （in-mode でないペインに送っても tmux 側は無害だが、意図を明確にするため呼び出し側で条件分岐する）。
   */
  async cancelPaneMode(server: ServerConfig, target: string): Promise<void> {
    await this.runTmuxOrThrow(server, ['send-keys', '-X', '-t', target, 'cancel']);
  }

  private async sendLongText(server: ServerConfig, target: string, text: string): Promise<void> {
    if (server.type === 'local') {
      const fs = await import('fs');
      const os = await import('os');
      const path = await import('path');
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-tmux-'));
      fs.chmodSync(tmpDir, 0o700);
      const tmpFile = path.join(tmpDir, 'buf');
      fs.writeFileSync(tmpFile, text, { mode: 0o600 });
      try {
        await this.runTmuxOrThrow(server, ['load-buffer', tmpFile]);
        await this.runTmuxOrThrow(server, ['paste-buffer', '-t', target, '-d']);
        await new Promise(resolve => setTimeout(resolve, 3000));
      } finally {
        try { fs.unlinkSync(tmpFile); } catch {}
        try { fs.rmdirSync(tmpDir); } catch {}
      }
    } else {
      const characters = Array.from(text);
      for (let i = 0; i < characters.length; i += 100) {
        const chunk = characters.slice(i, i + 100).join('');
        await this.runTmuxOrThrow(server, ['send-keys', '-t', target, '-l', tmuxLiteralArg(chunk)]);
      }
    }
  }

  async startPipePane(server: ServerConfig, target: string, outputPath: string): Promise<void> {
    const stripCmd = `stdbuf -o0 sed -u -e 's/\\x1b\\[[0-9;?]*[a-zA-Z]//g' -e 's/\\x1b][^\\x07]*\\x07//g' -e 's/\\x1b[()][0-9A-Z]//g' -e 's/\\x1b[<>=]//g' -e 's/\\x0f//g' -e 's/\\x0e//g' >> ${outputPath}`;
    await this.runTmuxOrThrow(server, ['pipe-pane', '-O', '-t', target, stripCmd]);
  }

  async stopPipePane(server: ServerConfig, target: string): Promise<void> {
    await this.runTmuxOrThrow(server, ['pipe-pane', '-t', target]);
  }

  async renameWindow(server: ServerConfig, target: string, newName: string): Promise<ExecResult> {
    return this.runTmuxCommand(server, ['rename-window', '-t', target, newName]);
  }

  async renamePane(server: ServerConfig, target: string, newTitle: string): Promise<ExecResult> {
    return this.runTmuxCommand(server, ['select-pane', '-t', target, '-T', newTitle]);
  }

  async renameSession(server: ServerConfig, oldName: string, newName: string): Promise<ExecResult> {
    return this.runTmuxCommand(server, ['rename-session', '-t', oldName, newName]);
  }

  async cleanupLinkedSessions(server: ServerConfig): Promise<number> {
    try {
      const { stdout } = await this.runTmuxCommand(server, [
        'list-sessions', '-F', '#{session_name} #{session_attached}',
      ]);
      const stale = stdout.trim().split('\n')
        .map((line) => { const [name, att] = line.split(' '); return { name, attached: att === '1' }; })
        .filter((s) => s.name.startsWith('_azito_') && !s.attached);

      for (const s of stale) {
        await this.runTmuxCommand(server, ['kill-session', '-t', s.name]).catch(() => {});
      }
      return stale.length;
    } catch {
      return 0;
    }
  }

  async zoomPane(server: ServerConfig, target: string): Promise<ExecResult> {
    const check = await this.runTmuxCommand(server, [
      'display-message', '-p', '-t', target, '#{window_zoomed_flag}',
    ]);
    if (check.stdout.trim() === '1') {
      // Already zoomed — unzoom first so we can zoom the requested pane
      await this.runTmuxCommand(server, ['resize-pane', '-Z', '-t', target]);
    }
    return this.runTmuxCommand(server, ['resize-pane', '-Z', '-t', target]);
  }

  async unzoomPane(server: ServerConfig, target: string): Promise<ExecResult> {
    const check = await this.runTmuxCommand(server, [
      'display-message', '-p', '-t', target, '#{window_zoomed_flag}',
    ]);
    if (check.stdout.trim() !== '1') return { stdout: '', stderr: '', code: 0 };
    return this.runTmuxCommand(server, ['resize-pane', '-Z', '-t', target]);
  }

  // ─── IMuxClient implementation ───

  async listWorkspaces(server: ServerConfig) { return this.listSessions(server); }
  async listWorkspacesStrict(server: ServerConfig) { return this.listSessionsForSecurityGate(server); }

  async prepareWorkspace(server: ServerConfig, name: string, extraEnv?: Record<string, string>): Promise<void> {
    const { result } = await this.createSession(server, name, { extraEnv });
    if (result.code !== 0) throw new Error(`Failed to create session: ${result.stderr}`);
  }

  async openWorkspace(server: ServerConfig, name: string, opts?: { command?: string; windowName?: string; exactName?: boolean; extraEnv?: Record<string, string>; program?: PaneProgram }) {
    if (opts?.program) throw new MuxOperationUnsupportedError('tmux', 'a window started as a program');
    const { result, windowName } = await this.createSession(server, name, opts);
    return { ref: { kind: 'tmux' as const, workspace: name, window: windowName }, result };
  }

  async openWindow(server: ServerConfig, workspace: string, baseName?: string, opts?: { exactName?: boolean; extraEnv?: Record<string, string>; program?: PaneProgram }) {
    if (opts?.program) throw new MuxOperationUnsupportedError('tmux', 'a window started as a program');
    const { result, windowName } = await this.createWindow(server, workspace, baseName, opts);
    return { ref: { kind: 'tmux' as const, workspace, window: windowName }, result };
  }

  async closeWindow(server: ServerConfig, ref: MuxRef): Promise<ExecResult> {
    return this.runTmuxCommand(server, ['kill-window', '-t', tmuxTargetFromMuxRef(ref)]);
  }
  async closeWorkspace(server: ServerConfig, workspace: string) { return this.killSession(server, workspace); }
  async renameWindowByRef(server: ServerConfig, ref: MuxRef, name: string) { return this.renameWindow(server, tmuxTargetFromMuxRef(ref), name); }
  async renameWorkspace(server: ServerConfig, from: string, to: string) { return this.renameSession(server, from, to); }
  async windowExists(server: ServerConfig, ref: MuxRef) { return this.checkPaneExists(server, tmuxTargetFromMuxRef(ref)); }
  async focusWindow(server: ServerConfig, ref: MuxRef) { return this.runTmuxCommand(server, ['select-window', '-t', tmuxTargetFromMuxRef(ref)]); }

  async resolveRef(server: ServerConfig, target: string): Promise<MuxRef | null> {
    const identity = await this.getWindowIdentity(server, target);
    if (!identity) return null;
    return { kind: 'tmux', workspace: identity.sessionName, window: identity.windowName };
  }

  async labelWindowPanes(_server: ServerConfig, _ref: MuxRef, _labels: PaneWindowLabels): Promise<void> {
    throw new MuxOperationUnsupportedError(this.kind, 'labelWindowPanes');
  }

  async resolvePane(server: ServerConfig, ref: MuxRef, ordinal: PaneOrdinal): Promise<PaneHandle> {
    const target = tmuxTargetFromMuxRef(ref);
    const { stdout, code } = await this.runTmuxCommand(server, ['list-panes', '-t', target, '-F', '#{pane_index}\t#{pane_id}']);
    if (code !== 0) throw new Error(`Failed to list panes for ${target}`);
    const entries = stdout.trim().split('\n').filter(Boolean)
      .map(line => { const [idx, id] = line.split('\t'); return { index: parseInt(idx, 10), paneId: id }; })
      .sort((a, b) => a.index - b.index);
    if (ordinal < 1 || ordinal > entries.length) throw new Error(`Pane ordinal ${ordinal} out of range (1..${entries.length}) for ${target}`);
    return asPaneHandle(entries[ordinal - 1].paneId);
  }

  async listPanesByRef(server: ServerConfig, ref: MuxRef) {
    const target = tmuxTargetFromMuxRef(ref);
    const { stdout, code } = await this.runTmuxCommand(server, ['list-panes', '-t', target, '-F', '#{pane_index}\t#{pane_id}\t#{pane_title}\t#{pane_current_command}\t#{pane_active}']);
    if (code !== 0) throw new Error(`Failed to list panes for ${target}`);
    const entries = stdout.trim().split('\n').filter(Boolean).map(line => {
      const [idx, id, title, command, active] = line.split('\t');
      return { index: parseInt(idx, 10), id, title: title || '', command: command || '', active: active === '1' };
    });
    entries.sort((a, b) => a.index - b.index);
    return entries.map((e, i) => ({
      ordinal: (i + 1) as PaneOrdinal, handle: asPaneHandle(e.id), title: e.title, command: e.command, active: e.active,
    }));
  }

  async refFromPaneHandle(server: ServerConfig, handle: PaneHandle): Promise<{ ref: MuxRef; ordinal: PaneOrdinal } | null> {
    const location = await this.locatePane(server, handle);
    return location.status === 'found' ? { ref: location.ref, ordinal: location.ordinal } : null;
  }

  async locatePane(server: ServerConfig, handle: PaneHandle): Promise<PaneLocation> {
    const format = ['#{pane_id}', '#{session_name}', '#{window_name}', '#{pane_index}', '#{?session_grouped,#{session_group},#{session_name}}'].join('\t');
    let result: ExecResult;
    try {
      result = await this.runTmuxCommand(server, ['list-panes', '-a', '-F', format]);
    } catch (err) {
      // LocalTransport rejects on a non-zero tmux exit: only "no tmux server" says the pane is not there.
      const e = err as { message?: string; stderr?: string };
      return isTmuxNoServerRunning(`${e.stderr ?? ''}${e.message ?? ''}`) ? { status: 'absent' } : { status: 'unknown' };
    }
    if (result.code !== 0) {
      // No tmux server means no panes; any other failure says nothing about the pane.
      return isTmuxNoServerRunning(`${result.stderr || ''}${result.stdout || ''}`) ? { status: 'absent' } : { status: 'unknown' };
    }

    const lines = result.stdout.trim().split('\n').filter(Boolean);
    const parsed = lines.map(line => {
      const [paneId, sessionName, windowName, paneIndex, resolvedSession] = line.split('\t');
      return { paneId, sessionName, windowName, paneIndex: parseInt(paneIndex, 10), resolvedSession };
    });

    const target = parsed.find(p => p.paneId === (handle as string));
    if (!target) return { status: 'absent' };
    const workspaces = [...new Set(parsed.filter(p => p.paneId === (handle as string)).flatMap(p => [p.sessionName, p.resolvedSession]))];

    const windowKey = `${target.resolvedSession}\t${target.windowName}`;
    const siblings = parsed
      .filter(p => `${p.resolvedSession}\t${p.windowName}` === windowKey)
      .sort((a, b) => a.paneIndex - b.paneIndex);
    const ordinal = siblings.findIndex(p => p.paneId === (handle as string)) + 1;

    return { status: 'found', ref: { kind: 'tmux', workspace: target.resolvedSession, window: target.windowName }, ordinal, workspaces };
  }

  async probePane(server: ServerConfig, handle: PaneHandle) { return this.checkPaneLiveness(server, handle as string); }

  async splitPaneByHandle(server: ServerConfig, handle: PaneHandle, dir: 'h' | 'v', env?: Record<string, string>): Promise<{ handle: PaneHandle; result: ExecResult }> {
    const flag = dir === 'h' ? '-h' : '-v';
    const args = ['split-window', flag, '-t', handle as string, '-P', '-F', '#{pane_id}'];
    for (const [k, v] of Object.entries(this.splitEnv(server, env))) args.push('-e', `${k}=${v}`);
    const result = await this.runTmuxCommand(server, args);
    return { handle: asPaneHandle(result.stdout.trim().split('\n')[0] || ''), result };
  }

  async openPaneInWindow(_server: ServerConfig, _ref: MuxRef, _opts?: { command?: string; extraEnv?: Record<string, string>; labels?: PaneWindowLabels }): Promise<PaneHandle> {
    throw new MuxOperationUnsupportedError('tmux', 'openPaneInWindow');
  }

  async closePane(server: ServerConfig, handle: PaneHandle) { return this.killPane(server, handle as string); }
  async captureScreen(server: ServerConfig, handle: PaneHandle, start?: number, end?: number): Promise<ExecResult> {
    const args = ['capture-pane', '-p', '-t', handle as string, '-e'];
    if (start != null) args.push('-S', String(start));
    if (end != null) args.push('-E', String(end));
    return this.runTmuxCommand(server, args);
  }
  async sendKeysToHandle(server: ServerConfig, handle: PaneHandle, keys: string[]): Promise<void> {
    const target = handle as string;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (SPECIAL_KEYS.has(key)) {
        await this.runTmuxOrThrow(server, ['send-keys', '-t', target, key]);
      } else if (Buffer.byteLength(key, 'utf8') > 500) {
        await this.sendLongText(server, target, key);
        if (keys[i + 1] === 'Enter') {
          await new Promise(resolve => setTimeout(resolve, 2000));
        }
      } else {
        await this.runTmuxOrThrow(server, ['send-keys', '-t', target, '-l', tmuxLiteralArg(key)]);
      }
    }
  }
  async sendTextToHandle(server: ServerConfig, handle: PaneHandle, text: string) { return this.sendLiteralText(server, handle as string, text); }
  async pasteTextToHandle(server: ServerConfig, handle: PaneHandle, text: string): Promise<void> {
    if (text.includes('\x1b')) throw new Error('Chat paste contains an escape character');
    const buffer = `azito-chat-${randomUUID()}`;
    try {
      await this.loadChatPasteBuffer(server, buffer, text);
      const pasted = await this.runTmuxCommand(server, ['paste-buffer', '-p', '-r', '-d', '-b', buffer, '-t', handle]);
      if (pasted.code !== 0) throw new Error('Unable to paste chat input');
    } catch (err) {
      await this.runTmuxCommand(server, ['delete-buffer', '-b', buffer]).catch(() => undefined);
      throw err;
    }
    await new Promise(resolve => setTimeout(resolve, 3000));
  }
  private async loadChatPasteBuffer(server: ServerConfig, buffer: string, text: string): Promise<void> {
    if (Buffer.byteLength(text, 'utf8') <= 500) {
      const result = await this.runTmuxCommand(server, ['set-buffer', '-b', buffer, '--', tmuxLiteralArg(text)]);
      if (result.code !== 0) throw new Error('Unable to prepare chat paste');
      return;
    }
    if (server.type === 'local') {
      const fs = await import('fs');
      const os = await import('os');
      const path = await import('path');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-tmux-'));
      const file = path.join(dir, 'buf');
      try {
        fs.writeFileSync(file, text, { mode: 0o600 });
        const result = await this.runTmuxCommand(server, ['load-buffer', '-b', buffer, file]);
        if (result.code !== 0) throw new Error('Unable to prepare chat paste');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      return;
    }
    const characters = Array.from(text);
    for (let i = 0; i < characters.length; i += 100) {
      const args = ['set-buffer', ...(i === 0 ? [] : ['-a']), '-b', buffer, '--', tmuxLiteralArg(characters.slice(i, i + 100).join(''))];
      const result = await this.runTmuxCommand(server, args);
      if (result.code !== 0) throw new Error('Unable to prepare chat paste');
    }
  }
  async panePidByHandle(server: ServerConfig, handle: PaneHandle) { return this.getPanePid(server, handle as string); }
  async paneCommandByHandle(server: ServerConfig, handle: PaneHandle) { return this.getPaneCurrentCommand(server, handle as string); }
  async startOutputStream(server: ServerConfig, handle: PaneHandle, outputPath: string) { return this.startPipePane(server, handle as string, outputPath); }
  async stopOutputStream(server: ServerConfig, handle: PaneHandle) { return this.stopPipePane(server, handle as string); }
  async zoomPaneByHandle(server: ServerConfig, handle: PaneHandle) { return this.zoomPane(server, handle as string); }
  async unzoomPaneByHandle(server: ServerConfig, handle: PaneHandle) { return this.unzoomPane(server, handle as string); }
  async isPaneInModeByHandle(server: ServerConfig, handle: PaneHandle) { return this.isPaneInMode(server, handle as string); }
  async cancelPaneModeByHandle(server: ServerConfig, handle: PaneHandle) { return this.cancelPaneMode(server, handle as string); }
  async setPaneTitle(server: ServerConfig, handle: PaneHandle, title: string) { return this.renamePane(server, handle as string, title); }
  async windowActivity(server: ServerConfig, ref: MuxRef) { return this.getWindowActivity(server, tmuxTargetFromMuxRef(ref)); }

  async captureLayout(server: ServerConfig, ref: MuxRef) {
    const target = tmuxTargetFromMuxRef(ref);
    const layoutResult = await this.runTmuxOrThrow(server, ['display-message', '-t', target, '-p', '#{window_layout}']);
    const paneResult = await this.runTmuxOrThrow(server, ['list-panes', '-t', target, '-F', '#{pane_index}\t#{pane_current_command}\t#{pane_current_path}\t#{pane_title}']);
    const entries = paneResult.stdout.trim().split('\n').filter(Boolean).map(line => {
      const [indexStr, command, path, title] = line.split('\t');
      return { index: parseInt(indexStr, 10), command: command || null, path: path || null, title: title || null };
    });
    entries.sort((a, b) => a.index - b.index);
    return {
      layout: layoutResult.stdout.trim(),
      panes: entries.map((e, i) => ({ index: e.index, ordinal: (i + 1) as PaneOrdinal, command: e.command, path: e.path, title: e.title })),
    };
  }

  async applyLayout(server: ServerConfig, ref: MuxRef, layout: string) {
    return this.runTmuxCommand(server, ['select-layout', '-t', tmuxTargetFromMuxRef(ref), layout]);
  }

  async measurePanePids(server: ServerConfig): Promise<Array<{ ref: MuxRef; pid: number }>> {
    let result: ExecResult;
    try { result = await this.runTmuxCommand(server, ['list-panes', '-a', '-F', '#{session_name}\t#{window_name}\t#{pane_pid}\t#{?session_grouped,#{session_group},#{session_name}}']); }
    catch { return []; }
    if (result.code !== 0) return [];
    const seen = new Map<string, { ref: MuxRef; pid: number }>();
    for (const line of result.stdout.trim().split('\n')) {
      if (!line) continue;
      const [_sessionName, windowName, pidStr, resolvedSession] = line.split('\t');
      const pid = parseInt(pidStr, 10);
      if (!Number.isFinite(pid) || resolvedSession.startsWith(LINKED_SESSION_PREFIX)) continue;
      const key = `${pid}`;
      if (!seen.has(key)) seen.set(key, { ref: { kind: 'tmux', workspace: resolvedSession, window: windowName }, pid });
    }
    return Array.from(seen.values());
  }

  async openTerminal(server: ServerConfig, ref: MuxRef, ordinal: PaneOrdinal, cols: number, rows: number, opts?: import('../servers/transport/ServerTransport').OpenTerminalOpts): Promise<ITerminalStream> {
    return this.transportFactory.getTransport(server).openTerminal(ref, ordinal, cols, rows, opts);
  }

  async installChangeHooks(server: ServerConfig): Promise<void> {
    const transport = this.transportFactory.getTransport(server);
    const port = new URL(this.localUrl).port;
    const base = `http://localhost:${port}/api/hooks/tmux`;
    const token = this.webhookToken;
    for (const event of HOOK_EVENTS) {
      const hookValue = buildHookValue(base, event, { token, serverName: server.name });
      await transport.execMux({ kind: 'tmux', args: buildHookSetArgs(event, hookValue) });
    }
  }

  async uninstallChangeHooks(server: ServerConfig): Promise<void> {
    const transport = this.transportFactory.getTransport(server);
    for (const event of HOOK_EVENTS) {
      await transport.execMux({ kind: 'tmux', args: buildHookUnsetArgs(event) });
    }
  }
}
