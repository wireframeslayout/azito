import { hostFeatureSupport, type MuxDriverKind } from '@azito/shared';
import type { SqliteDatabase } from '../../shared/db/Database';
import { seal, open } from '../../shared/crypto/SecretBox';
import type { ServerConfig, IServerRepository, MuxRuntime, ServerMeta } from './Server';
import { DEFAULT_MAX_CHATS, ISOLATION_CLEANUP_PENDING_REPORT } from './Server';
import { toHostProfile, type HostProfile } from '../../shared/os/hostProfile';

function parseStoredMuxRuntime(value: unknown): MuxRuntime {
  if (value !== 'system' && value !== 'managed') {
    throw new Error(`Invalid mux_runtime in database: '${String(value)}'. Expected 'system' or 'managed'. Run migration 077 to fix stale data.`);
  }
  return value;
}

/** Both columns NULL = not recorded. One without the other, or a value the hub does not know, is a damaged row: it throws rather than being read as "not recorded". */
function parseStoredHostProfile(platform: unknown, arch: unknown): HostProfile | null {
  if (platform === null && arch === null) return null;
  if (typeof platform !== 'string' || typeof arch !== 'string') {
    throw new Error(`Invalid host_platform / host_arch in database: '${String(platform)}' / '${String(arch)}'. Both must be set or both NULL.`);
  }
  return toHostProfile(platform, arch);
}

function parseStoredDefaultMux(value: unknown): MuxDriverKind {
  if (value !== 'tmux' && value !== 'misao') {
    throw new Error(`Invalid default_mux in database: '${String(value)}'. Expected 'tmux' or 'misao'.`);
  }
  return value;
}

const COLUMNS = 'name, type, host, host_platform, host_arch, agent_port, agent_token, agent_version, ssh_host, mux_runtime, default_mux, ssh_host_fingerprint, isolation_intent, isolation_verified_at, isolation_report, isolation_cleanup_report, max_chats, created_at';

/** A stored limit: null = unlimited, or an integer 1-64. Anything else is 'invalid' and read as the default. */
export function parseStoredMaxChats(value: unknown): number | null | 'invalid' {
  if (value === null) return null;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 64) return value;
  return 'invalid';
}

/** What reaching a server takes, from its row. `hubHost`: the hub's own OS, which a local server has. */
export function connectionOf(row: Record<string, unknown>, hubHost: HostProfile | null): Pick<ServerConfig, 'name' | 'type' | 'host' | 'hostProfile' | 'agentPort' | 'agentToken' | 'muxRuntime' | 'defaultMux'> {
  // A local server's host is the hub itself: whatever a local row holds is not used.
  const hostProfile = row.type === 'local' ? hubHost : parseStoredHostProfile(row.host_platform, row.host_arch);
  // A host without tmux (Windows) runs misao whatever the row says: a stored 'tmux' is not an initial value there.
  const storedDefaultMux = parseStoredDefaultMux(row.default_mux);
  return {
    name: row.name as string,
    type: row.type as ServerConfig['type'],
    host: (row.host as string) ?? null,
    hostProfile,
    agentPort: (row.agent_port as number) ?? null,
    agentToken: open(row.agent_token as string | null),
    muxRuntime: parseStoredMuxRuntime(row.mux_runtime),
    defaultMux: storedDefaultMux === 'tmux' && !hostFeatureSupport(hostProfile, 'tmux').available ? 'misao' : storedDefaultMux,
  };
}

export class SqliteServerRepository implements IServerRepository {
  private listStmt;
  private getStmt;
  private addStmt;
  private removeStmt;
  private updateStmt;
  private updateAgentVersionStmt;
  private updateHostProfileStmt;
  private updateFingerprintStmt;
  private clearFingerprintStmt;
  private updateIsolationIntentStmt;
  private updateIsolationReportStmt;
  private updateIsolationCleanupReportStmt;
  private updateIsolationVerificationStmt;
  private updateIsolationFailureStmt;
  private setMaxChatsStmt;
  private readonly invalidMaxChatsReported = new Set<string>();

