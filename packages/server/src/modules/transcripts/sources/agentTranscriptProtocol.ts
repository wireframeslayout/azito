import { z } from 'zod';
import {
  MAX_ANSWERED_IDS,
  MAX_UNANSWERED_CALLS,
  type ReadSessionBeforeResult,
  type ReadSessionResult,
  type SessionSummary,
  type AskUserQuestionTail,
} from './TranscriptSource';

// ハブ（AgentTranscriptSource）とエージェント（agent/transcriptRoutes.ts）の間の会話ログ API の取り決め。
// エージェントは自マシンの会話ログ（`~/.claude/projects`（CLAUDE_CONFIG_DIR）と Codex のセッション
// ディレクトリ）だけを、agentType と sessionId で指して返す。ファイルパスを受け取るエンドポイントは
// 持たない — 任意パスの読み取りは構造上できない。
//
// エージェントが動くホスト（隔離サーバーを含む）は信用しない前提で、ハブは応答を下のスキーマで必ずパースし、
// 許可したフィールドだけを受け取る（余分なフィールドは捨て、形が崩れた応答は TranscriptAgentBadResponseError）。

export const AGENT_TRANSCRIPT_API_PREFIX = '/api/transcripts';

/** エージェント API の1回の一覧の上限件数（超える指定はここで切れる）。reader の既定（50）に任せる場合は指定しない。 */
export const AGENT_LIST_MAX_LIMIT = 100;

export function agentSessionsPath(agentType: string): string {
  return `${AGENT_TRANSCRIPT_API_PREFIX}/${encodeURIComponent(agentType)}/sessions`;
}

export function agentSessionPath(agentType: string, sessionId: string, leaf: 'meta' | 'entries' | 'tail' | 'exists' | 'media' | 'background'): string {
  return `${agentSessionsPath(agentType)}/${encodeURIComponent(sessionId)}/${leaf}`;
}

/**
 * A Claude Code conversation kept in a named configuration folder of the agent's host. A route of its own, so that an agent
 * that does not know it answers 404 instead of reading its default folder.
 */
export function agentFolderSessionPath(sessionId: string, leaf: 'entries-in' | 'exists-in' | 'meta-in' | 'media-in', configDir: string): string {
  return `${agentSessionsPath('claude')}/${encodeURIComponent(sessionId)}/${leaf}?configDir=${encodeURIComponent(configDir)}`;
}

export function agentFolderSessionsPath(configDir: string, limit: number | undefined): string {
  const params = new URLSearchParams({ configDir });
  if (limit !== undefined) params.set('limit', String(limit));
  return `${agentSessionsPath('claude')}-in?${params.toString()}`;
}

/** Of the images of a record (`media`, `media-in`) and of one attachment. */
export const AGENT_MEDIA_NOT_FOUND = 'media_not_found';
export const AGENT_MEDIA_TOO_LARGE = 'media_too_large';

export const AGENT_ATTACHMENT_PATH = `${AGENT_TRANSCRIPT_API_PREFIX}/attachment`;

/** The attachment folders the hub lets a read see, as one query value. Names only: no path is ever sent. */
export const attachmentFoldersSchema = z.string().max(20_000).regex(/^g\d+-[sw]\d+(,g\d+-[sw]\d+)*$/).transform((value) => value.split(','));

/** 403 body's error: the files are there but the agent may not read them. */
export const AGENT_TRANSCRIPT_UNREADABLE = 'transcript_unreadable';

/** 指定セッションが存在しないときの 404 本文の error。経路自体が無い（古いエージェント）404 と見分けるための印。 */
export const AGENT_SESSION_NOT_FOUND = 'session_not_found';

// ─── Response schemas ───

const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** DB（agent_session_id）や `--resume` に入る値なので、UUID 以外は受け付けない。 */
export const sessionIdSchema = z.string().regex(SESSION_ID_PATTERN);

/** サブエージェントの id。`<session>/subagents/agent-<id>.jsonl` のファイル名になるので、パス区切りやドットは受け付けない。 */
export const subagentIdSchema = z.string().regex(/^[a-zA-Z0-9_-]+$/);
export const subagentsResponseSchema = z.object({ subagents: z.array(z.object({
  id: subagentIdSchema, name: z.string(), description: z.string(), agentType: z.string(),
  model: z.string().nullable(), status: z.enum(['finished', 'unknown']),
  // 古いエージェントは送らない。
  toolUseId: z.string().nullable().default(null), startedAtMs: z.number().finite().nullable().default(null),
})) });

const offsetSchema = z.number().int().nonnegative();
const epochMsSchema = z.number().finite();

const blockSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: z.string() }),
  z.object({ kind: z.literal('thinking'), text: z.string() }),
  z.object({ kind: z.literal('tool_use'), name: z.string(), input: z.string(), truncated: z.boolean(), toolUseId: z.string().optional() }),
  z.object({ kind: z.literal('tool_result'), text: z.string(), truncated: z.boolean(), isError: z.boolean().optional() }),
  z.object({
    kind: z.literal('media'), mediaId: z.string().max(1000), name: z.string(), mediaType: z.string(),
    size: z.number().nonnegative().nullable(), state: z.enum(['ready', 'expired', 'unsupported', 'unreadable']),
    path: z.string().max(4096).optional(),
  }),
]);

const interactionSchema = z.object({
  kind: z.literal('question'),
  source: z.object({ origin: z.literal('tool'), name: z.string() }),
  fields: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      input: z.enum(['select', 'multiselect', 'text']),
      options: z.array(z.object({ value: z.string(), label: z.string(), description: z.string().optional() })).optional(),
    }),
  ),
  outcome: z.enum(['answered', 'declined']).optional(),
  answers: z.array(z.object({ fieldId: z.string(), value: z.string() })).optional(),
});

