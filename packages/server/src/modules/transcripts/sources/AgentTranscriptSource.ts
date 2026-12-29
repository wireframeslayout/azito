import type { z } from 'zod';
import { findAttachmentSpans } from '@azito/shared';
import { parseMediaId } from '../media/mediaId';
import { MAX_MEDIA_BYTES, MediaTooLargeError } from '../media/mediaLimits';
import type {
  ConversationSource,
  ListSessionsOptions,
  ReadSessionBeforeResult,
  ReadSessionResult,
  SessionSummary,
  SessionTailState, BackgroundTasks,
  TranscriptSource,
  SubagentSummary,
  TranscriptEntry,
} from './TranscriptSource';
import {
  AGENT_ATTACHMENT_PATH,
  AGENT_MEDIA_NOT_FOUND,
  AGENT_MEDIA_TOO_LARGE,
  AGENT_SESSION_NOT_FOUND,
  AGENT_TRANSCRIPT_UNREADABLE,
  agentFolderSessionPath,
  agentFolderSessionsPath,
  agentSessionPath,
  agentSessionsPath,
  agentSessionExistsSchema,
  agentSessionMetaSchema,
  subagentsResponseSchema,
  agentSessionsResponseSchema,
  readSessionBeforeResultSchema,
  readSessionResultSchema,
  parseAskUserQuestionTail,
  sessionTailStateSchema,
  backgroundTasksSchema,
  type AgentSessionMeta,
} from './agentTranscriptProtocol';

/** エージェントへの GET。届かないときは AgentUnreachableError を投げる（AgentTransport の実装）。 */
export interface AgentJsonClient {
  getJson(path: string, timeoutMs?: number): Promise<{ status: number; body: unknown }>;
  getBytes(path: string, limits: { maxBytes: number; timeoutMs: number }): Promise<{ status: number; bytes: Buffer | null }>;
}

/** エージェントが会話ログ API を持たない（ハブより古い版）。エージェントの更新が必要。 */
export class TranscriptAgentOutdatedError extends Error {
  constructor(readonly serverName: string) {
    super(`Agent server "${serverName}" does not support the transcript API (update the agent)`);
    this.name = 'TranscriptAgentOutdatedError';
  }
}

/** エージェントの応答がスキーマに合わない（形が崩れている、sessionId が UUID でない等）。応答は使わない。 */
export class TranscriptAgentBadResponseError extends Error {
  constructor(readonly serverName: string, readonly path: string) {
    super(`Agent server "${serverName}" returned an invalid response for ${path}`);
    this.name = 'TranscriptAgentBadResponseError';
  }
}

/** The agent may not read the files of the conversation. */
export class TranscriptUnreadableError extends Error {
  constructor(readonly serverName: string) {
    super(`Agent server "${serverName}" may not read the conversation files`);
    this.name = 'TranscriptUnreadableError';
  }
}

/** One picture or file of up to {@link MAX_MEDIA_BYTES} over a tailnet link. */
const MEDIA_TIMEOUT_MS = 60_000;

/** Whether entries from an agent that does not tell pictures and files held one: an attached path, or an image of a tool result. */
function holdsUntoldMedia(entries: readonly TranscriptEntry[]): boolean {
  return entries.some((entry) => entry.blocks.some((block) => (
    (entry.type === 'user' && block.kind === 'text' && findAttachmentSpans(block.text).length > 0)
    || (block.kind === 'tool_result' && block.text.includes('"type":"image"'))
  )));
}

/** A page as it is handed on: the agent's mark is turned into what the screen is told. */
function withMediaMark<T extends { entries: TranscriptEntry[]; media?: true }>(page: T | null): (Omit<T, 'media'> & { mediaUnsupported?: true }) | null {
  if (!page) return null;
  const { media, ...result } = page;
  return !media && holdsUntoldMedia(result.entries) ? { ...result, mediaUnsupported: true } : result;
}

const foldersQuery = (folders: readonly string[] | undefined): string | null => (
  folders?.length ? `folders=${encodeURIComponent(folders.join(','))}` : null
);

