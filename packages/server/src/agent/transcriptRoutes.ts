import fs from 'node:fs';
import path from 'node:path';
import type { FastifyPluginCallback, FastifyReply } from 'fastify';
import type { ClaudeTranscriptSource } from '../modules/transcripts/sources/ClaudeTranscriptSource';
import type { TranscriptReader } from '../modules/transcripts/sources/TranscriptSource';
import { toolUseIdSchema } from '../modules/notifications/interactionContent';
import { readAttachment } from '../modules/transcripts/media/attachmentMedia';
import { MediaTooLargeError } from '../modules/transcripts/media/mediaLimits';
import {
  AGENT_ATTACHMENT_PATH,
  AGENT_LIST_MAX_LIMIT,
  AGENT_MEDIA_NOT_FOUND,
  AGENT_MEDIA_TOO_LARGE,
  attachmentFoldersSchema,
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
  /** The Claude Code reader of a configuration folder the hub names (the `-in` routes). */
  claudeReaderIn(configDir: string): ClaudeTranscriptSource;
  /** Where the attachment folders are; the process's own home when not given. */
  homeDir?: string;
}

/**
 * 後方ページングと差分読みの1回あたりの読み取り予算。窓の拡張（巨大行のための既定は最大8窓 = 最大約45MB の同期読み）を
 * 4窓（窓5MB の約20MB）までに抑える: 画像を持つ行（base64 で十数MB）は読めて、エージェントのイベントループ
 * （ターミナル中継・health）を長くは止めない。それより大きい行はページ単位で飛ばされ、hasOlder で続きを辿れる。
 */
const READ_BUDGET = { maxExpandWindows: 4 } as const;

/** 非負整数のクエリ。未指定は undefined、不正値は 'invalid'。 */
function parseNonNegativeInt(raw: string | undefined): number | undefined | 'invalid' {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) return 'invalid';
  return value;
}

type PagingQuery = { offset?: string; before?: string; folders?: string };

function readEntries(reader: TranscriptReader, sessionId: string, { offset: offsetRaw, before: beforeRaw, folders: foldersRaw }: PagingQuery, reply: FastifyReply, missing: () => FastifyReply) {
  if (offsetRaw !== undefined && beforeRaw !== undefined) {
    return reply.status(400).send({ error: 'Cannot specify both offset and before' });
  }
  const folders = foldersRaw === undefined ? undefined : attachmentFoldersSchema.safeParse(foldersRaw).data;
  if (foldersRaw !== undefined && !folders) return reply.status(400).send({ error: 'Invalid folders' });
  // Tells the hub that pictures and files are told of here.
  const told = <T extends object>(result: T | null) => (result ? { ...result, media: true as const } : missing());
  if (beforeRaw !== undefined) {
    const before = parseNonNegativeInt(beforeRaw);
    if (before === 'invalid' || before === undefined) return reply.status(400).send({ error: 'Invalid before' });
    return told(reader.readSessionBefore(sessionId, before, READ_BUDGET, folders));
  }
  const offset = parseNonNegativeInt(offsetRaw);
  if (offset === 'invalid') return reply.status(400).send({ error: 'Invalid offset' });
  return told(reader.readSession(sessionId, offset, READ_BUDGET, folders));
}

/** The bytes of one picture or file, as they are. */
function sendMedia(reply: FastifyReply, read: () => Buffer | null): FastifyReply {
  let data: Buffer | null;
  try {
    data = read();
  } catch (err) {
    if (err instanceof MediaTooLargeError) return reply.status(413).send({ error: AGENT_MEDIA_TOO_LARGE });
    return refuseFolder(err, reply);
  }
  if (!data) return reply.status(404).send({ error: AGENT_MEDIA_NOT_FOUND });
  return reply.header('content-type', 'application/octet-stream').send(data);
}

const unreadable = (reply: FastifyReply) => reply.status(403).send({ error: AGENT_TRANSCRIPT_UNREADABLE });
const notFound = (reply: FastifyReply) => reply.status(404).send({ error: AGENT_SESSION_NOT_FOUND });

/** Why a named folder could not be looked into: not there, not allowed (only that is `transcript_unreadable`), or unknown. */
function refuseFolder(err: unknown, reply: FastifyReply): FastifyReply {
  const { code } = err as NodeJS.ErrnoException;
  if (code === 'ENOENT') return notFound(reply);
  if (code === 'EACCES' || code === 'EPERM') return unreadable(reply);
  return reply.status(500).send({ error: 'exists_failed', message: err instanceof Error ? err.message : String(err) });
}

