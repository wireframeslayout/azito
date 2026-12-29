import { z } from 'zod';

// What the hub and an agent server say to each other about session runners (`/api/runners/<op>` and `/ws?mode=runner`). The
// runner's files live on the agent's machine; the hub decides, the agent only does what it is asked there.

export const RUNNER_ROUTES_PREFIX = '/api/runners';
export const RUNNER_RELAY_MODE = 'runner';
/** The relay closes with this when nothing listens where the runner of that start would. */
export const RUNNER_RELAY_NO_RUNNER = 4404;

/** Which conversations' files: of one hub installation, of one database generation. It names folders, so it is checked. */
const scope = { hubId: z.uuid(), dbGeneration: z.number().int().positive() };
const sessionId = z.number().int().positive();
const session = { ...scope, sessionId };
const generation = z.number().int().nonnegative();
const ref = z.object({ sessionId, sessionGeneration: generation });
const launchId = z.object({ generation, instance: z.number().int().positive() });
/** Every conversation ID `claude` may carry on its command line; only the hub knows them. */
const known = { conversationIds: z.array(z.string()) };
/**
 * As `sessions.harness` names it; decides how processes are told apart and what is started. Not sent by a hub from before
 * it: Claude Code. An agent from before it drops the field.
 */
const named = { harness: z.string().min(1).max(64).optional() };

export const runnerRequests = {
  launch: z.object({
    ...scope,
    ...named,
    ref,
    instance: z.number().int().positive(),
    cwd: z.string().min(1),
    args: z.array(z.string()),
    configDir: z.string().nullable(),
    /** As the hub gives a window of this machine; only its own names (`LaunchRequest.env`). */
    env: z.record(z.string().regex(/^AZITO_[A-Z_]+$/), z.string().max(4_000)),
    launchSignature: z.string(),
    outputFrom: z.number().int().nonnegative(),
    /** Not sent by a hub from before it. */
    schedulesUnknown: z.boolean().default(false),
    /** The key is in `config`: nothing of the hub's tools is put into the environment of an agent's conversation. */
    mcp: z.object({ config: z.string().max(10_000), env: z.object({}).strict(), directHost: z.string() }).nullable(),
    timing: z.object({ idleMs: z.number().positive(), hublessMs: z.number().positive(), hublessWorkMs: z.number().positive().optional(), maxOutputBytes: z.number().int().positive() }),
  }),
  key: z.object({ ...scope, ref }),
  'claude-home': z.object({}),
  /** Asked before a harness that not every agent runs is started; an agent without the route is too old for it. */
  'harness-home': z.object({ harness: z.string().min(1).max(64) }),
  'reach-hub': z.object({ url: z.string().url() }),
  'write-cli-tools': z.object({ ...session, content: z.string().max(10_000) }),
  'end-claudes': z.object({ ...named, ...known, processes: z.array(z.object({ pid: z.number().int().positive(), startMs: z.number() })).max(1000) }),
  ready: z.object(scope),
  'what-runs': z.object({ ...session, ...named, ...known }),
  'open-elsewhere': z.object({ ...session, ...named, ...known }),
  'confirm-stopped': z.object({ ...session, ...named, ...known, launches: z.array(launchId) }),
  'end-orphans': z.object({ ...session, ...named, ...known }),
  probe: z.object(session),
  stop: z.object({ ...session, ifIdle: z.boolean() }),
  remove: z.object(session),
  stored: z.object(scope),
  started: z.object({ ...scope, ref, instance: z.number().int().positive() }),
  output: z.object({ ...scope, ref, afterSeq: z.number().int().nonnegative() }),
  ledger: z.object({ ...scope, ref }),
  'error-text': z.object({ ...scope, ref }),
} as const;

export type RunnerOp = keyof typeof runnerRequests;
export type RunnerRequest<K extends RunnerOp> = z.infer<(typeof runnerRequests)[K]>;

export const runnerRelayQuery = z.object({
  hubId: scope.hubId,
  dbGeneration: z.coerce.number().int().positive(),
  sessionId: z.coerce.number().int().positive(),
  sessionGeneration: z.coerce.number().int().nonnegative(),
  instance: z.coerce.number().int().positive(),
});
export type RunnerRelayQuery = z.infer<typeof runnerRelayQuery>;
