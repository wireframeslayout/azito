import fs from 'node:fs';
import type { FastifyPluginCallback, FastifyReply } from 'fastify';
import type { TranscriptReader } from '../modules/transcripts/sources/TranscriptSource';
import { toolUseIdSchema } from '../modules/notifications/interactionContent';
import {
  AGENT_LIST_MAX_LIMIT,
  AGENT_SESSION_NOT_FOUND,
  AGENT_TRANSCRIPT_API_PREFIX,
  AGENT_TRANSCRIPT_UNREADABLE,
  sessionIdSchema,
  subagentIdSchema,
  type AgentSessionMeta,
  type AgentSessionsResponse,
} from '../modules/transcripts/sources/agentTranscriptProtocol';
import type { HostPlatform } from '../shared/os/hostEnv';
import { invalidWorkingDirectoryReason, isHomeRelativePath } from '../shared/os/hostPath';

export interface AgentTranscriptRoutesOptions {
  /** このエージェントのマシン上の会話ログを読む reader 群（HOME / CLAUDE_CONFIG_DIR はこのプロセスの環境で解決される）。 */
  readers: TranscriptReader[];
  /** This host's OS: what makes a configuration folder the hub names an absolute path. */
  platform: HostPlatform;
  /** The Claude Code reader of a configuration folder the hub names (`entries-in`, `exists-in`). */
  claudeReaderIn(configDir: string): FolderReader;
}

/**
 * 後方ページングの1回あたりの読み取り予算。窓の拡張（巨大行のための最大8窓 = 最大約45MB の同期読み）を無効にし、
 * 改行を探す読み（窓1つ）と本読み（窓1つ）の最大2回、つまり reader の窓（5MB）の2倍 = 約10MB 以内に閉じ込める。
 * エージェントのイベントループ（ターミナル中継・health）を止めないため。読めないほど巨大な行は
 * ページ単位で飛ばされ、hasOlder で続きを辿れる。
 */
const BEFORE_READ_BUDGET = { maxExpandWindows: 1 } as const;

/** 非負整数のクエリ。未指定は undefined、不正値は 'invalid'。 */
function parseNonNegativeInt(raw: string | undefined): number | undefined | 'invalid' {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) return 'invalid';
  return value;
}

type FolderReader = TranscriptReader & Required<Pick<TranscriptReader, 'sessionExists'>>;

type PagingQuery = { offset?: string; before?: string };

function readEntries(reader: TranscriptReader, sessionId: string, { offset: offsetRaw, before: beforeRaw }: PagingQuery, reply: FastifyReply, missing: () => FastifyReply) {
  if (offsetRaw !== undefined && beforeRaw !== undefined) {
    return reply.status(400).send({ error: 'Cannot specify both offset and before' });
  }
  if (beforeRaw !== undefined) {
    const before = parseNonNegativeInt(beforeRaw);
    if (before === 'invalid' || before === undefined) return reply.status(400).send({ error: 'Invalid before' });
    return reader.readSessionBefore(sessionId, before, BEFORE_READ_BUDGET) ?? missing();
  }
  const offset = parseNonNegativeInt(offsetRaw);
  if (offset === 'invalid') return reply.status(400).send({ error: 'Invalid offset' });
  return reader.readSession(sessionId, offset) ?? missing();
}

const unreadable = (reply: FastifyReply) => reply.status(403).send({ error: AGENT_TRANSCRIPT_UNREADABLE });
const notFound = (reply: FastifyReply) => reply.status(404).send({ error: AGENT_SESSION_NOT_FOUND });

/**
 * ハブ向けの会話ログ読み取り API。エージェントのトークン認証（main.ts の onRequest フック）の配下に
 * 登録すること。reader が agentType ごとに決まった場所（`~/.claude/projects` / Codex のセッション
 * ディレクトリ）だけを走査し、sessionId は reader が UUID 形式を検証してから探索するため、リクエストで
 * ファイルパスを指定する手段は無い。例外は `entries-in` / `exists-in` で、ハブが台帳の設定フォルダー（絶対パス）を指定する。
 * その場合も読めるのは `<configDir>/projects/<フォルダー>/<UUID>.jsonl` だけ。読み取りは offset / before による範囲指定で、reader の1回あたりの
 * 上限（5MB）を超えて返さない — 大きな JSONL を毎回全部送らない。
 */
