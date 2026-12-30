import type { SqliteDatabase } from '../../shared/db/Database';
import { canMessage, harnessOf, wakePathOf, type AgentHarness, type WakePath } from '../../shared/terminalMessaging';
import type { SessionOwner } from '../sessions/Session';
import type { WindowType } from '../windows/Window';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';

export type PeerKind = 'chat' | 'terminal';

/** A conversation that has a W-number: a chat, or a terminal window that has none of its own yet. */
export interface SessionTarget {
  kind: 'session';
  id: number;
  number: number;
  title: string | null;
  archivedAt: string | null;
  projectId: number;
  project: string;
  serverName: string;
  owner: SessionOwner;
  harnessSessionId: string;
  cliSessionId: string | null;
  configDir: string | null;
  cliConfigDir: string | null;
  windowId: number | null;
  enabled: boolean;
  /** Whether the chat is set to ask before it acts. */
  asksPermission: boolean;
  /** How a terminal notice reaches this chat opened in the CLI; null when it cannot (Claude Code on the hub's Linux machine only). */
  wakePath: WakePath | null;
}

export interface WindowTarget {
  kind: 'window';
  id: number;
  number: number;
  label: string | null;
  project: string;
  serverName: string;
  windowType: WindowType;
  workerType: string | null;
  /** `claude_config_dir`; null when the window uses the default folder. */
  configDir: string | null;
  agentSessionId: string | null;
  enabled: boolean;
  /** How a terminal notice reaches this window without typing into its pane; null when it cannot. */
  wakePath: WakePath | null;
  /** Whether this window can take part in messaging at all (an agent window on the hub's own Linux machine, not a task window). */
  canMessage: boolean;
}

export type ConversationTarget = SessionTarget | WindowTarget;

export interface EnabledPeerRow {
  kind: PeerKind;
  /** Set for `chat` peers. */
  sessionId: number | null;
  /** Set for `terminal` peers. */
  windowId: number | null;
  number: number;
  title: string | null;
  project: string;
  harness: AgentHarness;
  /** Whether a notice reaches this peer by itself; false for a window with no wake path (it reads its inbox). */
  wakes: boolean;
}

interface SessionRow {
  id: number;
  number: number | null;
  title: string | null;
  archived_at: string | null;
  project_id: number;
  project: string;
  server_name: string;
  owner: SessionOwner;
  harness_session_id: string;
  cli_session_id: string | null;
  config_dir: string | null;
  cli_config_dir: string | null;
  window_id: number | null;
  messaging_enabled: number;
  permission_mode: string;
  server_type: string;
}

interface WindowRow {
  id: number;
  label: string | null;
  project: string;
  server_name: string;
  window_type: WindowType;
  worker_type: string | null;
  claude_config_dir: string | null;
  agent_session_id: string | null;
  messaging_enabled: number;
  owner_type: string;
  server_type: string | null;
}

interface EnabledWindowRow {
  id: number;
  title: string | null;
  project: string;
  worker_type: string | null;
  owner_type: string;
  server_type: string | null;
}

interface EnabledSessionRow {
  id: number;
  number: number;
  title: string | null;
  project: string;
  window_id: number | null;
  server_type: string | null;
}

const SESSION_SELECT = `
  SELECT s.id, s.number, s.title, s.archived_at, s.project_id, COALESCE(p.name, '') AS project,
         s.server_name, s.owner, s.harness_session_id, s.cli_session_id, s.config_dir, s.cli_config_dir,
         s.window_id, s.messaging_enabled, s.permission_mode, COALESCE(srv.type, '') AS server_type
  FROM sessions s LEFT JOIN projects p ON p.id = s.project_id
  LEFT JOIN servers srv ON srv.name = s.server_name
`;

const WINDOW_SELECT = `
  SELECT w.id, w.label, COALESCE(p.name, '') AS project, w.server_name, w.window_type, w.worker_type,
         w.claude_config_dir, w.agent_session_id, w.messaging_enabled, w.owner_type, COALESCE(srv.type, '') AS server_type
  FROM windows w
  LEFT JOIN projects p ON p.id = w.project_id
  LEFT JOIN servers srv ON srv.name = w.server_name
`;

