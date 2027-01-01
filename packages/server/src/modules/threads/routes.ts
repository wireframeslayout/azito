import type { FastifyPluginCallback, FastifyReply } from 'fastify';
import type { RouteBody } from '@azito/contract';
import { requireOperator } from '../../shared/auth/requireOperator';
import type { Principal } from '../../shared/auth/Principal';
import { registerRoute } from '../../shared/http/registerRoute';
import { ResourceExhaustedError } from '../servers/resources/ResourceGuard';
import { SessionError } from '../sessions/Session';
import type { CreateSessionInput, SessionService } from '../sessions/SessionService';
import type { NotificationBus } from '../notifications/NotificationBus';
import { ThreadError, type Thread } from './Thread';
import type { SqliteThreadRepository } from './SqliteThreadRepository';
import type { KeptThreadWorktree, ThreadArchiveService } from './ThreadArchiveService';
import type { ThreadViews } from './ThreadViews';
import type { SqliteThreadReferenceRepository } from './references/SqliteThreadReferenceRepository';
import type { AddReferenceBody } from '@azito/contract';
import { ThreadReferenceError } from './references/ThreadReference';
import { issueReferenceOf } from './references/referenceTarget';
import { addIssueSubthread } from './issueSubthread';
import type { IProjectRepository } from '../projects/Project';

export interface ThreadRouteOptions {
  threadArchiveService: ThreadArchiveService;
  threadRepo: SqliteThreadRepository;
  threadViews: ThreadViews;
  sessionService: SessionService;
  notificationBus: NotificationBus;
  referenceRepo: Pick<SqliteThreadReferenceRepository, 'findIssueThreads' | 'add' | 'syncAutomatic'>;
  projectRepo: Pick<IProjectRepository, 'findById'>;
}

type Answered<T> = T | FastifyReply;

async function answer<T>(reply: FastifyReply, work: () => T | Promise<T>): Promise<Answered<T>> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof ResourceExhaustedError) return reply.status(409).send({ error: 'insufficient_resources', resources: err.status });
    if (err instanceof SessionError) return reply.status(err.status).send({ error: err.message, code: err.code, ...err.details });
    if (err instanceof ThreadReferenceError) {
      const status = err.code === 'invalid_target' ? 400 : 409;
      return reply.status(status).send({ error: err.message, code: err.code });
    }
    if (!(err instanceof ThreadError)) throw err;
    const status = err.code === 'thread_not_found' || err.code === 'session_not_found' || err.code === 'project_not_found' || err.code === 'parent_not_found'
      ? 404
      : err.code === 'parent_archived' || err.code === 'thread_archived' || err.code === 'approval_conflict' || err.code === 'conversations_left' || err.code === 'steps_still_running' || err.code === 'project_closing' || err.code === 'thread_closing' ? 409
        : err.code === 'conversations_require_operator' ? 403 : 400;
    return reply.status(status).send({ error: err.message, code: err.code });
  }
}

function requireThread(threadRepo: SqliteThreadRepository, id: number) {
  const thread = threadRepo.find(id);
  if (!thread) throw new ThreadError('thread_not_found', `Thread ${id} does not exist`);
  return thread;
}

type ConversationBody = RouteBody<'POST /api/threads/:id/conversations'>;

function conversationInput(body: ConversationBody, projectId: number, taskId: number | null): CreateSessionInput {
  return {
    projectId,
    serverName: body.serverName,
    cwd: body.cwd ?? null,
    taskId,
    model: body.model ?? null,
    effort: body.effort ?? null,
    permissionMode: body.permissionMode ?? 'bypassPermissions',
    requestId: body.requestId,
  };
}

/** Where the first conversation of a thread being made runs: in the thread's project, or in one named for a thread across projects. */
function firstProjectOf(threadProjectId: number | null, named: number | undefined): number {
  const projectId = named ?? threadProjectId;
  if (projectId === null) throw new ThreadError('project_required', 'A project is required for a conversation in a cross-project thread');
  if (threadProjectId !== null && projectId !== threadProjectId) {
    throw new ThreadError('project_mismatch', 'The conversation is of another project than the thread');
  }
  return projectId;
}

function emitUpdated(notificationBus: NotificationBus, threadId: number): void {
  notificationBus.emit({ type: 'thread:updated', payload: { threadId } });
}

async function withChangedArchiveNotifications(work: () => Promise<void>, id: number, threadRepo: SqliteThreadRepository, notificationBus: NotificationBus): Promise<void> {
  const current = () => [threadRepo.find(id), ...threadRepo.list({ parentId: id })].filter((thread): thread is Thread => thread !== null);
  const before = new Map(current().map((thread) => [thread.id, `${thread.archivedAt}:${thread.archivedWithParent}`]));
  try { await work(); }
  finally {
    for (const thread of current()) {
      if (before.get(thread.id) !== `${thread.archivedAt}:${thread.archivedWithParent}`) emitUpdated(notificationBus, thread.id);
    }
  }
}

