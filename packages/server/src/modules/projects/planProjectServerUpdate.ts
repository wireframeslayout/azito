import { assertHostFeature } from '../../shared/os/hostFeature';
import type { ProjectDetail } from './Project';
import { resolveInputPolicy, type IProjectServerRepository, type UpsertProjectServerInput } from './ProjectServer';
import type { IServerRepository } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import { hostPlatformOfServerName } from '../servers/hostPlatformOfServerName';
import { invalidStoredWorkingDirectoryReason, rejectQualifiedBranchInput } from '../git/assertSafeGitArgs';

/** The body of `PUT /api/projects/:id/servers/:serverName`, as typed by its caller: every value is checked below. */
export interface ProjectServerUpdateBody {
  working_directory?: string | null;
  branch?: string | null;
  tmux_session?: string | null;
  input_policy?: string;
  distribute_code?: boolean;
  distribution_repository_id?: number | null;
}

export interface ProjectServerUpdateDeps {
  projectServerRepo: IProjectServerRepository;
  serverRepo: IServerRepository;
  transportFactory: TransportFactory;
}

/** What to store, or why the request is refused (answered with 400). */
export type ProjectServerUpdate =
  | { save: UpsertProjectServerInput; refusal?: never }
  | { refusal: { error: string; message?: string }; save?: never };

const refused = (refusal: { error: string; message?: string }): ProjectServerUpdate => ({ refusal });

/**
 * The row a request makes of a project's server environment. Throws (501 unsupported_os) when it turns code distribution
 * on for a host that cannot be its target.
 */