/** Whether a window's number names this chat only because its conversation was taken from there. */
export function isOnlyForwarded(target: ConversationTarget, windowId: number): boolean {
  return target.kind === 'session' && target.number !== windowId && target.windowId !== windowId;
}

/** Turns W-numbers into the conversations they name. The numbers come from one sequence shared by chats and windows. */
export class Conversations {
  /** `platform`: the hub's OS, for deciding whether a terminal window can be delivered to. */
  constructor(
    private readonly db: SqliteDatabase,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly windowRepo: Pick<SqliteWindowRepository, 'update'> = new SqliteWindowRepository(db),
  ) {}

  /**
   * The conversation a number names: a chat first, then the chat that took a window's conversation (the first one open in
   * it, closed or not: a later move from the same window does not take its number), then a CLI window (its chat), then a
   * terminal window.
   */
  resolveNumber(number: number): ConversationTarget | null {
    const byNumber = this.session('WHERE s.number = ?', [number]);
    if (byNumber) return byNumber;
    const moved = this.session('WHERE s.id = (SELECT MIN(session_id) FROM session_windows WHERE window_id = ?)', [number]);
    return moved ?? this.session('WHERE s.window_id = ?', [number]) ?? this.resolveWindow(number);
  }

  /** The conversation of what is in the window itself: a chat bound to it, else what its number names. */
  atWindow(windowId: number): ConversationTarget | null {
    return this.session('WHERE s.window_id = ?', [windowId]) ?? this.resolveNumber(windowId);
  }

  resolveSession(sessionId: number): SessionTarget | null {
    return this.session('WHERE s.id = ?', [sessionId]);
  }

  /** The window row itself, not mapped to the chat it holds. */
  resolveWindow(windowId: number): WindowTarget | null {
    const row = this.db.prepare(`${WINDOW_SELECT} WHERE w.id = ?`).get(windowId) as WindowRow | undefined;
    return row ? this.windowTarget(row) : null;
  }

  /** Whether the conversation takes part in messaging now. */
  isEnabled(target: ConversationTarget): boolean {
    if (target.kind === 'window') {
      const row = this.db.prepare('SELECT messaging_enabled AS enabled FROM windows WHERE id = ?').get(target.id) as { enabled: number } | undefined;
      return row?.enabled === 1;
    }
    const row = this.db.prepare('SELECT messaging_enabled AS enabled FROM sessions WHERE id = ?').get(target.id) as { enabled: number } | undefined;
    return row?.enabled === 1;
  }

  setEnabled(target: ConversationTarget, enabled: boolean): void {
    if (target.kind === 'window') {
      this.db.prepare('UPDATE windows SET messaging_enabled = ? WHERE id = ?').run(enabled ? 1 : 0, target.id);
      return;
    }
    this.db.prepare('UPDATE sessions SET messaging_enabled = ? WHERE id = ?').run(enabled ? 1 : 0, target.id);
  }

  /**
   * The conversations that accept messages now, other than `exclude`: every enabled chat (a chat opened in the CLI is
   * listed once, as a chat) and every enabled terminal window that can be delivered to. A window whose number names a
   * chat is not listed as a terminal window.
   */
  enabledPeers(exclude?: ConversationTarget | null): EnabledPeerRow[] {
    const excludeSession = exclude?.kind === 'session' ? exclude.id : null;
    const excludeWindow = exclude?.kind === 'window' ? exclude.id : null;
    const sessions = this.db.prepare(`
      SELECT s.id, s.number, s.title, COALESCE(p.name, '') AS project, s.window_id, COALESCE(srv.type, '') AS server_type
      FROM sessions s LEFT JOIN projects p ON p.id = s.project_id
      LEFT JOIN servers srv ON srv.name = s.server_name
      WHERE s.messaging_enabled = 1 AND s.archived_at IS NULL AND s.for_step = 0 ${excludeSession !== null ? 'AND s.id != ?' : ''}
      ORDER BY s.number
    `).all(...(excludeSession !== null ? [excludeSession] : [])) as EnabledSessionRow[];
    const windows = this.db.prepare(`
      SELECT w.id, w.label AS title, COALESCE(p.name, '') AS project, w.worker_type, w.owner_type, COALESCE(srv.type, '') AS server_type
      FROM windows w
      LEFT JOIN projects p ON p.id = w.project_id
      LEFT JOIN servers srv ON srv.name = w.server_name
      WHERE w.messaging_enabled = 1
        AND w.owner_type != 'task'
        AND NOT EXISTS (SELECT 1 FROM sessions cs WHERE cs.window_id = w.id)
        AND NOT EXISTS (SELECT 1 FROM session_windows sw WHERE sw.window_id = w.id)
        ${excludeWindow !== null ? 'AND w.id != ?' : ''}
      ORDER BY w.id
    `).all(...(excludeWindow !== null ? [excludeWindow] : [])) as EnabledWindowRow[];
    return [
      ...sessions.map((row): EnabledPeerRow => ({
        kind: 'chat', sessionId: row.id, windowId: null, number: row.number, title: row.title, project: row.project,
        harness: 'claude',
        wakes: row.window_id === null || wakePathOf({ platform: this.platform, serverType: row.server_type, workerType: 'claude', ownerType: null }) !== null,
      })),
      ...windows.flatMap((row): EnabledPeerRow[] => {
        const target = {
          platform: this.platform, serverType: row.server_type, workerType: row.worker_type, ownerType: row.owner_type,
        };
        const harness = harnessOf(row.worker_type);
        if (harness === null || !canMessage(target)) return [];
        return [{
          kind: 'terminal', sessionId: null, windowId: row.id, number: row.id, title: row.title, project: row.project,
          harness, wakes: wakePathOf(target) !== null,
        }];
      }),
    ];
  }