const transcriptRoutes: FastifyPluginCallback<AgentTranscriptRoutesOptions> = (fastify, opts, done) => {
  const { readers } = opts;
  const prefix = `${AGENT_TRANSCRIPT_API_PREFIX}/:agent/sessions`;

  function findReader(agentType: string): TranscriptReader | undefined {
    return readers.find((r) => r.agentType === agentType);
  }

  fastify.get<{ Params: { agent: string }; Querystring: { limit?: string; metadata?: string } }>(prefix, async (request, reply) => {
    const reader = findReader(request.params.agent);
    if (!reader) return reply.status(404).send({ error: 'unknown_agent' });
    const limit = parseNonNegativeInt(request.query.limit);
    if (limit === 'invalid' || limit === 0) return reply.status(400).send({ error: 'Invalid limit' });
    // 件数の指定が無ければ reader の既定（50）。指定があっても AGENT_LIST_MAX_LIMIT まで。metadata=1 は preview を
    // 作らない軽量一覧（cwd 照合用。preview の走査で Codex だと1件 512KB を読むのを避ける）。
    const sessions = reader.listSessions(limit === undefined ? undefined : Math.min(limit, AGENT_LIST_MAX_LIMIT), {
      metadataOnly: request.query.metadata === '1',
    });
    const body: AgentSessionsResponse = {
      sessions: sessions.map((s) => ({ ...s, createdMs: reader.getSessionCreatedMs(s.sessionId) })),
    };
    return body;
  });

  fastify.get<{ Params: { agent: string; id: string } }>(`${prefix}/:id/meta`, async (request, reply) => {
    const reader = findReader(request.params.agent);
    if (!reader) return reply.status(404).send({ error: 'unknown_agent' });
    const cwd = reader.getSessionCwd(request.params.id);
    if (!cwd) return reply.status(404).send({ error: AGENT_SESSION_NOT_FOUND });
    const body: AgentSessionMeta = {
      cwd: cwd.cwd,
      mtimeMs: reader.getSessionMtimeMs(request.params.id),
      createdMs: reader.getSessionCreatedMs(request.params.id),
    };
    return body;
  });

  // 窓の復帰が「会話ファイルがあるか」を確かめる口。reader が探索の失敗を投げるので、500 になる（ハブは「無い」と扱わない）。
  fastify.get<{ Params: { agent: string; id: string } }>(`${prefix}/:id/exists`, async (request, reply) => {
    const reader = findReader(request.params.agent);
    if (!reader?.sessionExists) return reply.status(404).send({ error: 'unknown_agent' });
    if (!sessionIdSchema.safeParse(request.params.id).success) return reply.status(400).send({ error: 'invalid_session_id' });
    let exists: boolean;
    try {
      exists = reader.sessionExists(request.params.id);
    } catch (err) {
      // The reason (EACCES, not a directory, ...) goes to the hub, which puts it in the message of the stopped respawn.
      return reply.status(500).send({ error: 'exists_failed', message: err instanceof Error ? err.message : String(err) });
    }
    if (!exists) return reply.status(404).send({ error: AGENT_SESSION_NOT_FOUND });
    const body: { exists: true } = { exists: true };
    return body;
  });

  fastify.get<{ Params: { agent: string; id: string }; Querystring: PagingQuery }>(`${prefix}/:id/entries`, async (request, reply) => {
    const reader = findReader(request.params.agent);
    if (!reader) return reply.status(404).send({ error: 'unknown_agent' });
    return readEntries(reader, request.params.id, request.query, reply, () => notFound(reply));
  });

  /** The reader of the named folder when the conversation has a file there; otherwise the refusal is sent. */
  function readerInFolder(sessionId: string, configDir: unknown, reply: FastifyReply): FolderReader | null {
    if (!sessionIdSchema.safeParse(sessionId).success) { reply.status(400).send({ error: 'invalid_session_id' }); return null; }
    if (typeof configDir !== 'string' || invalidWorkingDirectoryReason(opts.platform, configDir) || isHomeRelativePath(opts.platform, configDir)) {
      reply.status(400).send({ error: 'invalid_config_dir' });
      return null;
    }
    const reader = opts.claudeReaderIn(configDir);
    try {
      fs.statSync(configDir);
      if (reader.sessionExists(sessionId)) return reader;
      notFound(reply);
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      if (code === 'ENOENT') notFound(reply);
      else if (code === 'EACCES' || code === 'EPERM') unreadable(reply);
      else reply.status(500).send({ error: 'exists_failed', message: err instanceof Error ? err.message : String(err) });
    }
    return null;
  }

  const folderSession = `${AGENT_TRANSCRIPT_API_PREFIX}/claude/sessions/:id`;

  fastify.get<{ Params: { id: string }; Querystring: { configDir?: string } }>(`${folderSession}/exists-in`, async (request, reply) => {
    if (!readerInFolder(request.params.id, request.query.configDir, reply)) return reply;
    const body: { exists: true } = { exists: true };
    return body;
  });

  fastify.get<{ Params: { id: string }; Querystring: PagingQuery & { configDir?: string } }>(`${folderSession}/entries-in`, async (request, reply) => {
    const reader = readerInFolder(request.params.id, request.query.configDir, reply);
    if (!reader) return reply;
    // The file is there (just checked): one that cannot be opened or listed is unreadable, not missing.
    return readEntries(reader, request.params.id, request.query, reply, () => unreadable(reply));
  });

  fastify.get<{ Params: { agent: string; id: string }; Querystring: { held?: string } }>(`${prefix}/:id/tail`, async (request, reply) => {
    const reader = findReader(request.params.agent);
    if (!reader) return reply.status(404).send({ error: 'unknown_agent' });
    // `held`: the AskUserQuestion call the hub holds a question for; its state is reported apart from the lists' caps.
    const held = request.query.held;
    if (held !== undefined && !toolUseIdSchema.safeParse(held).success) return reply.status(400).send({ error: 'invalid_held' });
    if (!reader.getSessionCwd(request.params.id)) return reply.status(404).send({ error: AGENT_SESSION_NOT_FOUND });
    return reader.getSessionTailState(request.params.id, held);
  });

  fastify.get<{ Params: { agent: string; id: string } }>(`${prefix}/:id/subagents`, async (request, reply) => {
    const reader = findReader(request.params.agent);
    if (!reader?.listSubagents) return reply.status(404).send({ error: 'unknown_agent' });
    if (!sessionIdSchema.safeParse(request.params.id).success) return reply.status(400).send({ error: 'invalid_session_id' });
    const subagents = reader.listSubagents(request.params.id);
    if (!subagents) return reply.status(404).send({ error: AGENT_SESSION_NOT_FOUND });
    return { subagents };
  });

  fastify.get<{ Params: { agent: string; id: string; subagentId: string }; Querystring: { offset?: string; before?: string } }>(
    `${prefix}/:id/subagents/:subagentId/entries`, async (request, reply) => {
      const reader = findReader(request.params.agent);
      if (!reader?.readSubagent) return reply.status(404).send({ error: 'unknown_agent' });
      if (!sessionIdSchema.safeParse(request.params.id).success || !subagentIdSchema.safeParse(request.params.subagentId).success)
        return reply.status(400).send({ error: 'invalid_id' });
      const { offset: rawOffset, before: rawBefore } = request.query;
      const offset = parseNonNegativeInt(rawOffset);
      const before = parseNonNegativeInt(rawBefore);
      if (offset === 'invalid' || before === 'invalid' || (offset !== undefined && before !== undefined))
        return reply.status(400).send({ error: 'invalid_paging' });
      const result = reader.readSubagent(request.params.id, request.params.subagentId, offset, before, BEFORE_READ_BUDGET);
      if (!result) return reply.status(404).send({ error: AGENT_SESSION_NOT_FOUND });
      return result;
    },
  );

  done();
};

export default transcriptRoutes;
