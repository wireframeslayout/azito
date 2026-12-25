import type { FastifyBaseLogger } from 'fastify';
import type { ProjectDetail } from './Project';
import type { IServerRepository } from '../servers/Server';
import type { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';
import { ensureSessionWithLock, type ServerIsolationLock } from '../servers/ServerIsolationLock';

export interface WorkspaceBootstrapDeps {
  serverRepo: IServerRepository;
  muxDriverRegistry: MuxDriverRegistry;
  serverIsolationLock: ServerIsolationLock;
  log: FastifyBaseLogger;
}

/** Makes the project's session on the server, if the server is there. Best effort: a failure is logged, not answered. */
export async function bootstrapWorkspaceSession(deps: WorkspaceBootstrapDeps, project: ProjectDetail, serverName: string): Promise<boolean> {
  const { serverRepo, serverIsolationLock } = deps;
  let sessionCreated = false;
  const srv = serverRepo.findByName(serverName);
  if (srv) {
    try {
      // No token in extraEnv (Issue #28 third-party review finding,
      // Critical): `tmux new-session -e` sets the SESSION's own
      // environment, not just this call's window — every window
      // created later in this session (including a task's, via
      // ExecuteTaskUseCase/TaskRestoreService's `createWindow` into
      // this exact `project.slug` session) would inherit
      // AZITO_UI_TOKEN from here and bypass scoped task-token auth
      // entirely, with no reference anywhere to this createSession
      // call to explain why (verified empirically against tmux 3.4:
      // a session-level var set via `-e` on `new-session` propagates
      // to windows added afterwards with `new-window`, even with no
      // `-e` of their own). This first window is an unmanaged
      // generated-name placeholder nobody uses directly (same as
      // ExecuteTaskUseCase's own throwaway-session bootstrap window),
      // so it has no legitimate need for the token either. Routed
      // through `ensureSessionWithLock`'s `isolationMaskForServer`,
      // not a bare `{}` and not `uiTokenEnvForServer` (Issue #29
      // review, 11th pass, Critical finding 1 — this is a task-owned
      // session, so it must never inject the operator UI token the
      // way `uiTokenEnvForServer` does): an isolated server's pane
      // inherits whatever process env the tmux SERVER itself runs
      // under regardless of what this call's own `extraEnv` passes,
      // so the explicit mask is still required here.
      //
      // Routed through ensureSessionWithLock (Issue #29 review, 10th
      // pass, Critical finding 1): the existence check AND the
      // createSession call both now run inside serverIsolationLock,
      // against a server row re-read only once the lock is held —
      // never against `srv`, resolved just above with no lock at all,
      // which a concurrent isolation PUT may have already superseded.
      //
      // `enforceSnapshot: false` (Issue #29 review, 12th pass, Critical
      // finding 1): every OTHER `ensureSessionWithLock`/`createRotatedWindow`
      // call site sits downstream of a task execution-approval gate
      // (`enforceExecutionGate`) and resource/containment checks run
      // against the caller's own `server` snapshot — for those, a
      // refetch that disagrees with that snapshot on a security field
      // must abort (the whole point of this finding). This bootstrap
      // call has no such approval boundary to protect: it is a
      // best-effort (see the surrounding `catch` below), unauthenticated
      // "does this project's session exist yet" convenience check that
      // runs on its own, unrelated to any task's execute/resume path —
      // there is nothing here that a stale `srv` could have already
      // approved that the fresh row could contradict. Keeping the old
      // "adopt whichever row is current" behavior is correct.
      const sessionResult = await ensureSessionWithLock(deps.muxDriverRegistry.resolve(srv), serverIsolationLock, srv, project.slug, false);
      sessionCreated = sessionResult.created;
    } catch (err: unknown) {
      deps.log.warn(`Workspace bootstrap failed for ${project.slug} on ${srv.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return sessionCreated;
}