  /**
   * Records the conversation a window is actually running (Codex after `/new` or `/resume`, when the conversation's
   * open rollout differs). Uses the window repository so the saved pane layout's first pane is aligned too, and
   * reopening the window resumes the new conversation instead of the old one.
   */
  setWindowAgentSessionId(windowId: number, agentSessionId: string): void {
    this.windowRepo.update(windowId, { agentSessionId });
  }

  /**
   * The same for a chat's conversation. The windows it has been open in are its own: one left open after a move still
   * records it.
   */
  hasForeignWindowWithAgentSession(agentSessionId: string, sessionId: number): boolean {
    return this.db.prepare(
      'SELECT 1 FROM windows WHERE agent_session_id = ? AND id NOT IN (SELECT window_id FROM session_windows WHERE session_id = ?) LIMIT 1',
    ).get(agentSessionId, sessionId) !== undefined;
  }

  /** Whether another window row claims the same agent conversation (a duplicate record makes the target ambiguous). */
  hasOtherWindowWithAgentSession(agentSessionId: string, excludingWindowId: number): boolean {
    return this.db.prepare('SELECT 1 FROM windows WHERE agent_session_id = ? AND id != ? LIMIT 1').get(agentSessionId, excludingWindowId) !== undefined;
  }

  private session(where: string, params: unknown[]): SessionTarget | null {
    const row = this.db.prepare(`${SESSION_SELECT} ${where}`).get(...params) as SessionRow | undefined;
    if (!row || row.number == null) return null;
    return {
      kind: 'session', id: row.id, number: row.number, title: row.title, archivedAt: row.archived_at,
      projectId: row.project_id, project: row.project, serverName: row.server_name, owner: row.owner,
      harnessSessionId: row.harness_session_id, cliSessionId: row.cli_session_id,
      configDir: row.config_dir, cliConfigDir: row.cli_config_dir, windowId: row.window_id,
      enabled: row.messaging_enabled === 1,
      asksPermission: row.permission_mode !== 'bypassPermissions',
      wakePath: wakePathOf({ platform: this.platform, serverType: row.server_type, workerType: 'claude', ownerType: null }),
    };
  }

  private windowTarget(row: WindowRow): WindowTarget {
    return {
      kind: 'window', id: row.id, number: row.id, label: row.label, project: row.project, serverName: row.server_name,
      windowType: row.window_type, workerType: row.worker_type, configDir: row.claude_config_dir,
      agentSessionId: row.agent_session_id, enabled: row.messaging_enabled === 1,
      wakePath: wakePathOf({
        platform: this.platform, serverType: row.server_type, workerType: row.worker_type, ownerType: row.owner_type,
      }),
      canMessage: canMessage({
        platform: this.platform, serverType: row.server_type, workerType: row.worker_type, ownerType: row.owner_type,
      }),
    };
  }
}