function listed(reader: TranscriptReader, limit: number | undefined, metadataOnly: boolean): AgentSessionsResponse {
  const sessions = reader.listSessions(limit === undefined ? undefined : Math.min(limit, AGENT_LIST_MAX_LIMIT), { metadataOnly });
  return { sessions: sessions.map((s) => ({ ...s, createdMs: reader.getSessionCreatedMs(s.sessionId) })) };
}

function meta(reader: TranscriptReader, sessionId: string, reply: FastifyReply): AgentSessionMeta | FastifyReply {
  const cwd = reader.getSessionCwd(sessionId);
  if (!cwd) return notFound(reply);
  return { cwd: cwd.cwd, mtimeMs: reader.getSessionMtimeMs(sessionId), createdMs: reader.getSessionCreatedMs(sessionId) };
}

/**
 * ハブ向けの会話ログ読み取り API。エージェントのトークン認証（main.ts の onRequest フック）の配下に
 * 登録すること。reader が agentType ごとに決まった場所（`~/.claude/projects` / Codex のセッション
 * ディレクトリ）だけを走査し、sessionId は reader が UUID 形式を検証してから探索するため、リクエストで
 * ファイルパスを指定する手段は無い。例外は `-in` で終わるルートで、ハブが台帳の設定フォルダー（絶対パス）を指定する。
 * その場合も読めるのは `<configDir>/projects/<フォルダー>/<UUID>.jsonl` だけ。読み取りは offset / before による範囲指定で、reader の1回あたりの
 * 上限（5MB）を超えて返さない — 大きな JSONL を毎回全部送らない。
 */
