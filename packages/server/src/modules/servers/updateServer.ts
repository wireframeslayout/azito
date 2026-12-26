import type { RouteResponse } from '@azito/contract';
import type { IServerRepository, ServerConfig } from './Server';
import type { TransportFactory } from './transport/TransportFactory';
import type { AgentHostRecorder } from './agent-deploy/AgentHostRecorder';
import type { HarnessInstaller } from './agent-deploy/HarnessInstaller';
import type { IWindowRepository } from '../windows/SqliteWindowRepository';
import type { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';
import type { AuditLogService } from '../../shared/audit/AuditLogService';
import { recordAuditBestEffort } from '../../shared/audit/recordAuditBestEffort';
import { OPERATOR_PRINCIPAL, type Principal } from '../../shared/auth/Principal';
import { assertHostFeature } from '../../shared/os/hostFeature';
import { parseMuxInput } from './muxInput';
import { checkIsolationBlockers as checkIsolationBlockersFor } from './isolationBlockers';
import { redactSecrets } from './redactSecrets';
import { runningConversationsRefusal, type ServerConversationsPort } from './ServerConversationsPort';

/** What `PUT /api/servers/:name` changes a server with. Run under the server's lock. */
export interface UpdateServerDeps {
  serverRepo: IServerRepository;
  transportFactory: TransportFactory;
  agentHostRecorder: AgentHostRecorder;
  harnessInstaller?: HarnessInstaller;
  windowRepo: IWindowRepository;
  muxDriverRegistry: MuxDriverRegistry;
  webhookToken: string;
  uiToken: string;
  harnessPrefix: string;
  auditLogService?: AuditLogService;
  scopedAuthEnabled: boolean;
  onMuxChanged?: (change: { previous: ServerConfig; next: ServerConfig }) => void;
  notifyServerChanged: (previous: ServerConfig) => void;
  conversations?: ServerConversationsPort;
}

/** What the route sends: the saved answer, or a refusal with its status. */
export type UpdateServerAnswer =
  | { saved: RouteResponse<'PUT /api/servers/:name'>; refusal?: never }
  | { refusal: { status: number; body: unknown }; saved?: never };

const refused = (status: number, body: unknown): UpdateServerAnswer => ({ refusal: { status, body } });

export async function updateServer(deps: UpdateServerDeps, name: string, rawBody: unknown, principal: Principal | undefined): Promise<UpdateServerAnswer> {
  const {
    serverRepo, transportFactory, agentHostRecorder, harnessInstaller, windowRepo, muxDriverRegistry, webhookToken, uiToken,
    harnessPrefix, auditLogService, scopedAuthEnabled, onMuxChanged, notifyServerChanged, conversations,
  } = deps;

  // Issue #29 review, Important finding 1: a false->true isolation_intent
  // transition must actually purge a previously-distributed operator token
  // from the target server, not just flip the DB flag — otherwise a server
  // labeled "isolated" can still be holding a live full-access token. Runs
  // the same HarnessInstaller.install() path the harness/install route uses,
  // forcing isolationIntent:true (withholds --ui-token, forces
  // --purge-operator-token — see HarnessInstaller.ts / setup.sh). This is
  // best-effort by design: "intent is a declaration, verification is the
  // doctor's job" (a later task) means a cleanup failure here must NOT fail
  // the PUT or silently pretend the server is clean — it's recorded honestly
  // in isolation_report so the UI can surface it instead of faking safety.
  // Issue #29 review, Important finding 2: returns the cleanup outcome so
  // the PUT handler can surface it to the caller as `isolationCleanup` —
  // previously this result was recorded ONLY in isolation_report (a
  // detail-only, list-excluded field with no route to read it back), so an
  // operator declaring isolation had no way to learn a purge had silently
  // failed short of inspecting the DB directly.
  async function attemptIsolationCleanup(serverName: string, principal: Principal): Promise<'done' | 'failed' | 'skipped'> {
    const at = new Date().toISOString();
    // Issue #29 review, Important finding 3: `kind: 'cleanup'` distinguishes
    // this synchronous remote-token-purge outcome from the isolation
    // doctor's future `kind: 'verification'` writes to the same column —
    // see Server.ts's isolationReport doc comment.
    let report: Record<string, unknown>;

    if (!harnessInstaller) {
      report = { kind: 'cleanup', cleanup: 'skipped', reason: 'harness_installer_unavailable', at };
    } else {
      const srv = serverRepo.findByName(serverName);
      const sshHost = srv?.sshHost || srv?.host;
      if (!srv || !sshHost) {
        report = { kind: 'cleanup', cleanup: 'skipped', reason: 'no_ssh_host', at };
      } else {
        try {
          const result = await harnessInstaller.install(sshHost, {
            hostProfile: transportFactory.hostProfileFor(srv),
            webhookToken,
            uiToken,
            serverName: srv.name,
            prefix: harnessPrefix,
            isolationIntent: true,
          });
          report = result.success
            ? { kind: 'cleanup', cleanup: 'done', at }
            : { kind: 'cleanup', cleanup: 'failed', error: result.error ? redactSecrets(result.error) : result.error, at };
        } catch (err: unknown) {
          report = { kind: 'cleanup', cleanup: 'failed', error: redactSecrets((err as Error).message), at };
        }
      }
    }

    // Review round (Important finding 4): writes to isolation_cleanup_report
    // — a column dedicated to cleanup outcomes, split from isolation_report
    // (now verification-only) so a doctor run can never clobber a settled
    // cleanup result or vice versa. See Server.ts's isolationCleanupReport /
    // isolationReport doc comments.
    serverRepo.updateIsolationCleanupReport?.(serverName, JSON.stringify(report));
    recordAuditBestEffort(auditLogService, {
      actorClass: principal.class,
      actorId: principal.id,
      event: 'server.isolation_intent.cleanup_attempted',
      detail: { serverName, ...report },
    });
    return report.cleanup as 'done' | 'failed' | 'skipped';
  }

  // Issue #29 review (final pass), Important finding 2: a true->true PUT
  // (isolationIntent already true, requested again unchanged) used to be a
  // complete no-op — including when the ORIGINAL false->true transition's
  // cleanup never actually completed (crashed mid-attempt, or genuinely
  // failed/was skipped). That left the row stuck at
  // `isolation_intent=1` with a report that never resolves to "done", and
  // nothing ever retries it: the operator's only way to notice was reading
  // `isolation_report` directly. A true->true request now re-attempts
  // cleanup unless the last recorded outcome was already `'done'` — a
  // malformed/unparseable report is treated the same as "not done" (retry),
  // since there is no report content that can be trusted as a completed
  // cleanup other than an explicit `cleanup: 'done'`.
  function isolationCleanupNeedsRetry(reportJson: string | null): boolean {
    if (!reportJson) return true;
    try {
      // Issue #29 review, Nit finding 3: `cleanup === 'done'` alone is not
      // enough — a future `kind: 'verification'` report from the isolation
      // doctor (see attemptIsolationCleanup's doc comment above and
      // Server.ts's isolationReport doc comment) could plausibly carry an
      // unrelated `cleanup`-shaped field of its own. Only a report that is
      // BOTH this route's own `kind: 'cleanup'` AND `cleanup: 'done'` counts
      // as a settled cleanup; anything else (wrong kind, missing kind,
      // cleanup !== 'done') is treated as not-done and retried.
      const parsed = JSON.parse(reportJson) as { kind?: unknown; cleanup?: unknown };
      return !(parsed.kind === 'cleanup' && parsed.cleanup === 'done');
    } catch {
      return true;
    }
  }

  // Issue #29 review, Important finding 1 (this pass): the risky-window /
  // live-tmux-session checks that guard a false->true isolation_intent
  // transition (originally inline in the PUT handler below) must ALSO guard
  // a true->true cleanup RETRY (isolationCleanupNeedsRetry() above returning
  // true) — a failed/interrupted cleanup being retried is, from the "is it
  // safe to declare this server clean" standpoint, exactly the same
  // operation as the original false->true attempt: it still calls
  // attemptIsolationCleanup(), which still purges the remote operator token
  // and still results in `isolation_report` recording an outcome the UI
  // treats as a completed check. A window/session that appeared AFTER the
  // original (failed) attempt — possibly one that sourced the very
  // credentials the original cleanup was trying to purge — must block the
  // retry exactly as it would block a fresh false->true transition. Both
  // call sites now share this single implementation instead of the gate
  // living inline in only one of them, which is what let the retry path
  // silently skip it in the first place.
  const checkIsolationBlockers = (serverName: string, srv: ServerConfig) =>
    checkIsolationBlockersFor({ windowRepo, muxDriverRegistry, conversations }, serverName, srv);

  const srv = serverRepo.findByName(name);
  if (!srv) return refused(404, { error: 'Server not found' });
  const { type, host, agentPort, agentToken, sshHost, muxRuntime: putMuxRuntime, defaultMux: putDefaultMux, isolationIntent } = rawBody as {
    type?: string; host?: string; agentPort?: number; agentToken?: string; sshHost?: string; muxRuntime?: string; defaultMux?: string; isolationIntent?: boolean;
  };
  // Only these two are read back (`SqliteServerRepository`): any other stored type takes the server out of every list.
  if (type !== undefined && type !== 'local' && type !== 'agent') return refused(400, { error: 'Type must be "local" or "agent"' });
  // A server that stops being an agent leaves its conversations' runners out of reach: ended first, as before a removal.
  if (srv.type === 'agent' && type !== undefined && type !== 'agent') {
    const working = await conversations?.release(srv) ?? [];
    if (working.length > 0) return refused(409, runningConversationsRefusal(working));
  }
  const muxInput = parseMuxInput({ defaultMux: putDefaultMux, muxRuntime: putMuxRuntime });
  if (!muxInput.ok) return refused(400, { error: muxInput.error });
  // A host without tmux (Windows) cannot be switched to it: answered with the reason (501 unsupported_os), like the other tmux operations.
  if (muxInput.defaultMux === 'tmux') assertHostFeature(transportFactory.hostProfileFor(srv), 'tmux', 'Using tmux');
  const effectiveMuxRuntime = muxInput.muxRuntime ?? srv.muxRuntime;
  const effectiveDefaultMux = muxInput.defaultMux ?? srv.defaultMux;
  // Issue #29 review, Important finding 2: isolationIntent must be an
  // actual boolean, not merely truthy — `"false"` (a string) is truthy
  // in JS and would otherwise be persisted as `true` by
  // serverRepo.updateIsolationIntent (which trusts its caller to have
  // already validated the type). Runtime-checked here because this
  // value crosses the HTTP boundary as untyped JSON; the `boolean`
  // annotation on the destructured body above is a compile-time-only
  // assertion that does not survive `rawBody as {...}`.
  if (isolationIntent !== undefined && typeof isolationIntent !== 'boolean') {
    return refused(400, { error: 'isolationIntent must be a boolean' });
  }
  // isolation_intent is only meaningful for agent servers (Issue #29
  // design v2): a "local" server always shares the hub process's own
  // credential store, so declaring it "isolated" would be a lie the
  // credential-distribution gates (TaskPaneEnvironmentService,
  // HarnessInstaller) could never actually honor. Reject DECLARING
  // isolation (isolationIntent: true) for a non-agent effective type at
  // the API boundary rather than silently accepting and ignoring it.
  //
  // Issue #29 review, Important finding 1: explicitly setting
  // isolationIntent: false alongside a type change to 'local' is NOT
  // rejected here (unlike the `true` case above) — it's the one
  // combination a caller trying to undo isolation on a
  // type-transitioning server needs to be able to send, and the old
  // code rejected it purely because isolationIntent was present at all
  // when effectiveType !== 'agent', with no way to explicitly express
  // "and clear it too" in the same request.
  const effectiveType = (type || srv.type) as 'local' | 'agent';
  if (effectiveType !== 'agent' && isolationIntent === true) {
    return refused(400, { error: 'isolationIntent is only settable for agent servers' });
  }
  // A Windows agent cannot be declared isolated (#464): the credential cleanup that goes with the declaration
  // (attemptIsolationCleanup) is built for a Unix agent only, so the change to true is refused here, before anything is
  // touched. A request that leaves the value as it is (a mux setting saved on a server that already has it) goes through.
  if (isolationIntent === true && !srv.isolationIntent) assertHostFeature(transportFactory.hostProfileFor(srv), 'isolation', 'Declaring a server isolated (isolationIntent)');
  // Issue #29 review, Critical finding 1: a false->true isolation_intent
  // transition previously only cleaned up the persisted operator-token
  // config (HarnessInstaller purge via attemptIsolationCleanup below) —
  // it never checked whether a window on this server might already be
  // running with a credential-bearing environment already injected into
  // its live process (AZITO_UI_TOKEN / AZITO_AGENT_TOKEN / AZITO_SECRET_*
  // — see TaskPaneEnvironmentService). That pane keeps holding the old
  // credentials in its environment for as long as it runs, regardless of
  // what the DB says. Draining/recreating those panes automatically is
  // too complex to do safely here, so this fails closed instead: reject
  // the transition with 409 while any window row is registered for this
  // server that could have received credentials (window_type='agent', or
  // any task-owned window — TaskPaneEnvironmentService injects into both
  // primary and secondary task windows, not just the primary one).
  // Liveness is NOT verified against tmux (a real "is this pane still
  // running" check is costly and, more importantly, a false negative
  // here would silently defeat the whole gate) — presence of the DB row
  // alone is treated as "may still be live", which is the conservative
  // direction to be wrong in.
  // Issue #29 review (6th pass), Important finding 2: the risky-window /
  // live-session checks just below inspect the server's CURRENT
  // connection info (srv.host / srv.sshHost / agentPort / agentToken —
  // read via `srv`, fetched before this PUT's own serverRepo.update()
  // runs), while a false->true transition's cleanup
  // (attemptIsolationCleanup) re-fetches the row AFTER the update and
  // therefore purges against whatever connection info THIS SAME request
  // just wrote. Accepting both a connection-info change and a
  // false->true transition in one PUT would inspect one endpoint and
  // clean up a different one — a credential-bearing session on the NEW
  // endpoint would never be checked, and the DB would still end up
  // marked isolated. Reject the combination outright; the caller must
  // confirm the connection target in one PUT, then declare isolation in
  // a follow-up PUT once the check/cleanup can agree on which endpoint
  // they're both looking at.
  // Issue #29 review (7th pass), Important finding 2: a `type`
  // (local<->agent) change is just as much an "endpoint the check/cleanup
  // could disagree about" as host/sshHost/agentPort/agentToken — a
  // local->agent switch changes which transport (and therefore which live
  // pane/session set) is being inspected. `muxRuntime` is intentionally
  // excluded: it selects which local mux driver to
  // talk to on the SAME server — a runtime configuration, not a network
  // endpoint change. The isolation guard exists to prevent endpoint
  // substitution; changing the mux driver does not change the server
  // identity or connection credentials.
  const connectionInfoChanged =
    (type !== undefined && effectiveType !== srv.type) ||
    (host !== undefined && host !== srv.host) ||
    (sshHost !== undefined && sshHost !== srv.sshHost) ||
    (agentPort !== undefined && agentPort !== srv.agentPort) ||
    (agentToken !== undefined && agentToken !== srv.agentToken);
  // Issue #29 review (8th pass), Critical finding 1: the check just below
  // used to fire ONLY on a false->true transition combined with a
  // connection change (isolationIntent === true && isolationIntent !==
  // srv.isolationIntent) — an ALREADY-isolated server
  // (srv.isolationIntent === true) sending a PUT that omits
  // isolationIntent entirely (or repeats true) sailed straight past it
  // and could freely change host/sshHost/agentPort/agentToken/type.
  // isolation_report (the cleanup outcome shown in the UI)
  // still describes the OLD endpoint, but the row now points at a NEW
  // one — the "done" cleanup report reads as a guarantee about an
  // endpoint it never actually inspected.
  //
  // Issue #29 review (12th pass), Important finding 3: `effectiveIsolationIntent`
  // (the intent THIS PUT would leave in place) alone let a single
  // request combine a connection change with an explicit
  // `isolationIntent: false` — srv.isolationIntent was true,
  // this PUT sets it to false, so effectiveIsolationIntent === false and
  // the ORIGINAL guard here never fired. `serverRepo.update()`
  // (connection info) and `serverRepo.updateIsolationIntent()` (below)
  // are two separate SQLite statements, not one transaction — a crash
  // between them left the row isolated=true with the NEW connection info
  // already committed but isolation_report still describing the OLD
  // one, exactly the disagreement this whole check exists to prevent.
  // Also checking `srv.isolationIntent` (the CURRENTLY PERSISTED value,
  // before this request) closes that gap WITHOUT reopening the
  // false->true/true->true cases `effectiveIsolationIntent` already
  // covers: reject whenever EITHER the row was isolated before this
  // request OR this request would leave it isolated. The only
  // connection-info change ever accepted is therefore one where
  // isolation was already off before this request AND stays off (or
  // isn't agent-typed) after it — the caller must send a first PUT that
  // ONLY disables isolation (`isolationIntent: false`, no connection
  // fields), let it commit, then send a second PUT with the connection
  // change (srv.isolationIntent is false by then, so neither half of
  // this OR applies).
  const effectiveIsolationIntent = isolationIntent !== undefined ? isolationIntent : srv.isolationIntent;
  if (effectiveType === 'agent' && (srv.isolationIntent === true || effectiveIsolationIntent === true) && connectionInfoChanged) {
    return refused(400, {
      error: 'isolation_intent_blocks_connection_change',
      message: '隔離が有効なサーバーの接続先情報は変更できません。先に隔離を無効化（isolationIntent: false のみを指定した PUT）を単独で送信して反映させてから、接続先の変更を別の PUT で送信してください。',
    });
  }
  // Issue #29 Step 2 C-1: a false->true isolation_intent transition
  // (`isNewDeclaration` below), and a true->true PUT that would re-enter
  // the cleanup attempt because the last recorded outcome never settled
  // at 'done' (`isRetryEntry` — same criterion as
  // isolationCleanupNeedsRetry's own callers further below), must both
  // be rejected outright while the hub is still in scoped-auth compat
  // mode. In compat mode the API authorization gate in buildServer.ts's
  // onRequest hook only records `route_auth.would_deny` and lets the
  // request through — a task principal is operator-equivalent for every
  // route — so a server labeled "isolated" here would describe a
  // stronger guarantee (layer 3 fails closed on credential
  // distribution, but layer 3 alone) than what the system as a whole
  // actually enforces. Explicitly setting `isolationIntent: false`
  // (disabling isolation) is never blocked by this — undoing a
  // declaration is always safe regardless of scoped-auth state, matching
  // the identical asymmetry the type-change auto-clear above already
  // relies on.
  if (effectiveType === 'agent' && isolationIntent === true) {
    const isNewDeclaration = isolationIntent !== srv.isolationIntent;
    const isRetryEntry = !isNewDeclaration && srv.isolationIntent === true && isolationCleanupNeedsRetry(srv.isolationCleanupReport);
    if ((isNewDeclaration || isRetryEntry) && !scopedAuthEnabled) {
      return refused(409, {
        error: 'isolation_intent_requires_scoped_auth',
        message:
          '隔離実行を宣言するには scoped auth（AZITO_SCOPED_AUTH）の有効化が必要です。互換モードのままでは、' +
          'この隔離宣言が実態より安全であるかのように見えてしまいます。手順: 1) `azito auth doctor` を実行しすべての検査が ' +
          'green になることを確認する → 2) `AZITO_SCOPED_AUTH=1` を設定してハブを再起動する → 3) `azito token rotate` を実行する。' +
          'この手順を終えてから、改めて隔離を宣言してください。',
      });
    }
  }
  // Issue #29 review (4th pass), Critical finding 1: the DB `windows`
  // table only covers windows AZITO itself created and is still
  // tracking — it says nothing about a session a human (or another
  // process) created directly on this server via the generic tmux
  // session/window/pane routes (`modules/tmux/routes/sessions.ts`),
  // which — before this same review round's fix to those routes —
  // could have injected AZITO_UI_TOKEN into a live pane with no
  // corresponding `windows` row at all. A live tmux session is
  // therefore an independent signal from the DB check above, checked
  // in addition to it, not instead of it. Listing failure is treated
  // the same conservative way as the DB check: unable to prove the
  // server is clean means fail closed (409), not fail open. (Extracted
  // into checkIsolationBlockers() above so the true->true retry branch
  // below can share the exact same gate — see that function's doc
  // comment.)
  if (effectiveType === 'agent' && isolationIntent === true && isolationIntent !== srv.isolationIntent) {
    const blocked = await checkIsolationBlockers(name, srv);
    if (blocked) return refused(blocked.status, blocked.body);
  }
  // Issue #29 review, Important finding 2: set only when
  // attemptIsolationCleanup actually runs in this request (see below) —
  // stays undefined, and therefore omitted from the response, otherwise.
  let isolationCleanup: 'done' | 'failed' | 'skipped' | undefined;
  try {
    // Issue #29 review, Important finding 1: when the effective type is
    // no longer 'agent' AND the row was previously isolated, the
    // connection-info write and the isolation-intent auto-clear below
    // must land in the SAME SQLite transaction — two separate statements
    // left a crash-between-them window where the row could end up with
    // the NEW type but the OLD isolation_intent=1 still set. Routed
    // through `updateWithIsolationClear` (falls back to the previous
    // two-call sequence only for `IServerRepository` test doubles that
    // don't implement it — production always uses
    // `SqliteServerRepository`, which does).
    const needsIsolationAutoClear = effectiveType !== 'agent' && srv.isolationIntent;
    if (needsIsolationAutoClear && serverRepo.updateWithIsolationClear) {
      serverRepo.updateWithIsolationClear(
        name,
        type || srv.type,
        host ?? srv.host ?? undefined,
        agentPort ?? srv.agentPort ?? undefined,
        agentToken ?? srv.agentToken ?? undefined,
        sshHost ?? srv.sshHost ?? undefined,
        effectiveMuxRuntime,
        effectiveDefaultMux,
      );
    } else {
      serverRepo.update(
        name,
        type || srv.type,
        host ?? srv.host ?? undefined,
        agentPort ?? srv.agentPort ?? undefined,
        agentToken ?? srv.agentToken ?? undefined,
        sshHost ?? srv.sshHost ?? undefined,
        effectiveMuxRuntime,
        effectiveDefaultMux,
      );
    }
    // Another type, address or port can be another machine: its OS is read again (from the agent, when it is next reached).
    if ((type !== undefined && effectiveType !== srv.type) || (host !== undefined && host !== srv.host) || (agentPort !== undefined && agentPort !== srv.agentPort)) {
      serverRepo.updateHostProfile(name, null);
      agentHostRecorder.forget(name);
    }
    if (effectiveDefaultMux !== srv.defaultMux || effectiveMuxRuntime !== srv.muxRuntime) {
      onMuxChanged?.({ previous: srv, next: { ...srv, type: effectiveType, muxRuntime: effectiveMuxRuntime, defaultMux: effectiveDefaultMux } });
    }
    if (effectiveType !== 'agent') {
      // Issue #29 review, Important finding 1: an isolation-invariant
      // auto-clear, not a mirror of the request body — a server whose
      // EFFECTIVE type is no longer 'agent' can never legitimately stay
      // isolated (see the rejection above for the reverse direction:
      // declaring isolation on a non-agent type is refused outright).
      // Runs UNCONDITIONALLY when the row was actually isolated,
      // regardless of whether this request even mentioned
      // isolationIntent — a plain `{ type: 'local' }` PUT with no
      // isolationIntent field at all must not leave `isolation_intent=1`
      // stranded on a row TaskPaneEnvironmentService/HarnessInstaller no
      // longer treat as isolatable in the first place (that class of
      // server only ever sees the credential-distribution gates as
      // "agent-type or not", so the previously-isolated intent becomes
      // meaningless dead state, not a preserved decision).
      if (srv.isolationIntent) {
        // Already committed atomically above via updateWithIsolationClear
        // when that method is available; the explicit call here is only
        // reached for the fallback (non-atomic) branch's test doubles.
        if (!serverRepo.updateWithIsolationClear) {
          serverRepo.updateIsolationIntent(name, false);
        }
        recordAuditBestEffort(auditLogService, {
          actorClass: (principal ?? OPERATOR_PRINCIPAL).class,
          actorId: (principal ?? OPERATOR_PRINCIPAL).id,
          event: 'server.isolation_intent.auto_cleared',
          detail: { serverName: name, reason: 'type_no_longer_agent' },
        });
      }
    } else if (isolationIntent !== undefined && isolationIntent !== srv.isolationIntent) {
      // Issue #29 review (3rd pass), Important finding 2: a no-op
      // true->true (or false->false) PUT used to call
      // updateIsolationIntent() unconditionally, which unconditionally
      // clears isolation_verified_at/isolation_report (see that method's
      // doc comment / SqliteServerRepository) even when nothing actually
      // changed. Since cleanup retry is currently only wired for the
      // false->true transition below, a same-value PUT silently erased an
      // existing report with no corresponding retry to regenerate it —
      // the UI's isolation notice would just go blank. Gate the call on
      // an actual value change; false->false is a complete no-op that
      // preserves the existing report (see the true->true branch below
      // for the same-value case in the OTHER direction, which is not a
      // no-op).
      const wasIsolated = srv.isolationIntent;
      serverRepo.updateIsolationIntent(name, isolationIntent);
      if (isolationIntent === true && !wasIsolated) {
        // Issue #29 review, Important finding 1: fire-and-forget would
        // race the response with the DB write it depends on reading
        // back (attemptIsolationCleanup re-fetches the row for its
        // sshHost) and would leave the caller with no way to learn the
        // outcome before the response returns — this is a declared
        // false->true transition, not a hot path, so awaiting it here is
        // the correct tradeoff (matches the design note: cleanup failure
        // must not fail the PUT, but the PUT should reflect a completed
        // attempt).
        isolationCleanup = await attemptIsolationCleanup(name, principal ?? OPERATOR_PRINCIPAL);
      }
    } else if (isolationIntent === true && srv.isolationIntent === true) {
      // Issue #29 review (final pass), Important finding 2: a true->true
      // request — same declared value, so `serverRepo.updateIsolationIntent`
      // is deliberately NOT called (it would reset the report back to the
      // pending marker for no reason, see that method's doc comment) —
      // still retries the cleanup attempt when the last recorded outcome
      // never actually resolved to 'done': a crash between the intent
      // commit and the cleanup write leaves `isolation_report` at the
      // pending marker (or, after startup recovery below runs, `'failed'`
      // with `reason: 'interrupted'`); a genuine remote failure also
      // leaves `'failed'`. Both are exactly the states an operator
      // re-submitting the same "isolate this server" request expects to
      // retry, not silently no-op forever. A `report: 'done'` (the only
      // fully-settled outcome) stays untouched, matching the pre-existing
      // true->true no-op for that case.
      // Issue #29 review, Important finding 2 (this pass): a retry is a
      // fresh attempt to declare the server clean, not a continuation of
      // whatever the original false->true request already checked — a
      // window or live session appearing on the server AFTER that
      // original (failed/interrupted) attempt must block the retry
      // exactly as it would block a brand-new false->true transition,
      // via the same checkIsolationBlockers() gate used above. Without
      // this, a stuck cleanup report gave an operator a "just resubmit
      // the same PUT" retry path that skipped the very safety check the
      // false->true transition itself cannot bypass, and could purge the
      // remote token / record a "done" cleanup report while a
      // credential-bearing pane (possibly sourcing the token this
      // cleanup is trying to purge) was sitting right there.
      if (isolationCleanupNeedsRetry(srv.isolationCleanupReport)) {
        const blocked = await checkIsolationBlockers(name, srv);
        if (blocked) return refused(blocked.status, blocked.body);
        isolationCleanup = await attemptIsolationCleanup(name, principal ?? OPERATOR_PRINCIPAL);
      }
    }
    transportFactory.invalidate(name);
    notifyServerChanged(srv);
    // Issue #29 review, Important finding 2: surfaces the cleanup
    // outcome directly in the PUT response — undefined (field omitted)
    // when no cleanup ran this request, so callers can distinguish "no
    // cleanup was attempted" from an actual result without probing
    // isolation_report separately.
    return { saved: { ok: true, ...(isolationCleanup !== undefined ? { isolationCleanup } : {}) } };
  } catch (err: unknown) {
    return refused(500, { error: (err as Error).message });
  }
}