  /**
   * `hubHost` is the hub's own OS (null: unknown), stamped on every local server as its `hostProfile` so that one place
   * (`hostFeatureSupport`) decides what the server's host can do. It is never stored.
   */
  constructor(private db: SqliteDatabase, private hubHost: HostProfile | null = null) {
    this.listStmt = db.prepare(`SELECT ${COLUMNS} FROM servers WHERE type IN ('local', 'agent') ORDER BY created_at`);
    this.getStmt = db.prepare(`SELECT ${COLUMNS} FROM servers WHERE name = ? AND type IN ('local', 'agent')`);
    this.addStmt = db.prepare('INSERT INTO servers (name, type, host, agent_port, agent_token, agent_version, ssh_host, mux_runtime, default_mux, host_platform, host_arch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    this.removeStmt = db.prepare('DELETE FROM servers WHERE name = ?');
    this.updateStmt = db.prepare('UPDATE servers SET type = ?, host = ?, agent_port = ?, agent_token = ?, ssh_host = ?, mux_runtime = ?, default_mux = ? WHERE name = ?');
    this.updateAgentVersionStmt = db.prepare('UPDATE servers SET agent_version = ? WHERE name = ?');
    this.updateHostProfileStmt = db.prepare('UPDATE servers SET host_platform = ?, host_arch = ? WHERE name = ?');
    this.updateFingerprintStmt = db.prepare('UPDATE servers SET ssh_host_fingerprint = ? WHERE name = ?');
    this.clearFingerprintStmt = db.prepare('UPDATE servers SET ssh_host_fingerprint = NULL WHERE name = ?');
    // Issue #29 review, Important finding 3: clears isolation_verified_at
    // and isolation_report (the DOCTOR's verification column) in the SAME
    // UPDATE as the intent flip — an intent switch (true<->false, or
    // auto-cleared on type -> local) must not leave a PRE-transition doctor
    // report looking like it describes the NEW state. Atomic (single
    // statement) rather than a separate clear call so no reader can observe
    // an intermediate row with a stale report next to the new intent.
    //
    // Issue #29 review (final pass), Important finding 2: the
    // isolation_cleanup_report column is now a bound parameter, not a
    // hardcoded NULL — `updateIsolationIntent` below passes
    // ISOLATION_CLEANUP_PENDING_REPORT for a false->true flip (so the
    // pending marker lands in the SAME statement as the flip, not a later
    // one `attemptIsolationCleanup` might never reach if the process crashes
    // in between) and NULL for every other direction, matching the previous
    // unconditional-clear behavior.
    //
    // Review round (Important finding 4): isolation_report
    // (verification-only, after the column split — see Server.ts's doc
    // comments) is unconditionally cleared to NULL here too, same as
    // isolation_verified_at — a stale pre-transition DOCTOR result must not
    // survive an intent flip either, independent of the cleanup column this
    // statement's own parameter targets.
    this.updateIsolationIntentStmt = db.prepare(
      'UPDATE servers SET isolation_intent = ?, isolation_verified_at = NULL, isolation_report = NULL, isolation_cleanup_report = ? WHERE name = ?',
    );
    this.updateIsolationReportStmt = db.prepare('UPDATE servers SET isolation_report = ? WHERE name = ?');
    // Review round (Important finding 4): the cleanup-only counterpart to
    // updateIsolationReportStmt above, writing to the separate
    // isolation_cleanup_report column so a doctor run (updateIsolationReport
    // / updateIsolationVerification, both verification-column-only) can
    // never clobber a settled cleanup outcome, or vice versa.
    this.updateIsolationCleanupReportStmt = db.prepare('UPDATE servers SET isolation_cleanup_report = ? WHERE name = ?');
    // Issue #29 Step 2 B: the isolation doctor's passing-run writer — sets
    // isolation_report AND isolation_verified_at atomically, so a reader
    // never observes one updated without the other (see
    // IServerRepository.updateIsolationVerification's doc comment).
    this.updateIsolationVerificationStmt = db.prepare('UPDATE servers SET isolation_report = ?, isolation_verified_at = ? WHERE name = ?');
    // Issue #29 review Step 3a, Critical finding 1: the doctor's
    // failing/unverifiable-run writer — sets isolation_report AND clears
    // isolation_verified_at to NULL atomically, so a stale PASSING
    // isolation_verified_at from an earlier run can never survive a later
    // run that failed to reconfirm it (see IServerRepository.
    // updateIsolationFailure's doc comment).
    this.updateIsolationFailureStmt = db.prepare('UPDATE servers SET isolation_report = ?, isolation_verified_at = NULL WHERE name = ?');
    this.setMaxChatsStmt = db.prepare('UPDATE servers SET max_chats = ? WHERE name = ?');
  }

  findAll(): ServerConfig[] {
    const rows = this.listStmt.all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.toEntity(r));
  }