/** The bytes the agent gives for `path`; null when it has none there. */
async function fetchMedia(client: AgentJsonClient, serverName: string, path: string): Promise<Buffer | null> {
  const { status, bytes } = await client.getBytes(path, { maxBytes: MAX_MEDIA_BYTES, timeoutMs: MEDIA_TIMEOUT_MS });
  if (status === 200) {
    if (!bytes) throw new MediaTooLargeError();
    return bytes;
  }
  let body: unknown = null;
  try {
    body = bytes && JSON.parse(bytes.toString('utf-8'));
  } catch {
    body = null;
  }
  if (status === 404 && (hasError(body, AGENT_MEDIA_NOT_FOUND) || hasError(body, AGENT_SESSION_NOT_FOUND))) return null;
  if (status === 404) throw new TranscriptAgentOutdatedError(serverName);
  if (status === 413 && hasError(body, AGENT_MEDIA_TOO_LARGE)) throw new MediaTooLargeError();
  if (status === 403 && hasError(body, AGENT_TRANSCRIPT_UNREADABLE)) throw new TranscriptUnreadableError(serverName);
  throw new Error(`Agent server "${serverName}" could not give the media: ${status}${failureReason(body)}`);
}

export function fetchAgentAttachment(client: AgentJsonClient, serverName: string, mediaId: string, folders: readonly string[]): Promise<Buffer | null> {
  if (folders.length === 0) return Promise.resolve(null);
  return fetchMedia(client, serverName, `${AGENT_ATTACHMENT_PATH}?mediaId=${encodeURIComponent(mediaId)}&${foldersQuery(folders)}`);
}

/** 同一セッションに対する meta の連続取得（cwd → mtime → created）を1往復にまとめる短い有効期間。 */
const META_TTL_MS = 1500;

/** The reason an agent gave with a failure (`message`), cut short: the agent host is not trusted. */
function failureReason(body: unknown): string {
  const message = typeof body === 'object' && body !== null ? (body as { message?: unknown }).message : undefined;
  return typeof message === 'string' && message !== '' ? `: ${message.slice(0, 300)}` : '';
}

function hasError(body: unknown, error: string): boolean {
  return typeof body === 'object' && body !== null && (body as { error?: unknown }).error === error;
}

/**
 * 会話ログがエージェントサーバーにある場合の TranscriptSource。パース・探索はエージェント上の
 * TranscriptReader（ハブ自身の local と同じ実装）が行い、ここはその結果を HTTP で受け取るだけ。
 * 差分読み（offset）・後方ページング（before）はそのままエージェントに渡るため、大きな JSONL の全体は
 * 転送されない。
 */
export class AgentTranscriptSource implements TranscriptSource {
  private readonly metaCache = new Map<string, { at: number; meta: AgentSessionMeta | null }>();
  /** 直近の一覧で得た作成時刻。cwd 照合が候補ごとに HTTP を打たずに済む。 */
  private readonly createdMsBySession = new Map<string, number | null>();
  private warnedInvalidQuestionTail = false;

  constructor(
    readonly agentType: string,
    private readonly serverName: string,
    private readonly client: AgentJsonClient,
  ) {}

  async listSubagents(sessionId: string): Promise<SubagentSummary[] | null> {
    const path = `${agentSessionsPath(this.agentType)}/${encodeURIComponent(sessionId)}/subagents`;
    const result = await this.fetchOrNull(path, subagentsResponseSchema);
    return result?.subagents ?? null;
  }

  readSubagent(sessionId: string, agentId: string, offset?: number, before?: number): Promise<ReadSessionResult | ReadSessionBeforeResult | null> {
    const path = `${agentSessionsPath(this.agentType)}/${encodeURIComponent(sessionId)}/subagents/${encodeURIComponent(agentId)}/entries`;
    if (before !== undefined) return this.fetchOrNull(`${path}?before=${before}`, readSessionBeforeResultSchema);
    return this.fetchOrNull(offset === undefined ? path : `${path}?offset=${offset}`, readSessionResultSchema);
  }

  async listSessions(limit?: number, options: ListSessionsOptions = {}): Promise<SessionSummary[]> {
    const params = new URLSearchParams();
    if (limit !== undefined) params.set('limit', String(limit));
    if (options.metadataOnly) params.set('metadata', '1');
    const query = params.size > 0 ? `?${params.toString()}` : '';
    return this.summaries(`${agentSessionsPath(this.agentType)}${query}`, this.createdMsBySession);
  }