const threadRoutes: FastifyPluginCallback<ThreadRouteOptions> = (fastify, { threadArchiveService, threadRepo, threadViews, sessionService, notificationBus, referenceRepo, projectRepo }, done) => {
  const options = { preHandler: requireOperator('threads.manage') };

  registerRoute(fastify, 'GET /api/threads', async (request, reply) => answer(reply, () => {
    const query = request.query;
    return threadViews.list({
      projectId: query.projectId === undefined ? undefined : query.projectId === 'none' ? null : Number(query.projectId),
      parentId: query.parentId === undefined ? undefined : query.parentId === 'none' ? null : Number(query.parentId),
      archived: query.archived === 'true',
      limit: query.limit === undefined ? 200 : Number(query.limit),
      offset: query.offset === undefined ? 0 : Number(query.offset),
      // Only a screen that needs every thread asks for those of fires that are over; the archive lists all it holds.
      withoutDoneFires: query.doneFires !== 'include' && query.archived !== 'true',
    });
  }), options);

  registerRoute(fastify, 'GET /api/threads/:id', async (request, reply) => answer(reply, () => {
    const detail = threadViews.detail(Number(request.params.id));
    if (!detail) throw new ThreadError('thread_not_found', `Thread ${request.params.id} does not exist`);
    return detail;
  }), options);

  registerRoute(fastify, 'GET /api/threads/by-issue', async (request, reply) => answer(reply, () => ({
    threads: referenceRepo.findIssueThreads(request.query.url),
  })), options);

  const createWithConversation = async (projectId: number | null, title: string | null, conversation: ConversationBody, issueReference?: AddReferenceBody) => {
    const input = conversationInput(conversation, firstProjectOf(projectId, conversation.projectId), null);
    const session = await sessionService.create({ ...input, newThread: { projectId, title, issueReference } });
    return { threadId: session.taskId!, conversationId: session.id };
  };

  registerRoute(fastify, 'POST /api/threads', async (request, reply) => answer(reply, async () => {
    const { title, projectId, conversation, issueReference } = request.body;
    const { threadId, conversationId } = conversation
      ? await createWithConversation(projectId, title?.trim() ?? null, conversation, issueReference && issueReferenceOf(issueReference))
      // The contract asks for a title when there is no conversation.
      : { threadId: (await threadArchiveService.create({ title: title!.trim(), projectId })).id, conversationId: null };
    const detail = threadViews.detail(threadId);
    if (!detail) throw new ThreadError('thread_not_found', `Thread ${threadId} does not exist`);
    emitUpdated(notificationBus, threadId);
    reply.status(201);
    return { ...detail, conversationId };
  }), options);

  registerRoute(fastify, 'PATCH /api/threads/:id', async (request, reply) => answer(reply, () => {
    const id = Number(request.params.id);
    requireThread(threadRepo, id);
    const { title, mainSessionId } = request.body;
    if (mainSessionId !== undefined && mainSessionId !== null && sessionService.absence(mainSessionId) === 'archived') {
      throw new SessionError(400, 'session_archived', `Session ${mainSessionId} is archived`);
    }
    if (mainSessionId !== undefined) threadRepo.setMainSession(id, mainSessionId);
    if (title !== undefined) threadRepo.rename(id, title.trim());
    const detail = threadViews.detail(id);
    if (!detail) throw new ThreadError('thread_not_found', `Thread ${id} does not exist`);
    emitUpdated(notificationBus, id);
    return detail;
  }), options);

  registerRoute(fastify, 'POST /api/threads/:id/archive', async (request, reply) => answer(reply, async () => {
    const id = Number(request.params.id);
    requireThread(threadRepo, id);
    let keptWorktrees: KeptThreadWorktree[] = [];
    await withChangedArchiveNotifications(async () => {
      keptWorktrees = await threadArchiveService.archive(id, request.principal as Principal, { endConversations: request.body?.endConversations ?? false });
    }, id, threadRepo, notificationBus);
    const detail = threadViews.detail(id);
    if (!detail) throw new ThreadError('thread_not_found', `Thread ${id} does not exist`);
    reply.status(200);
    return keptWorktrees.length > 0 ? { ...detail, keptWorktrees } : detail;
  }), options);

  registerRoute(fastify, 'POST /api/threads/:id/unarchive', async (request, reply) => answer(reply, async () => {
    const id = Number(request.params.id);
    requireThread(threadRepo, id);
    await withChangedArchiveNotifications(() => threadArchiveService.unarchive(id), id, threadRepo, notificationBus);
    const detail = threadViews.detail(id);
    if (!detail) throw new ThreadError('thread_not_found', `Thread ${id} does not exist`);
    reply.status(200);
    return detail;
  }), options);

  registerRoute(fastify, 'POST /api/threads/:id/subthreads', async (request, reply) => answer(reply, async () => {
    const parent = requireThread(threadRepo, Number(request.params.id));
    const thread = await threadArchiveService.create({
      title: request.body.title.trim(),
      projectId: request.body.projectId ?? parent.projectId,
      parentId: parent.id,
    });
    const detail = threadViews.detail(thread.id);
    if (!detail) throw new ThreadError('thread_not_found', `Thread ${thread.id} does not exist`);
    emitUpdated(notificationBus, parent.id);
    emitUpdated(notificationBus, thread.id);
    reply.status(201);
    return detail;
  }), options);

  registerRoute(fastify, 'POST /api/threads/:id/subthreads/from-issue', async (request, reply) => answer(reply, async () => {
    const parent = requireThread(threadRepo, Number(request.params.id));
    const made = await addIssueSubthread(parent, request.body, {
      threads: threadRepo, archive: threadArchiveService, references: referenceRepo, projects: projectRepo,
    });
    if (made.created) {
      emitUpdated(notificationBus, parent.id);
      emitUpdated(notificationBus, made.threadId);
    }
    return made;
  }), options);

  registerRoute(fastify, 'POST /api/threads/:id/conversations', async (request, reply) => answer(reply, async () => {
    const thread = requireThread(threadRepo, Number(request.params.id));
    if (thread.archivedAt !== null) throw new ThreadError('thread_archived', `Thread ${thread.id} is archived`);
    const projectId = request.body.projectId ?? thread.projectId;
    if (projectId === null || projectId === undefined) throw new ThreadError('project_required', 'A project is required for a conversation in a cross-project thread');
    const session = await sessionService.create(conversationInput(request.body, projectId, thread.id));
    emitUpdated(notificationBus, thread.id);
    reply.status(201);
    return session;
  }), options);

  done();
};

export default threadRoutes;