export function planProjectServerUpdate(
  deps: ProjectServerUpdateDeps, project: ProjectDetail, serverName: string, body: ProjectServerUpdateBody,
): ProjectServerUpdate {
  const { projectServerRepo, serverRepo, transportFactory } = deps;
  const projectId = project.id;
  // tmux_session semantics: key present with null/empty resets to the default
  // ('azito'); key present with a value sets it (trimmed); key absent preserves
  // the existing value (default for a brand-new row).
  const existingRow = projectServerRepo.find(projectId, serverName);
  const tmuxSession = 'tmux_session' in body
    ? (body.tmux_session?.trim() || 'azito')
    : (existingRow?.tmuxSession ?? 'azito');
  // working_directory/branch use the same "key absent preserves, key
  // present (incl. explicit null) sets" semantics as tmux_session/
  // input_policy below — a client that PUTs only { input_policy } must
  // not silently wipe the other fields. working_directory in particular
  // is the containment boundary (PathContainment.ts): losing it isn't
  // just a lost setting, it's a lost security boundary (Issue #328
  // review). Previously this fell through to `body.xxx ?? null`, which
  // treated "key omitted" the same as "key explicitly null".
  const workingDirectory = 'working_directory' in body
    ? (body.working_directory ?? null)
    : (existingRow?.workingDirectory ?? null);
  const branch = 'branch' in body
    ? (body.branch ?? null)
    : (existingRow?.branch ?? null);
  // Same input-boundary guard as the project's own `default_branch`
  // above and task base_branch/branch/target_branch (validateGitFields
  // in tasks/routes.ts) — this row's `branch` feeds the same
  // `resolveBaseBranch`/`canonicalizeBaseBranch` chain (Issue #87
  // third-party review, 11th round, Important finding 1). Only checked
  // when the key is present AND non-empty (matches the "key absent
  // preserves, explicit null/'' clears" semantics this handler already
  // uses for this field).
  // Issue #87 14th-round review, Minor finding 3: `body.branch` above is
  // typed `string | null` only at compile time — a JSON body can still
  // send e.g. `true`, which is truthy and would otherwise reach
  // `rejectQualifiedBranchInput`'s `value.startsWith(...)` call
  // uncaught, turning a validation failure into a 500.
  if ('branch' in body && body.branch !== undefined && body.branch !== null && typeof body.branch !== 'string') {
    return refused({ error: 'Invalid branch: must be a string' });
  }
  if ('branch' in body && body.branch) {
    const reason = rejectQualifiedBranchInput(body.branch);
    if (reason) return refused({ error: `Invalid branch: ${reason}` });
  }
  // New input only: a value already stored is never re-checked. null / '' (unset) are left as they were.
  if ('working_directory' in body && body.working_directory != null && body.working_directory !== '') {
    if (typeof body.working_directory !== 'string') {
      return refused({ error: 'Invalid working_directory: must be a string' });
    }
    const platform = hostPlatformOfServerName(serverRepo, transportFactory, serverName);
    const reason = invalidStoredWorkingDirectoryReason(platform, body.working_directory);
    if (reason) return refused({ error: `Invalid working_directory: ${reason}` });
  }
  // Issue #29 Step 3a: 'allow' is now selectable, but ONLY declaratively
  // for a server that has declared isolation intent — the real safety
  // property (verified, time-bounded, scoped-auth-gated) is enforced at
  // RUN TIME by resolveEffectiveInputPolicy() (projects/ProjectServer.ts),
  // not here. This check only prevents an obviously-wrong configuration
  // (declaring 'allow' against a server that was never even INTENDED to
  // be isolated) from being saved at all; it deliberately does not
  // require `isolationVerifiedAt` to be current — an operator may
  // legitimately configure 'allow' before ever running the doctor, and
  // the run-time gate will simply keep it degraded to 'manual-approval'
  // until verification catches up.
  if (body.input_policy === 'allow') {
    const targetServer = serverRepo.findByName(serverName);
    if (!targetServer?.isolationIntent) {
      return refused({ error: 'input_policy_allow_requires_isolation', message: "input_policy 'allow' requires the server to have isolation intent declared first" });
    }
  }
  if (body.input_policy !== undefined && body.input_policy !== 'deny' && body.input_policy !== 'manual-approval' && body.input_policy !== 'allow') {
    return refused({ error: "input_policy must be 'deny', 'manual-approval', or 'allow'" });
  }
  // resolveInputPolicy (projects/ProjectServer.ts) is the single place
  // that applies the "unset -> manual-approval" default (Issue #29 Step
  // 0 — this used to be a second, independently-hardcoded copy of the
  // same literal).
  const inputPolicy = (body.input_policy as 'deny' | 'manual-approval' | 'allow' | undefined) ?? resolveInputPolicy(existingRow);
  // distribute_code: same "key absent preserves, key present sets"
  // semantics as working_directory/branch/tmux_session above — a client
  // that PUTs only { input_policy } must not silently reset this too.
  // Meaningless for a `local` server (hub itself; ExecuteTaskUseCase
  // excludes `local` from the distribution gate outright), but that
  // exclusion lives there, not here — this endpoint just stores the flag.
  // Validated (not `!!body.distribute_code`) the same way input_policy
  // is validated above: a declared boolean contract must reject
  // non-boolean JSON (e.g. `"false"`, `{}`, `1`) rather than silently
  // coercing it (review finding, Issue #87).
  if (body.distribute_code !== undefined && typeof body.distribute_code !== 'boolean') {
    return refused({ error: 'distribute_code must be a boolean' });
  }
  const requestedDistributeCode = 'distribute_code' in body
    ? (body.distribute_code as boolean)
    : (existingRow?.distributeCode ?? false);
  // Normalize (not reject) `distribute_code: true` against a `local`
  // target server (Issue #87 review finding, Minor 3): the frontend
  // form is expected to keep this client-side-consistent already, but
  // a stale/anomalous DB row (e.g. saved before this normalization
  // existed) or a direct API caller could still send `true` for
  // `local`. `local` IS the hub itself — "distributing" to it is
  // structurally meaningless — so rejecting with 400 would just make
  // an otherwise-valid PUT (working_directory/branch/etc.) fail for a
  // field the caller may not even know is wrong; silently coercing to
  // `false` here keeps the save that already-existing "unsaid fields
  // preserve" contract elsewhere in this handler and prevents the
  // "配信対象" badge from ever showing for a server that
  // ExecuteTaskUseCase already unconditionally excludes from
  // distribution.
  const targetServerType = serverRepo.findByName(serverName)?.type;
  const distributeCode = targetServerType === 'local' ? false : requestedDistributeCode;
  // A Windows agent cannot be the target of the code distribution (#464): turning it on is refused (501 unsupported_os) before anything is
  // saved. A request that leaves the value as it is (a branch saved on a row that already has it) goes through, and a run on such a row refuses.
  if (distributeCode && !existingRow?.distributeCode) {
    const distributionTarget = serverRepo.findByName(serverName);
    if (distributionTarget) assertHostFeature(transportFactory.hostProfileFor(distributionTarget), 'codeDistribution', 'Distributing code to a server (distribute_code)');
  }
  // distribution_repository_id: same "key absent preserves, key present
  // (incl. explicit null) sets" semantics as working_directory/branch/
  // distribute_code above — a client that PUTs only { distribute_code }
  // must not silently wipe an already-configured distribution target.
  // Validated the same way distribute_code is validated above: a
  // declared `number | null` contract must reject other JSON types
  // (e.g. `"5"`, `{}`, `true`) rather than silently coercing them.
  if (
    body.distribution_repository_id !== undefined &&
    body.distribution_repository_id !== null &&
    typeof body.distribution_repository_id !== 'number'
  ) {
    return refused({ error: 'distribution_repository_id must be a number or null' });
  }
  const requestedDistributionRepositoryId = 'distribution_repository_id' in body
    ? (body.distribution_repository_id ?? null)
    : (existingRow?.distributionRepositoryId ?? null);
  // A distribution target must belong to THIS project — otherwise a
  // caller could point distribution at another project's repository
  // (and, since hub-代行 distribution uses the repository's own stored
  // token, effectively exfiltrate that other project's git credentials
  // onto a server it has no relationship to).
  if (requestedDistributionRepositoryId !== null && !project.repositories.some((r) => r.id === requestedDistributionRepositoryId)) {
    return refused({ error: 'distribution_repository_id must reference a repository belonging to this project' });
  }
  return {
    save: {
      projectId,
      serverName,
      workingDirectory,
      branch,
      tmuxSession,
      inputPolicy,
      distributeCode,
      distributionRepositoryId: requestedDistributionRepositoryId,
    },
  };
}