  /** A list of the agent's; `createdMs` is left holding the creation time of each. */
  private async summaries(path: string, createdMsOf: Map<string, number | null>): Promise<SessionSummary[]> {
    const body = await this.fetchOk(path, agentSessionsResponseSchema);
    // 要求した agentType 以外のセッションは受け付けない（ハブ側の agentType と取り違えない）。
    if (body.sessions.some((s) => s.agentType !== this.agentType)) throw new TranscriptAgentBadResponseError(this.serverName, path);
    createdMsOf.clear();
    for (const { createdMs, sessionId } of body.sessions) createdMsOf.set(sessionId, createdMs);
    return body.sessions.map(({ createdMs: _createdMs, ...summary }) => summary);
  }

  async readSession(sessionId: string, offset?: number, attachmentFolders?: readonly string[]): Promise<ReadSessionResult | null> {
    const query = [offset === undefined ? null : `offset=${offset}`, foldersQuery(attachmentFolders)].filter(Boolean).join('&');
    const path = agentSessionPath(this.agentType, sessionId, 'entries');
    return withMediaMark(await this.fetchOrNull(query ? `${path}?${query}` : path, readSessionResultSchema));
  }

  async readSessionBefore(sessionId: string, before: number, attachmentFolders?: readonly string[]): Promise<ReadSessionBeforeResult | null> {
    const query = [`before=${before}`, foldersQuery(attachmentFolders)].filter(Boolean).join('&');
    return withMediaMark(await this.fetchOrNull(`${agentSessionPath(this.agentType, sessionId, 'entries')}?${query}`, readSessionBeforeResultSchema));
  }

  readImage(mediaId: string): Promise<Buffer | null> {
    const ref = parseMediaId(mediaId);
    if (ref?.kind !== 'image') return Promise.resolve(null);
    return fetchMedia(this.client, this.serverName, `${agentSessionPath(this.agentType, ref.conversation, 'media')}?mediaId=${encodeURIComponent(mediaId)}`);
  }

  /** The same reads, of a conversation kept in a named configuration folder (Claude Code only). */
  inFolder(configDir: string): ConversationSource {
    const entries = (sessionId: string) => agentFolderSessionPath(sessionId, 'entries-in', configDir);
    const meta = (sessionId: string) => this.fetchOrNull(agentFolderSessionPath(sessionId, 'meta-in', configDir), agentSessionMetaSchema);
    // Of the latest list of this folder, as `getSessionCreatedMs` keeps the default folder's: no request per candidate.
    const createdMs = new Map<string, number | null>();
    const page = (sessionId: string, paging: string | null, folders: readonly string[] | undefined) => (
      [entries(sessionId), paging, foldersQuery(folders)].filter(Boolean).join('&')
    );
    return {
      readSession: async (sessionId, offset, folders) => withMediaMark(
        await this.fetchOrNull(page(sessionId, offset === undefined ? null : `offset=${offset}`, folders), readSessionResultSchema),
      ),
      readSessionBefore: async (sessionId, before, folders) => withMediaMark(
        await this.fetchOrNull(page(sessionId, `before=${before}`, folders), readSessionBeforeResultSchema),
      ),
      readImage: (mediaId) => {
        const ref = parseMediaId(mediaId);
        if (ref?.kind !== 'image') return Promise.resolve(null);
        const path = agentFolderSessionPath(ref.conversation, 'media-in', configDir);
        return fetchMedia(this.client, this.serverName, `${path}&mediaId=${encodeURIComponent(mediaId)}`);
      },
      sessionExists: async (sessionId) => (await this.fetchOrNull(agentFolderSessionPath(sessionId, 'exists-in', configDir), agentSessionExistsSchema)) !== null,
      getSessionMtimeMs: async (sessionId) => (await meta(sessionId))?.mtimeMs ?? null,
      getSessionCreatedMs: async (sessionId) => {
        const listed = createdMs.get(sessionId);
        return listed !== undefined ? listed : (await meta(sessionId))?.createdMs ?? null;
      },
      // Always without previews, which only the list of a screen needs.
      listSessions: async (limit) => this.summaries(agentFolderSessionsPath(configDir, limit), createdMs),
    };
  }

  async getSessionCwd(sessionId: string): Promise<{ cwd: string | null } | null> {
    const meta = await this.getMeta(sessionId);
    return meta ? { cwd: meta.cwd } : null;
  }