  // Deliberately does NOT go through `toEntity()` (Issue #87 配信状態の可視化):
  // that mapper decrypts `agent_token`, so routing a read-only listing
  // through it would let one server's broken credential fail the whole
  // response — including for callers that never reference that server. Only
  // the three non-secret columns are selected, so `open()` is never reached.
  findMetaByNames(names: string[]): ServerMeta[] {
    if (names.length === 0) return [];
    const placeholders = names.map(() => '?').join(', ');
    const rows = this.db.prepare(
      `SELECT name, type, isolation_intent FROM servers WHERE name IN (${placeholders}) AND type IN ('local', 'agent')`,
    ).all(...names) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      name: row.name as string,
      type: row.type as ServerConfig['type'],
      isolationIntent: (row.isolation_intent as number) === 1,
    }));
  }

  findByName(name: string): ServerConfig | null {
    const row = this.getStmt.get(name) as Record<string, unknown> | undefined;
    return row ? this.toEntity(row) : null;
  }

  create(name: string, type: string, host?: string, agentPort?: number, agentToken?: string, agentVersion?: string, sshHost?: string, muxRuntime?: MuxRuntime, defaultMux?: MuxDriverKind, hostProfile?: HostProfile): void {
    this.addStmt.run(name, type, host ?? null, agentPort ?? null, seal(agentToken ?? null), agentVersion ?? null, sshHost ?? null, muxRuntime ?? 'system', defaultMux ?? 'tmux', hostProfile?.platform ?? null, hostProfile?.arch ?? null);
  }

  update(name: string, type: string, host?: string, agentPort?: number, agentToken?: string, sshHost?: string, muxRuntime?: MuxRuntime, defaultMux?: MuxDriverKind): void {
    this.updateStmt.run(type, host ?? null, agentPort ?? null, seal(agentToken ?? null), sshHost ?? null, muxRuntime ?? 'system', defaultMux ?? 'tmux', name);
  }

  // Issue #29 review, Important finding 1: routes.ts's "type no longer
  // agent -> auto-clear isolation_intent" path used to run this same
  // connection-info UPDATE and the isolation-intent clear as two separate
  // SQLite statements. A crash (or any error) between the two left the row
  // with the NEW type but the OLD isolation_intent=1 still set — exactly the
  // "isolated non-agent server" state the auto-clear exists to make
  // unreachable. Wrapped in `db.transaction()` (matches the pattern used by
  // SqliteTaskRepository.update / consumePendingApproval) so both writes
  // commit or neither does.
  updateWithIsolationClear(name: string, type: string, host?: string, agentPort?: number, agentToken?: string, sshHost?: string, muxRuntime?: MuxRuntime, defaultMux?: MuxDriverKind): void {
    const run = this.db.transaction(() => {
      this.update(name, type, host, agentPort, agentToken, sshHost, muxRuntime, defaultMux);
      this.updateIsolationIntentStmt.run(0, null, name);
    });
    run();
  }

  updateAgentVersion(name: string, version: string): void {
    this.updateAgentVersionStmt.run(version, name);
  }

  updateHostProfile(name: string, hostProfile: HostProfile | null): void {
    this.updateHostProfileStmt.run(hostProfile?.platform ?? null, hostProfile?.arch ?? null, name);
  }

  updateFingerprint(name: string, fingerprint: string): void {
    this.updateFingerprintStmt.run(fingerprint, name);
  }

  clearFingerprint(name: string): void {
    this.clearFingerprintStmt.run(name);
  }

  updateIsolationIntent(name: string, isolationIntent: boolean): void {
    // See the constructor comment above and IServerRepository's doc comment:
    // only the false->true direction gets the pending marker (there is a
    // cleanup attempt to track); every other direction clears to NULL as
    // before. This does not distinguish "was already true" from "was
    // false" — a redundant true->true call here (routes.ts's own no-op
    // guard normally prevents that) would also reset an existing done/
    // failed report back to pending, which is why routes.ts never calls
    // this method for a true->true transition; it calls
    // `attemptIsolationCleanup`/`updateIsolationReport` directly instead.
    const report = isolationIntent ? ISOLATION_CLEANUP_PENDING_REPORT : null;
    this.updateIsolationIntentStmt.run(isolationIntent ? 1 : 0, report, name);
  }

  updateIsolationReport(name: string, report: string | null): void {
    this.updateIsolationReportStmt.run(report, name);
  }

  updateIsolationCleanupReport(name: string, report: string | null): void {
    this.updateIsolationCleanupReportStmt.run(report, name);
  }

  updateIsolationVerification(name: string, report: string, verifiedAt: string): void {
    this.updateIsolationVerificationStmt.run(report, verifiedAt, name);
  }

  updateIsolationFailure(name: string, report: string): void {
    this.updateIsolationFailureStmt.run(report, name);
  }

  setMaxChats(name: string, value: number | null): void {
    this.setMaxChatsStmt.run(value, name);
  }

  delete(name: string): void {
    this.removeStmt.run(name);
  }

  private toEntity(row: Record<string, unknown>): ServerConfig {
    return {
      ...connectionOf(row, this.hubHost),
      agentVersion: (row.agent_version as string) ?? null,
      sshHost: (row.ssh_host as string) ?? null,
      sshHostFingerprint: (row.ssh_host_fingerprint as string) ?? null,
      isolationIntent: (row.isolation_intent as number) === 1,
      isolationVerifiedAt: (row.isolation_verified_at as string) ?? null,
      isolationReport: (row.isolation_report as string) ?? null,
      isolationCleanupReport: (row.isolation_cleanup_report as string) ?? null,
      maxChats: this.maxChatsOf(row.name as string, row.max_chats),
      createdAt: row.created_at as string,
    };
  }

  /** An unreadable limit is that server's own problem: it is read as the default, and the server is named once in the log. */
  private maxChatsOf(name: string, stored: unknown): number | null {
    const parsed = parseStoredMaxChats(stored);
    if (parsed !== 'invalid') return parsed;
    if (!this.invalidMaxChatsReported.has(name)) {
      this.invalidMaxChatsReported.add(name);
      console.warn(`[servers] ${name}: stored max_chats is invalid; using ${DEFAULT_MAX_CHATS} until it is set again`);
    }
    return DEFAULT_MAX_CHATS;
  }
}
