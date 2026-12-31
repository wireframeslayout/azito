import { conversationKey } from './startMode';
import { moveLedgerNumber } from '../../shared/db/conversationNumber';
import type { SqliteDatabase } from '../../shared/db/Database';
import { takeWindowNumber } from '../../shared/db/windowNumber';
import type { Effort, ForkSource, LastResult, PermissionMode, Session, SessionOwner, TitleSource, WindowState } from './Session';

export type SessionPlace = Pick<Session, 'id' | 'taskId' | 'archivedAt'>;

export interface NewSession {
  taskId: number | null;
  projectId: number;
  serverName: string;
  harness: string;
  harnessSessionId: string;
  cwd: string;
  configDir: string | null;
  model: string | null;
  effort: Effort | null;
  permissionMode: PermissionMode;
  /** For a workflow step, under this name. */
  step?: { title: string; writes: boolean };
  /** The sender's ID of the request and what it asked for. */
  createRequest?: { id: string; asked: string };
}

export interface NewFork {
  forkedFromSessionId: number;
  requestId: string;
  source: Omit<ForkSource, 'target' | 'verified' | 'requestedTitle'>;
  /** The name chosen for it; null: the first message names it. */
  title: string | null;
  schedulesUnknown: boolean;
}

export interface SessionSettings {
  title: string | null;
  model: string | null;
  effort: Effort | null;
  permissionMode: PermissionMode;
}

interface SessionRow {
  id: number;
  number: number | null;
  task_id: number | null;
  project_id: number;
  server_name: string;
  harness: string;
  harness_session_id: string;
  cwd: string;
  config_dir: string | null;
  model: string | null;
  effort: Effort | null;
  permission_mode: PermissionMode;
  owner: SessionOwner;
  generation: number;
  runner_instance: number;
  window_id: number | null;
  cli_session_id: string | null;
  cli_config_dir: string | null;
  cli_window: string | null;
  cli_opened: number;
  cli_record_offset: number | null;
  cli_record_conversation: string | null;
  schedules_unknown: number;
  switching: string | null;
  seen_conversations: string | null;
  title: string | null;
  title_source: TitleSource | null;
  problem: Session['problem'];
  forked_from_session_id: number | null;
  fork_source: string | null;
  messaging_enabled: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  for_step: number;
  no_file_tools: number;
  schedules_left: number;
  last_result: string | null;
}

/** The place is in one conversation's record: of another one (`/clear` under an earlier version), nothing was read. */
function cliRecordOffsetOf(row: SessionRow): number | null {
  if (row.cli_record_offset === null) return null;
  return row.cli_record_conversation === conversationKey(row.harness_session_id, row.config_dir) ? row.cli_record_offset : 0;
}

function toSession(row: SessionRow): Session {
  if (row.number == null) throw new Error(`Session ${row.id} has no number`);
  return {
    id: row.id, number: row.number, forStep: row.for_step === 1, noFileTools: row.no_file_tools === 1, schedulesLeft: row.schedules_left === 1, lastResult: row.last_result ? (JSON.parse(row.last_result) as LastResult) : null, taskId: row.task_id, projectId: row.project_id, serverName: row.server_name, harness: row.harness,
    harnessSessionId: row.harness_session_id, cwd: row.cwd, configDir: row.config_dir, model: row.model, effort: row.effort,
    permissionMode: row.permission_mode, owner: row.owner, generation: row.generation, runnerInstance: row.runner_instance,
    windowId: row.window_id, cliSessionId: row.cli_session_id, cliConfigDir: row.cli_config_dir, cliWindow: row.cli_window, cliOpened: row.cli_opened === 1, cliRecordOffset: cliRecordOffsetOf(row), schedulesUnknown: row.schedules_unknown === 1, windowState: row.switching as WindowState, seenConversations: row.seen_conversations ? (JSON.parse(row.seen_conversations) as string[]) : [],
    title: row.title, titleSource: row.title_source, problem: row.problem, forkedFromSessionId: row.forked_from_session_id, forkSource: row.fork_source ? (JSON.parse(row.fork_source) as ForkSource) : null, messagingEnabled: row.messaging_enabled === 1, createdAt: row.created_at, updatedAt: row.updated_at, archivedAt: row.archived_at,
  };
}

/**
 * What finding a conversation's processes takes. Readable from a row an older version wrote, which has no number yet
 * (`azito rollback` reads the database without completing it).
 */