const entrySchema = z.object({
  uuid: z.string(),
  type: z.enum(['user', 'assistant', 'system', 'tool', 'other', 'interrupted', 'command', 'interaction']),
  timestamp: z.string().nullable(),
  blocks: z.array(blockSchema),
  commandName: z.string().optional(),
  model: z.string().optional(),
  interaction: interactionSchema.optional(),
  systemKind: z.enum(['task_notification', 'peer_message', 'compact_summary', 'inserted']).optional(),
  peerName: z.string().optional(),
  messageId: z.string().optional(),
  turnEnd: z.literal(true).optional(),
});

/** pendingInteraction / pendingQuestion はハブが InteractionMonitor から付けるもので、エージェントからは受け取らない（除かれる）。 */
/** Sent by an agent that tells the pictures and files of a conversation; one that does not is too old to. */
const mediaMark = z.literal(true).optional();

export const readSessionResultSchema = z.object({
  media: mediaMark,
  entries: z.array(entrySchema),
  nextOffset: offsetSchema,
  truncated: z.boolean(),
  startOffset: offsetSchema,
  hasOlder: z.boolean(),
}) satisfies z.ZodType<ReadSessionResult>;

export const readSessionBeforeResultSchema = z.object({
  media: mediaMark,
  entries: z.array(entrySchema),
  prevOffset: offsetSchema,
  hasOlder: z.boolean(),
}) satisfies z.ZodType<ReadSessionBeforeResult>;

const askUserQuestionTailSchema = z.object({
  answeredIds: z.array(z.string().max(200)).max(MAX_ANSWERED_IDS),
  unanswered: z.array(z.object({ toolUseId: z.string().max(200), input: z.unknown() })).max(MAX_UNANSWERED_CALLS),
  truncated: z.boolean(),
  held: z.enum(['answered', 'unanswered', 'unknown']).optional(),
}) satisfies z.ZodType<AskUserQuestionTail>;

/** What the version before `truncated` reported: the lists, but not whether they were cut. Read like a cut list (an absence from it ends nothing). */
const uncutUnknownAskUserQuestionTailSchema = askUserQuestionTailSchema.omit({ truncated: true });

/** What an agent from before `unanswered` reported (`open`, the last call without a result): only the answered IDs are of use. */
const legacyAskUserQuestionTailSchema = z.object({ answeredIds: z.array(z.string().max(200)).max(MAX_ANSWERED_IDS) });

/**
 * The `askUserQuestions` of an agent's tail, read as the current shape, or as the previous one (the lists without `truncated`, read as cut), or as the older one with only `answeredIds` (they still close a
 * question; nothing is opened or recovered from the older `open`, so `unanswered` is null). Anything else, including a current-shaped
 * answer that does not validate, is `null` and the caller says so rather than going on as if the agent had said nothing.
 */
export function parseAskUserQuestionTail(raw: unknown): AskUserQuestionTail | null {
  const current = askUserQuestionTailSchema.safeParse(raw);
  if (current.success) return current.data;
  const previous = uncutUnknownAskUserQuestionTailSchema.safeParse(raw);
  if (previous.success && !(typeof raw === 'object' && raw !== null && 'truncated' in raw)) return { ...previous.data, truncated: true };
  if (typeof raw !== 'object' || raw === null || 'unanswered' in raw) return null;
  const legacy = legacyAskUserQuestionTailSchema.safeParse(raw);
  return legacy.success ? { answeredIds: legacy.data.answeredIds, unanswered: null, truncated: true } : null;
}

export const backgroundTasksSchema = z.object({
  running: z.array(z.string().max(200)),
  unidentified: z.boolean(),
  midTurn: z.boolean(),
});

export const sessionTailStateSchema = z.object({
  state: z.enum(['in_progress', 'terminal_interrupted', 'terminal_local', 'terminal_final', 'unknown']),
  lastEntryTimestampMs: epochMsSchema.nullable(),
  // Read by `parseAskUserQuestionTail`: a bad one must be reported, not thrown away with the whole tail state.
  askUserQuestions: z.unknown().optional(),
});

/** `GET .../sessions/:id/meta`。TranscriptReader の getSessionCwd / getSessionMtimeMs / getSessionCreatedMs を1往復にまとめたもの。 */
export const agentSessionMetaSchema = z.object({
  cwd: z.string().nullable(),
  mtimeMs: epochMsSchema.nullable(),
  createdMs: epochMsSchema.nullable(),
});
export type AgentSessionMeta = z.infer<typeof agentSessionMetaSchema>;

/** `GET .../sessions/:id/exists`（会話ファイルがある場合の 200）。無いときは session_not_found の 404、探索が壊れたときは 5xx。 */
export const agentSessionExistsSchema = z.object({ exists: z.literal(true) });

/** 一覧の1件。ハブの cwd 照合が候補ごとに作成時刻を引き直さずに済むよう、作成時刻を添える。 */
const agentSessionSummarySchema = z.object({
  sessionId: sessionIdSchema,
  agentType: z.string(),
  projectDir: z.string(),
  cwd: z.string().nullable(),
  mtimeMs: epochMsSchema,
  sizeBytes: z.number().finite().nonnegative(),
  preview: z.string(),
  createdMs: epochMsSchema.nullable(),
}) satisfies z.ZodType<SessionSummary & { createdMs: number | null }>;

export const agentSessionsResponseSchema = z.object({
  sessions: z.array(agentSessionSummarySchema),
});
export type AgentSessionsResponse = z.infer<typeof agentSessionsResponseSchema>;
