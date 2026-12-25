import type { AuditLogEntry, AuditLogRow, IAuditLogRepository } from './AuditLogRepository';

/**
 * Collapses repeats of the exact same actor+event+detail within a short
 * window before they reach the DB (design v3 §10: "同種イベントの単純な洪水
 * 対策...を最低限入れる") — e.g. a misconfigured client hammering an
 * operator-only route with a task token would otherwise write one row per
 * request.
 *
 * The dedup key includes `detail` (JSON-serialized) precisely so this only
 * ever suppresses a truly identical event repeated in quick succession — a
 * token issued for a different task, a denial for a different operation,
 * etc. each carry different `detail` and therefore always get their own row
 * (Issue #28 third-party review finding: actor+event alone conflated
 * distinct security events, e.g. "token issued for task 5" and "token
 * issued for task 9", into a single suppressed line).
 *
 * This is an in-memory, single-process rate limit: it resets on restart and
 * does not coordinate across hub instances. That's acceptable for its
 * purpose (protecting audit_log from flooding), not for anything requiring
 * a hard guarantee.
 */
const FLOOD_WINDOW_MS = 30_000;

/**
 * A registered device's refused request is remembered longer: a screen (or a script) that polls every 30 seconds or so would pass the
 * short window each time and push everything else out of the log.
 */
const CLIENT_DENIAL_WINDOW_MS = 60 * 60_000;

/**
 * Upper bound on how many distinct dedup keys are tracked at once. Without
 * this, a long-running process that sees an ever-growing set of distinct
 * actor/event/detail combinations (e.g. one key per taskId) would grow
 * `suppressedUntil` forever (Issue #28 third-party review finding 5). Expired
 * entries are swept lazily on each record() call; if the map is still over
 * the cap after sweeping, the oldest entries are evicted (insertion order —
 * Map iterates oldest-first).
 */
const MAX_TRACKED_KEYS = 10_000;

export class AuditLogService {
  /** Until when an identical event is not written again. */
  private suppressedUntil = new Map<string, number>();

  constructor(
    private repo: IAuditLogRepository,
    private now: () => number = Date.now,
  ) {}

  /**
   * Marks the dedup key AFTER `repo.record()` succeeds, not before (Issue #28
   * third-party review finding 4): if the write throws (DB busy, disk full,
   * etc.), the key must NOT be marked as "just logged" — otherwise a retried
   * call for the very same event within FLOOD_WINDOW_MS would be silently
   * suppressed by the dedup check above, and the audit event would simply
   * never reach the DB. Marking on success only means a burst of write
   * failures can each be retried and (once the write succeeds) recorded.
   */
  record(entry: AuditLogEntry): void {
    const key = `${entry.actorClass}:${entry.actorId ?? ''}:${entry.event}:${JSON.stringify(entry.detail ?? {})}`;
    const nowMs = this.now();
    this.sweepExpired(nowMs);
    if (nowMs < (this.suppressedUntil.get(key) ?? 0)) return;
    this.repo.record(entry);
    const isClientDenial = entry.actorClass === 'client' && entry.event === 'route_auth.denied';
    this.suppressedUntil.set(key, nowMs + (isClientDenial ? CLIENT_DENIAL_WINDOW_MS : FLOOD_WINDOW_MS));
    this.evictOldestIfOverCap();
  }

  /** Read path (Issue #28 Phase D-4) — a plain passthrough to the repository, no dedup involved (dedup only applies to writes). */
  list(limit: number): AuditLogRow[] {
    return this.repo.listRecent(limit);
  }

  private sweepExpired(nowMs: number): void {
    for (const [key, until] of this.suppressedUntil) {
      if (nowMs >= until) this.suppressedUntil.delete(key);
    }
  }

  private evictOldestIfOverCap(): void {
    while (this.suppressedUntil.size > MAX_TRACKED_KEYS) {
      const oldestKey = this.suppressedUntil.keys().next().value;
      if (oldestKey === undefined) break;
      this.suppressedUntil.delete(oldestKey);
    }
  }
}