const transcriptRoutes: FastifyPluginCallback<AgentTranscriptRoutesOptions> = (fastify, opts, done) => {
  const { readers } = opts;
  const prefix = `${AGENT_TRANSCRIPT_API_PREFIX}/:agent/sessions`;

  function findReader(agentType: string): TranscriptReader | undefined {
    return readers.find((r) => r.agentType === agentType);
  }

  fastify.get<{ Params: { agent: string; id: string }; Querystring: { since?: string } }>(`${prefix}/:id/background`, async (request, reply) => {
    const reader = findReader(request.params.agent);
    if (!reader?.runningBackground) return reply.status(404).send({ error: 'unknown_agent' });
    const since = Number(request.query.since);
    if (!/^\d{1,16}$/.test(request.query.since ?? '')) return reply.status(400).send({ error: 'invalid_since' });
    if (!reader.getSessionCwd(request.params.id)) return reply.status(404).send({ error: AGENT_SESSION_NOT_FOUND });
    return reader.runningBackground(request.params.id, since) ?? reply.status(404).send({ error: AGENT_SESSION_NOT_FOUND });
  });

  fastify.get<{ Params: { agent: string }; Querystring: { limit?: string; metadata?: string } }>(prefix, async (request, reply) => {
    const reader = findReader(request.params.agent);
    if (!reader) return reply.status(404).send({ error: 'unknown_agent' });
    const limit = parseNonNegativeInt(request.query.limit);
    if (limit === 'invalid' || limit === 0) return reply.status(400).send({ error: 'Invalid limit' });
    // 件数の指定が無ければ reader の既定（50）。指定があっても AGENT_LIST_MAX_LIMIT まで。metadata=1 は preview を
    // 作らない軽量一覧（cwd 照合用。preview の走査で Codex だと1件 512KB を読むのを避ける）。
    return listed(reader, limit, request.query.metadata === '1');
  });

  fastify.get<{ Params: { agent: string; id: string } }>(`${prefix}/:id/meta`, async (request, reply) => {
    const reader = findReader(request.params.agent);
    if (!reader) return reply.status(404).send({ error: 'unknown_agent' });
    return meta(reader, request.params.id, reply);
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

  /** The configuration folder the hub names, or null with the refusal sent. */
  function namedFolder(configDir: unknown, reply: FastifyReply): string | null {
    if (typeof configDir === 'string' && !invalidWorkingDirectoryReason(opts.platform, configDir) && !isHomeRelativePath(opts.platform, configDir)) return configDir;
    reply.status(400).send({ error: 'invalid_config_dir' });
    return null;
  }

  function namedSession(sessionId: string, configDir: unknown, reply: FastifyReply): { reader: ClaudeTranscriptSource; configDir: string } | null {
    if (!sessionIdSchema.safeParse(sessionId).success) { reply.status(400).send({ error: 'invalid_session_id' }); return null; }
    const folder = namedFolder(configDir, reply);
    return folder === null ? null : { reader: opts.claudeReaderIn(folder), configDir: folder };
  }

  /** The conversation's file in the named folder, or null with the refusal sent. */
  function fileInFolder(sessionId: string, { reader, configDir }: { reader: ClaudeTranscriptSource; configDir: string }, reply: FastifyReply): string | null {
    try {
      fs.statSync(configDir);
      const file = reader.locateSession(sessionId);
      if (!file) notFound(reply);
      return file;
    } catch (err) {
      refuseFolder(err, reply);
      return null;
    }
  }

  const folderSessions = `${AGENT_TRANSCRIPT_API_PREFIX}/claude/sessions-in`;
  const folderSession = `${AGENT_TRANSCRIPT_API_PREFIX}/claude/sessions/:id`;
  type FolderQuery = { configDir?: string };

  fastify.get<{ Querystring: FolderQuery & { limit?: string } }>(folderSessions, async (request, reply) => {
    const configDir = namedFolder(request.query.configDir, reply);
    if (configDir === null) return reply;
    const limit = parseNonNegativeInt(request.query.limit);
    if (limit === 'invalid' || limit === 0) return reply.status(400).send({ error: 'Invalid limit' });
    try {
      // The reader lists a folder it may not read as an empty one: asked here first.
      fs.readdirSync(path.join(configDir, 'projects'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return refuseFolder(err, reply);
    }
    return listed(opts.claudeReaderIn(configDir), limit, true);
  });

  fastify.get<{ Params: { id: string }; Querystring: FolderQuery }>(`${folderSession}/exists-in`, async (request, reply) => {
    const named = namedSession(request.params.id, request.query.configDir, reply);
    if (!named || !fileInFolder(request.params.id, named, reply)) return reply;
    const body: { exists: true } = { exists: true };
    return body;
  });

  fastify.get<{ Params: { id: string }; Querystring: FolderQuery }>(`${folderSession}/meta-in`, async (request, reply) => {
    const named = namedSession(request.params.id, request.query.configDir, reply);
    if (!named || !fileInFolder(request.params.id, named, reply)) return reply;
    return meta(named.reader, request.params.id, reply);
  });

  fastify.get<{ Params: { id: string }; Querystring: FolderQuery & PagingQuery }>(`${folderSession}/entries-in`, async (request, reply) => {
    const named = namedSession(request.params.id, request.query.configDir, reply);
    if (!named) return reply;
    // Read first; only when nothing could be read is it looked into why.
    return readEntries(named.reader, request.params.id, request.query, reply, () => {
      const file = fileInFolder(request.params.id, named, reply);
      if (!file) return reply;
      try {
        fs.closeSync(fs.openSync(file, 'r'));
        return notFound(reply);
      } catch (err) {
        return refuseFolder(err, reply);
      }
    });
  });

  fastify.get<{ Params: { agent: string; id: string }; Querystring: { mediaId?: string } }>(`${prefix}/:id/media`, async (request, reply) => {
    const reader = findReader(request.params.agent);
    if (!reader) return reply.status(404).send({ error: 'unknown_agent' });
    return sendMedia(reply, () => reader.readImage(request.query.mediaId ?? ''));
  });

  fastify.get<{ Params: { id: string }; Querystring: FolderQuery & { mediaId?: string } }>(`${folderSession}/media-in`, async (request, reply) => {
    const named = namedSession(request.params.id, request.query.configDir, reply);
    if (!named) return reply;
    return sendMedia(reply, () => named.reader.readImage(request.query.mediaId ?? ''));
  });

  fastify.get<{ Querystring: { mediaId?: string; folders?: string } }>(AGENT_ATTACHMENT_PATH, async (request, reply) => {
    const folders = attachmentFoldersSchema.safeParse(request.query.folders);
    if (!folders.success) return reply.status(400).send({ error: 'Invalid folders' });
    return sendMedia(reply, () => readAttachment(request.query.mediaId ?? '', folders.data, opts.homeDir));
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
      const result = reader.readSubagent(request.params.id, request.params.subagentId, offset, before, READ_BUDGET);
      if (!result) return reply.status(404).send({ error: AGENT_SESSION_NOT_FOUND });
      return result;
    },
  );

  done();
};

export default transcriptRoutes;