export type SessionIdentity = Pick<Session, 'id' | 'serverName' | 'harness' | 'harnessSessionId' | 'cliSessionId' | 'runnerInstance'>;

const IDENTITY_COLUMNS = `id, server_name AS serverName, harness, harness_session_id AS harnessSessionId,
  cli_session_id AS cliSessionId, runner_instance AS runnerInstance`;

/** The turn of ownership a new row is in (the column's default). */
export const FIRST_GENERATION = 1;

export class SqliteSessionRepository {
  constructor(private readonly db: SqliteDatabase) {}

  create(data: NewSession): Session {
    return this.db.transaction(() => {
      const number = takeWindowNumber(this.db);
      const result = this.db.prepare(`
        INSERT INTO sessions (number, task_id, project_id, server_name, harness, harness_session_id, cwd, config_dir, model, effort, permission_mode, for_step, no_file_tools, title, create_request_id, create_request)
        VALUES (@number, @taskId, @projectId, @serverName, @harness, @harnessSessionId, @cwd, @configDir, @model, @effort, @permissionMode, @forStep, @noFileTools, @title, @requestId, @request)
      `).run({
        number, taskId: data.taskId, projectId: data.projectId, serverName: data.serverName, harness: data.harness,
        harnessSessionId: data.harnessSessionId, cwd: data.cwd, configDir: data.configDir,
        model: data.model, effort: data.effort, permissionMode: data.permissionMode,
        forStep: data.step ? 1 : 0, noFileTools: data.step && !data.step.writes ? 1 : 0, title: data.step?.title ?? null,
        requestId: data.createRequest?.id ?? null, request: data.createRequest?.asked ?? null,
      });
      return this.find(Number(result.lastInsertRowid))!;
    })();
  }

