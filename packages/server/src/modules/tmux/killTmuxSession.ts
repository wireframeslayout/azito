import type { ExecResult } from '../servers/transport/ServerTransport';
import type { ServerConfig } from '../servers/Server';
import { isPrimaryTaskWindow, type SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import { resolveKillOutcome, type KillOutcome } from './killOutcome';
import type { TmuxClient } from './TmuxClient';
import { windowNameFromTarget } from './windowNameFromTarget';

export interface KillSessionDeps {
  tmux: TmuxClient;
  windowRepo?: SqliteWindowRepository;
  /** Kills the session while holding the lock of each primary task window in it (see buildServer). */
  destroySessionWindows?: (
    resolveWindows: () => Array<{ taskId: number; windowName: string; target: string; onDestroyed: () => void }>,
    serverName: string,
    reason: string,
    killSession: () => Promise<ExecResult>,
  ) => Promise<{ outcome: KillOutcome; handledTargets: Set<string> }>;
  notifySessionsChanged: (serverName: string) => void;
}

/** Kills a tmux session and removes the window rows it held. `failure`: tmux said no, nothing was removed. */
export async function killTmuxSession(deps: KillSessionDeps, srv: ServerConfig, serverName: string, session: string): Promise<{ failure?: string }> {
  const { tmux, notifySessionsChanged } = deps;
  // Re-resolvable listing of every PRIMARY task-owned window the
  // session CURRENTLY holds. Passed as a callback (not a one-shot
  // snapshot) — destroySessionWindows re-invokes it INSIDE its lock,
  // right before the kill, since a snapshot taken here (before any
  // lock is held) can go stale behind an in-flight rotation for one of
  // the same tasks (Issue #28 third-party review, follow-up fix — see
  // TaskWindowDestruction.destroyPrimaryTaskWindowsForSessionKill's doc
  // comment for the race this closes).
  // Full row-ID snapshot of the session, captured as a side effect of
  // every `resolvePrimaryTaskWindows()` call (see below). Issue #28
  // third-party review, batch-2 finding: the OLD "remaining rows"
  // cleanup re-fetched `findByServerAndSession` AFTER the kill and
  // deleted by `target` — but tmux window targets ("session:2") are
  // reused for brand-new windows, so a row created for a NEW window in
  // the gap between kill and that re-fetch (same session, same reused
  // index) could be deleted here even though it has nothing to do with
  // the window this call killed. Deleting by row `id` instead (a value
  // that can never be reused) makes that impossible: only rows that
  // actually existed at the captured snapshot moment are ever removed.
  // `resolvePrimaryTaskWindows` is re-invoked by `destroySessionWindows`
  // INSIDE its per-task lock, immediately before the kill (see its own
  // doc comment) — the LAST call before the kill actually runs is the
  // authoritative one, so this snapshot always reflects that same
  // instant. Recording it as a side effect of an already-idempotent,
  // already-DB-only read (no tmux/network calls) does not change its
  // observable behavior for any existing caller.
  // Issue #28 third-party review, D-track fix 3: `sessionRowSnapshot`
  // above is captured at the LAST `resolvePrimaryTaskWindows()` call
  // before the kill actually runs — but a secondary/project window row
  // can still be INSERTed between that snapshot instant and the kill
  // finishing, because secondary-window creation is not serialized by
  // the per-task lock `destroySessionWindows` takes (only primary-window
  // mutations are). The old snapshot-only cleanup below therefore
  // silently left such a row behind — killed in tmux, but never removed
  // from `windows`. `killStartedAt` records the DB's own "now" at the
  // same instant as the snapshot (a cutoff for the post-kill safety net
  // further down), and is intentionally read from the DB itself, not
  // `Date.now()`/`new Date().toISOString()` — a Node-side timestamp
  // risks both clock skew against the DB process and a string-format
  // mismatch against `created_at`'s `datetime('now')` format, either of
  // which would make the `<=` comparison below silently wrong. This is
  // a SAFETY NET, not a replacement for the by-id cleanup: it re-checks
  // AFTER the kill instead of trusting the pre-kill snapshot alone —
  // see that cleanup's own comment for why the cutoff (not a bare
  // re-fetch-and-delete-everything) is what keeps this from ever
  // touching a brand-new session that reused the same tmux target
  // right after the kill (such a row's `created_at` is always AFTER
  // `killStartedAt`).
  let sessionRowSnapshot: Array<{ id: number; tmuxTarget: string }> = [];
  let killStartedAt = '';
  const resolvePrimaryTaskWindows = (): Array<{ taskId: number; windowName: string; target: string; onDestroyed: () => void }> => {
    const rows = deps.windowRepo?.findByServerAndSession(serverName, session, 'tmux') ?? [];
    sessionRowSnapshot = rows.map((win) => ({ id: win.id, tmuxTarget: win.tmuxTarget }));
    killStartedAt = deps.windowRepo?.now() ?? '';
    const out: Array<{ taskId: number; windowName: string; target: string; onDestroyed: () => void }> = [];
    for (const win of rows) {
      if (win.taskId === null || !isPrimaryTaskWindow(win)) continue;
      const windowName = windowNameFromTarget(win.tmuxTarget);
      if (windowName) {
        out.push({
          taskId: win.taskId,
          windowName,
          target: win.tmuxTarget,
          onDestroyed: () => deps.windowRepo?.removeByServerAndTarget(serverName, win.tmuxTarget),
        });
      }
    }
    return out;
  };

  let outcome: KillOutcome;
  let handledTargets = new Set<string>();
  if (deps.destroySessionWindows) {
    const result = await deps.destroySessionWindows(
      resolvePrimaryTaskWindows,
      serverName,
      'window_killed_via_session_delete',
      () => tmux.killSession(srv, session),
    );
    outcome = result.outcome;
    handledTargets = result.handledTargets;
  } else {
    // No task-window-aware callback wired (e.g. minimal test setups) —
    // fall back to a plain, unlocked kill. Every window row (task-owned
    // or not) is still cleaned up unconditionally below on success —
    // Issue #28 third-party review, D-track fix 3: a row must never be
    // silently left behind just because no revoke callback was wired.
    // Capture the snapshot immediately before the kill (no lock exists
    // in this fallback path) so the by-id cleanup below still applies.
    resolvePrimaryTaskWindows();
    outcome = await resolveKillOutcome(tmux.killSession(srv, session));
  }

  if (!outcome.success) {
    return { failure: `kill-session failed: ${outcome.result.stderr || outcome.result.stdout}` };
  }
  notifySessionsChanged(serverName);

  // Clean up every remaining row (secondary task windows, project
  // windows, and — when destroySessionWindows wasn't used — the
  // primary task windows too) not already handled above. Deleted by
  // `id` from the pre-kill snapshot captured above — never by
  // re-fetching `findByServerAndSession` after the kill and matching on
  // `target`, which a reused tmux target can turn into deleting a
  // brand-new row (see sessionRowSnapshot's doc comment).
  for (const win of sessionRowSnapshot) {
    if (handledTargets.has(win.tmuxTarget)) continue;
    deps.windowRepo?.remove(win.id);
  }

  // Post-kill safety net (Issue #28 third-party review, D-track fix 3
  // — see `killStartedAt`'s own doc comment above for the full race
  // this closes). Re-query the session's rows AFTER the kill and
  // remove any row that (a) was NOT in the pre-kill snapshot (so the
  // by-id cleanup above never saw it) and (b) was created at or before
  // `killStartedAt` — i.e. it existed in the gap between the snapshot
  // and the kill completing, so it died along with everything else the
  // kill took down. Condition (b) is exactly what makes this safe to
  // run unconditionally on every call: a brand-new session that reuses
  // this same session name immediately after the kill always has
  // `created_at > killStartedAt`, so its rows are never touched here.
  if (killStartedAt) {
    const knownIds = new Set(sessionRowSnapshot.map((win) => win.id));
    const postKillRows = deps.windowRepo?.findByServerAndSession(serverName, session, 'tmux') ?? [];
    for (const win of postKillRows) {
      if (knownIds.has(win.id) || win.createdAt > killStartedAt) continue;
      deps.windowRepo?.remove(win.id);
    }
  }
  return {};
}
