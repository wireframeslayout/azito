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

export const runnerRequests = {
  launch: z.object({
    ...scope,
    ref,
    instance: z.number().int().positive(),
    cwd: z.string().min(1),
    args: z.array(z.string()),
    configDir: z.string().nullable(),
    launchSignature: z.string(),
    outputFrom: z.number().int().nonnegative(),
    /** An agent's conversations are started without the hub's tools for now. */
    mcp: z.null(),
    timing: z.object({ idleMs: z.number().positive(), hublessMs: z.number().positive(), maxOutputBytes: z.number().int().positive() }),
  }),
  key: z.object({ ...scope, ref }),
  'claude-home': z.object({}),
  'end-claudes': z.object({ ...known, processes: z.array(z.object({ pid: z.number().int().positive(), startMs: z.number() })).max(1000) }),
  ready: z.object(scope),
  'what-runs': z.object({ ...session, ...known }),
  'open-elsewhere': z.object({ ...session, ...known }),
  'confirm-stopped': z.object({ ...session, ...known, launches: z.array(launchId) }),
  'end-orphans': z.object({ ...session, ...known }),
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