  /** The conversation this request made, and what it asked for. */
  findByCreateRequest(requestId: string): { session: Session; asked: string } | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE create_request_id = ?').get(requestId) as
      (SessionRow & { create_request: string }) | undefined;
    return row ? { session: toSession(row), asked: row.create_request } : null;
  }

  /**
   * A conversation a terminal window has, written down as open in the CLI there. Null when a row has that conversation
   * already: looked at in the same transaction. The window's messaging goes with the first conversation taken from it:
   * the setting (the window's is turned off), and what was written to and from its number.
   */
  createInCli(data: NewSession, cli: { windowId: number; configDir: string; title: string | null }): Session | null {
    return this.db.transaction(() => {
      if (this.findByConversation(data.serverName, data.harnessSessionId)) return null;
      const { id, number } = this.create(data);
      this.setWindow(id, cli.windowId);
      if (this.forwardedWindowsOf(id).includes(cli.windowId)) {
        this.db.prepare('UPDATE sessions SET messaging_enabled = (SELECT messaging_enabled FROM windows WHERE id = ?) WHERE id = ?').run(cli.windowId, id);
        this.db.prepare('UPDATE windows SET messaging_enabled = 0 WHERE id = ?').run(cli.windowId);
        moveLedgerNumber(this.db, cli.windowId, number);
      }
      // Nothing of the record was seen by a chat: all of it is read for what it scheduled when it is taken.
      this.db.prepare("UPDATE sessions SET owner = 'cli', cli_record_offset = 0, cli_session_id = ?, cli_config_dir = ?, title = ?, title_source = ? WHERE id = ?")
        .run(data.harnessSessionId, cli.configDir, cli.title, cli.title === null ? null : 'user', id);
      this.markSeen(id);
      return this.find(id)!;
    })();
  }

  /** The row that has or had this conversation on the server, or whose CLI is in it; archived ones too. */
  findByConversation(serverName: string, harnessSessionId: string): Session | null {
    const row = this.db.prepare(`
      SELECT * FROM sessions WHERE server_name = @server AND (harness_session_id = @id OR cli_session_id = @id
        OR id IN (SELECT session_id FROM session_conversations WHERE harness_session_id = @id))
      ORDER BY archived_at IS NOT NULL, id LIMIT 1
    `).get({ server: serverName, id: harnessSessionId }) as SessionRow | undefined;
    return row ? toSession(row) : null;
  }

  /** Takes back a row made for a move that was refused before anything was ended, and what `createInCli` moved to it. */
  remove(id: number): void {
    this.db.transaction(() => {
      const [windowId] = this.windowsOf(id);
      // Its number is new: everything under it was the window's. Nothing was moved where the window's number is another chat's.
      if (this.forwardedWindowsOf(id).includes(windowId)) {
        this.db.prepare('UPDATE windows SET messaging_enabled = (SELECT messaging_enabled FROM sessions WHERE id = ?) WHERE id = ?').run(id, windowId);
        moveLedgerNumber(this.db, this.find(id)!.number, windowId);
      }
      this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    })();
  }

  /** A conversation that starts as a copy of another one up to a reply. */
  createFork(data: NewSession, fork: NewFork): Session {
    return this.db.transaction(() => {
      const { id } = this.create(data);
      const source: ForkSource = { ...fork.source, requestedTitle: fork.title, target: data.harnessSessionId, verified: false };
      this.db.prepare(`
        UPDATE sessions SET forked_from_session_id = ?, fork_source = ?, fork_request_id = ?, title = ?, title_source = ?,
          schedules_unknown = ?
        WHERE id = ?
      `).run(fork.forkedFromSessionId, JSON.stringify(source), fork.requestId, fork.title, fork.title === null ? null : 'user', Number(fork.schedulesUnknown), id);
      return this.find(id)!;
    })();
  }

  findByForkRequest(requestId: string): Session | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE fork_request_id = ?').get(requestId) as SessionRow | undefined;
    return row ? toSession(row) : null;
  }

  /** The conversations forked from this one, oldest first. */
  forksOf(id: number): Session[] {
    return (this.db.prepare('SELECT * FROM sessions WHERE forked_from_session_id = ? ORDER BY id').all(id) as SessionRow[]).map(toSession);
  }

  markForkVerified(id: number): void {
    this.db.prepare("UPDATE sessions SET fork_source = json_set(fork_source, '$.verified', json('true')) WHERE id = ? AND fork_source IS NOT NULL").run(id);
  }

  /** Nothing of the source is in the fork: it goes on as it is. */
  markForkNotCarried(id: number): void {
    this.db.prepare("UPDATE sessions SET fork_source = json_set(fork_source, '$.verified', json('true'), '$.notCarried', json('true')) WHERE id = ? AND fork_source IS NOT NULL").run(id);
  }

  find(id: number): Session | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRow | undefined;
    return row ? toSession(row) : null;
  }

  /** Where each of these conversations is, in one query; one that is not there is left out. */
  placesOf(ids: number[]): Map<number, SessionPlace> {
    const rows = this.db.prepare('SELECT id, task_id, archived_at FROM sessions WHERE id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(ids)) as Array<{ id: number; task_id: number | null; archived_at: string | null }>;
    return new Map(rows.map((row) => [row.id, { id: row.id, taskId: row.task_id, archivedAt: row.archived_at }]));
  }

  list(filter: { projectId?: number; archived: boolean }): Session[] {
    const rows = this.db.prepare(`
      SELECT * FROM sessions
      WHERE (archived_at IS NOT NULL) = @archived AND (@projectId IS NULL OR project_id = @projectId)
      ORDER BY updated_at DESC, id DESC
    `).all({ archived: filter.archived ? 1 : 0, projectId: filter.projectId ?? null }) as SessionRow[];
    return rows.map(toSession);
  }

  update(id: number, settings: SessionSettings): void {
    // Only a name the user changed is theirs; a settings save that sends back the same name leaves the source alone.
    this.db.prepare(`
      UPDATE sessions SET
        title = @title,
        title_source = CASE
          WHEN @title IS title THEN title_source
          WHEN @title IS NULL OR @title = '' THEN NULL
          ELSE 'user'
        END,
        model = @model, effort = @effort, permission_mode = @permissionMode, updated_at = datetime('now')
      WHERE id = @id
    `).run({ id, ...settings });
  }

  /** Hands the conversation over: a new generation, and nothing of the last one's window. `cliWindow`: the one to be made. */
  setOwner(id: number, owner: 'chat' | 'cli', cliWindow: string | null): void {
    this.db.prepare(`
      UPDATE sessions SET switching = NULL, owner = ?, generation = generation + 1, window_id = NULL, cli_window = ?, cli_opened = 0,
        cli_session_id = NULL, cli_config_dir = NULL, updated_at = datetime('now')
      WHERE id = ?
    `).run(owner, cliWindow, id);
  }

  /** `conversation`: whose record `offset` is a place in. */
  setCliRecordOffset(id: number, offset: number | null, conversation: Pick<Session, 'harnessSessionId' | 'configDir'>): void {
    this.db.prepare('UPDATE sessions SET cli_record_offset = ?, cli_record_conversation = ? WHERE id = ?')
      .run(offset, conversationKey(conversation.harnessSessionId, conversation.configDir), id);
  }

  setSchedulesUnknown(id: number, unknown: boolean): void {
    this.db.prepare('UPDATE sessions SET schedules_unknown = ? WHERE id = ?').run(Number(unknown), id);
  }

  /** Kept in the column `switching`. */
  setWindowState(id: number, switching: WindowState): void {
    this.db.prepare('UPDATE sessions SET switching = ? WHERE id = ?').run(switching, id);
  }

  /** Whether a conversation is open in the CLI of this window. */
  isCliWindow(windowId: number): boolean {
    return this.db.prepare("SELECT 1 FROM sessions WHERE window_id = ? AND owner = 'cli'").get(windowId) !== undefined;
  }

  /** Whether a conversation is open, or being opened, in a CLI window of this server. */
  hasCliConversation(serverName: string): boolean {
    return this.db.prepare("SELECT 1 FROM sessions WHERE server_name = ? AND owner = 'cli'").get(serverName) !== undefined;
  }

  setWindow(id: number, windowId: number): void {
    this.db.transaction(() => {
      // A window that was given another conversation before is this one's now.
      this.db.prepare('UPDATE sessions SET window_id = NULL WHERE window_id = ?').run(windowId);
      this.db.prepare('UPDATE sessions SET window_id = ?, cli_opened = 1 WHERE id = ?').run(windowId, id);
      this.db.prepare('INSERT OR IGNORE INTO session_windows (session_id, window_id) VALUES (?, ?)').run(id, windowId);
    })();
  }

  /** Every window the conversation has been open in, closed ones too. */
  windowsOf(id: number): number[] {
    return (this.db.prepare('SELECT window_id AS windowId FROM session_windows WHERE session_id = ? ORDER BY window_id').all(id) as { windowId: number }[])
      .map((row) => row.windowId);
  }

  /** The window numbers that now name this conversation: of the windows it was the first chat open in. */
  forwardedWindowsOf(id: number): number[] {
    return (this.db.prepare(`
      SELECT window_id AS windowId FROM session_windows w WHERE session_id = ?
        AND NOT EXISTS (SELECT 1 FROM session_windows e WHERE e.window_id = w.window_id AND e.session_id < w.session_id)
      ORDER BY window_id
    `).all(id) as { windowId: number }[]).map((row) => row.windowId);
  }

  /** The windows this conversation was the last chat to be open in: what is written in their chats was written to it. */
  leftWindowsOf(id: number): number[] {
    return (this.db.prepare(`
      SELECT window_id AS windowId FROM session_windows w WHERE session_id = ?
        AND NOT EXISTS (SELECT 1 FROM session_windows e WHERE e.window_id = w.window_id AND e.session_id > w.session_id)
      ORDER BY window_id
    `).all(id) as { windowId: number }[]).map((row) => row.windowId);
  }

  /** Every conversation that has been open in the window. */
  sessionsOfWindow(windowId: number): number[] {
    return (this.db.prepare('SELECT session_id AS sessionId FROM session_windows WHERE window_id = ? ORDER BY session_id').all(windowId) as { sessionId: number }[])
      .map((row) => row.sessionId);
  }

  /** Every conversation that is not archived, with every ID it has had or its CLI is in. */
  held(): { session: Session; ids: string[] }[] {
    return this.list({ archived: false }).map((session) => ({
      session,
      ids: [...this.conversationIds(session.id), ...(session.cliSessionId ? [session.cliSessionId] : [])],
    }));
  }

  /** Every ID any conversation of this server has or had, archived ones too. */
  knownConversationIds(serverName: string): string[] {
    return (this.db.prepare(`
      SELECT harness_session_id AS id FROM sessions WHERE server_name = @server
      UNION SELECT cli_session_id FROM sessions WHERE server_name = @server AND cli_session_id IS NOT NULL
      UNION SELECT c.harness_session_id FROM session_conversations c JOIN sessions s ON s.id = c.session_id WHERE s.server_name = @server
    `).all({ server: serverName }) as { id: string }[]).map((row) => row.id);
  }

  /** The folder of what a CLI is in is what makes it known: without it, going back and starting again ask. */
  doubtCli(serverName: string): void {
    this.db.prepare("UPDATE sessions SET cli_config_dir = NULL WHERE server_name = ? AND owner = 'cli'").run(serverName);
  }

  /** Names a conversation that has no name; one a person gave stays. */
  nameIfUnnamed(id: number, title: string): void {
    this.db.prepare("UPDATE sessions SET title = ?, title_source = 'first_message' WHERE id = ? AND title IS NULL").run(title, id);
  }

  /** Replaces only a name AZITO made from the first message: never one the user gave, however late the title comes. */
  nameByTitle(id: number, title: string): boolean {
    return this.db.prepare("UPDATE sessions SET title = ?, title_source = 'generated' WHERE id = ? AND title_source = 'first_message'").run(title, id).changes > 0;
  }

  touch(id: number): void {
    this.db.prepare("UPDATE sessions SET updated_at = datetime('now') WHERE id = ?").run(id);
  }

  archive(id: number): void {
    this.db.prepare("UPDATE sessions SET archived_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(id);
  }

  /** Archived because its thread was: it comes back when the thread does. */
  archiveWithThread(id: number): void {
    this.db.prepare("UPDATE sessions SET archived_at = datetime('now'), archived_with_thread = 1 WHERE id = ?").run(id);
  }

  /** Whether a step of a workflow run is at work in the conversation. */
  atStepWork(sessionId: number): boolean {
    return this.db.prepare("SELECT 1 FROM run_steps WHERE session_id = ? AND state = 'running' LIMIT 1").get(sessionId) !== undefined;
  }

  /** The conversations of a project that are not archived, steps' included. */
  openOfProject(projectId: number): Session[] {
    return (this.db.prepare('SELECT * FROM sessions WHERE project_id = ? AND archived_at IS NULL ORDER BY id').all(projectId) as SessionRow[]).map(toSession);
  }

  /** The conversations of a thread that are not archived, steps' included. */
  openOfThread(threadId: number): Session[] {
    return (this.db.prepare('SELECT * FROM sessions WHERE task_id = ? AND archived_at IS NULL ORDER BY id').all(threadId) as SessionRow[]).map(toSession);
  }

  /**
   * The conversation goes on under another ID (and, from a terminal, maybe in another configuration folder): the row follows
   * it and the old pair is kept. False: another row has it. `cli_record_offset` was of the record left behind: it goes
   * back to 0 in the same write.
   */
  changeConversation(id: number, previous: string, next: string, configDir?: string | null): boolean {
    try {
      this.db.transaction(() => {
        // Left a second time: it is where it was left this time.
        this.db.prepare(`
          INSERT INTO session_conversations (session_id, harness_session_id, config_dir) SELECT id, ?, config_dir FROM sessions WHERE id = ?
          ON CONFLICT (session_id, harness_session_id) DO UPDATE SET config_dir = excluded.config_dir, ended_at = excluded.ended_at
        `).run(previous, id);
        this.db.prepare("UPDATE sessions SET harness_session_id = ?, config_dir = IIF(?, ?, config_dir), cli_record_offset = 0, updated_at = datetime('now') WHERE id = ?")
          .run(next, configDir === undefined ? 0 : 1, configDir ?? null, id);
      })();
      return true;
    } catch (err) {
      if ((err as { code?: string }).code !== 'SQLITE_CONSTRAINT_UNIQUE') throw err;
      return false;
    }
  }

  /**
   * Lists a conversation with the earlier ones without going on with it (one a CLI had moved to). Nothing where it is
   * the current one, or is another chat's.
   */
  keepConversation(id: number, harnessSessionId: string, configDir: string | null): void {
    this.db.prepare(`
      INSERT INTO session_conversations (session_id, harness_session_id, config_dir)
      SELECT s.id, @conversation, @configDir FROM sessions s WHERE s.id = @id AND s.harness_session_id != @conversation
        AND NOT EXISTS (SELECT 1 FROM sessions o WHERE o.id != s.id AND o.server_name = s.server_name AND o.harness = s.harness
          AND IFNULL(o.config_dir, '') = IFNULL(@configDir, '') AND o.harness_session_id = @conversation)
      ON CONFLICT (session_id, harness_session_id) DO UPDATE SET config_dir = excluded.config_dir, ended_at = excluded.ended_at
    `).run({ id, conversation: harnessSessionId, configDir });
  }

  /** The same conversation is kept in another configuration folder now. False: another row has that pair. */
  moveConfigDir(id: number, configDir: string | null): boolean {
    try {
      this.db.prepare("UPDATE sessions SET config_dir = ?, cli_record_offset = 0, updated_at = datetime('now') WHERE id = ?").run(configDir, id);
      return true;
    } catch (err) {
      if ((err as { code?: string }).code !== 'SQLITE_CONSTRAINT_UNIQUE') throw err;
      return false;
    }
  }

  /** This conversation (the row's current one unless another is given) is known to have a file. */
  markSeen(id: number, conversation?: Pick<Session, 'harnessSessionId' | 'configDir'>): void {
    const session = this.find(id);
    if (!session) return;
    const { harnessSessionId, configDir } = conversation ?? session;
    const key = conversationKey(harnessSessionId, configDir);
    if (session.seenConversations.includes(key)) return;
    this.db.prepare('UPDATE sessions SET seen_conversations = ? WHERE id = ?').run(JSON.stringify([...session.seenConversations, key]), id);
  }

  markSchedulesLeft(id: number): void {
    this.db.prepare('UPDATE sessions SET schedules_left = 1 WHERE id = ?').run(id);
  }

  setNoFileTools(id: number, noFileTools: boolean): void {
    this.db.prepare('UPDATE sessions SET no_file_tools = ? WHERE id = ?').run(noFileTools ? 1 : 0, id);
  }

  setLastResult(id: number, result: LastResult): void {
    this.db.prepare('UPDATE sessions SET last_result = ? WHERE id = ?').run(JSON.stringify(result), id);
  }

  setProblem(id: number, problem: NonNullable<Session['problem']>): void {
    this.db.prepare("UPDATE sessions SET problem = ?, updated_at = datetime('now') WHERE id = ?").run(problem, id);
  }

  identity(id: number): SessionIdentity | null {
    return (this.db.prepare(`SELECT ${IDENTITY_COLUMNS} FROM sessions WHERE id = ?`).get(id) as SessionIdentity | undefined) ?? null;
  }

  /** The conversations that are not archived. */
  openIdentities(): SessionIdentity[] {
    return this.db.prepare(`SELECT ${IDENTITY_COLUMNS} FROM sessions WHERE archived_at IS NULL ORDER BY id`).all() as SessionIdentity[];
  }

  /** Every harness ID the conversation has had, the current one first. Empty when the row is gone. */
  conversationIds(id: number): string[] {
    const current = this.identity(id)?.harnessSessionId;
    return current === undefined ? [] : [current, ...this.conversations(id).map((c) => c.harnessSessionId)];
  }

  /** Whether a headless conversation has or had this ID: its file is not to be taken for a terminal window's. */
  isHeadlessConversation(harnessSessionId: string): boolean {
    return this.db.prepare(`
      SELECT 1 FROM sessions WHERE harness_session_id = @id
      UNION ALL SELECT 1 FROM session_conversations WHERE harness_session_id = @id
    `).get({ id: harnessSessionId }) !== undefined;
  }

  conversations(id: number): { harnessSessionId: string; configDir: string | null; endedAt: string }[] {
    return this.db.prepare('SELECT harness_session_id AS harnessSessionId, config_dir AS configDir, ended_at AS endedAt FROM session_conversations WHERE session_id = ? ORDER BY ended_at, rowid')
      .all(id) as { harnessSessionId: string; configDir: string | null; endedAt: string }[];
  }

  /** The number of the next runner of this conversation, saved before it is started. */
  nextRunnerInstance(id: number): number {
    const row = this.db.prepare('UPDATE sessions SET runner_instance = runner_instance + 1 WHERE id = ? RETURNING runner_instance')
      .get(id) as { runner_instance: number };
    return row.runner_instance;
  }

  isTrusted(projectId: number, serverName: string, realPath: string): boolean {
    return this.db.prepare('SELECT 1 FROM project_trust WHERE project_id = ? AND server_name = ? AND real_path = ?')
      .get(projectId, serverName, realPath) !== undefined;
  }

  trust(projectId: number, serverName: string, realPath: string): void {
    this.db.prepare('INSERT OR IGNORE INTO project_trust (project_id, server_name, real_path) VALUES (?, ?, ?)')
      .run(projectId, serverName, realPath);
  }
}