  async sessionExists(sessionId: string): Promise<boolean> {
    // 古いエージェントは経路が無い 404（TranscriptAgentOutdatedError）。それ以外の失敗も「無い」にはしない。
    return (await this.fetchOrNull(agentSessionPath(this.agentType, sessionId, 'exists'), agentSessionExistsSchema)) !== null;
  }

  async getSessionMtimeMs(sessionId: string): Promise<number | null> {
    return (await this.getMeta(sessionId))?.mtimeMs ?? null;
  }

  async getSessionCreatedMs(sessionId: string): Promise<number | null> {
    const listed = this.createdMsBySession.get(sessionId);
    if (listed !== undefined) return listed;
    return (await this.getMeta(sessionId))?.createdMs ?? null;
  }

  runningBackground(sessionId: string, since: number): Promise<BackgroundTasks | null> {
    return this.fetchOrNull(`${agentSessionPath(this.agentType, sessionId, 'background')}?since=${Math.floor(since)}`, backgroundTasksSchema);
  }

  async getSessionTailState(sessionId: string, heldToolUseId?: string): Promise<SessionTailState> {
    const query = heldToolUseId === undefined ? '' : `?held=${encodeURIComponent(heldToolUseId)}`;
    const body = await this.fetchOrNull(`${agentSessionPath(this.agentType, sessionId, 'tail')}${query}`, sessionTailStateSchema);
    // セッションが無い場合の契約（TranscriptReader.getSessionTailState）は 'unknown'。
    if (!body) return { state: 'unknown', lastEntryTimestampMs: null };
    const { askUserQuestions: raw, ...state } = body;
    if (raw === undefined) return state;
    const askUserQuestions = parseAskUserQuestionTail(raw);
    if (askUserQuestions === null) {
      this.warnInvalidQuestionTail();
      return state;
    }
    return { ...state, askUserQuestions };
  }

  /** The agent's answer about open questions cannot be used (a bad shape): said once per source, because it is asked for on every poll. */
  private warnInvalidQuestionTail(): void {
    if (this.warnedInvalidQuestionTail) return;
    this.warnedInvalidQuestionTail = true;
    console.warn(`[AgentTranscriptSource] agent "${this.serverName}" returned an invalid askUserQuestions; questions are not closed or recovered from its transcript`);
  }

  private async getMeta(sessionId: string): Promise<AgentSessionMeta | null> {
    const cached = this.metaCache.get(sessionId);
    if (cached && Date.now() - cached.at < META_TTL_MS) return cached.meta;
    const meta = await this.fetchOrNull(agentSessionPath(this.agentType, sessionId, 'meta'), agentSessionMetaSchema);
    this.metaCache.set(sessionId, { at: Date.now(), meta });
    if (this.metaCache.size > 256) this.metaCache.delete(this.metaCache.keys().next().value as string);
    return meta;
  }

  private async fetchOk<S extends z.ZodType>(path: string, schema: S): Promise<z.infer<S>> {
    const { status, body } = await this.client.getJson(path);
    if (status === 404) throw new TranscriptAgentOutdatedError(this.serverName);
    if (status < 200 || status >= 300) throw new Error(`Agent ${path} failed (${status})${failureReason(body)}`);
    return this.parse(path, schema, body);
  }

  /** 200 は本文、セッション不在の 404 は null。経路自体が無い 404（古いエージェント）は TranscriptAgentOutdatedError。 */
  private async fetchOrNull<S extends z.ZodType>(path: string, schema: S): Promise<z.infer<S> | null> {
    const { status, body } = await this.client.getJson(path);
    if (status === 404) {
      if (hasError(body, AGENT_SESSION_NOT_FOUND)) return null;
      throw new TranscriptAgentOutdatedError(this.serverName);
    }
    if (status === 403 && hasError(body, AGENT_TRANSCRIPT_UNREADABLE)) throw new TranscriptUnreadableError(this.serverName);
    if (status < 200 || status >= 300) throw new Error(`Agent ${path} failed (${status})${failureReason(body)}`);
    return this.parse(path, schema, body);
  }

  private parse<S extends z.ZodType>(path: string, schema: S, body: unknown): z.infer<S> {
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new TranscriptAgentBadResponseError(this.serverName, path);
    return parsed.data;
  }
}
