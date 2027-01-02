import { KeyedMutex } from '../../../shared/keyedMutex';
import type { SqliteThreadRepository } from '../../threads/SqliteThreadRepository';
import { ThreadError, type Thread, type ThreadFilter } from '../../threads/Thread';
import { ThreadArchiveService } from '../../threads/ThreadArchiveService';
import { ThreadGate } from '../../threads/ThreadGate';
import { NO_CONVERSATIONS } from './noConversations';
import { TaskCleanupService } from '../TaskCleanupService';
import { TaskThreadRunCloser } from '../TaskThreadRunCloser';
import type { TasksRouteOptions } from '../routes';
import type { ITaskRepository, Task } from '../Task';
import { UNGUARDED_FOLDERS } from './unguardedFolders';

const ARCHIVED_AT = '2026-01-01T00:00:00.000Z';

type ArchiveDeps = Pick<
  TasksRouteOptions,
  | 'taskRepo'
  | 'projectRepo'
  | 'projectServerRepo'
  | 'logRepo'
  | 'executeTaskUseCase'
  | 'windowRepo'
  | 'serverRepo'
  | 'muxDriverRegistry'
  | 'worktreeServiceFactory'
  | 'transportFactory'
  | 'taskTempFiles'
  | 'auditLogService'
>;

interface ThreadState {
  archivedAt?: string | null;
  archivedWithParent: boolean;
  parentId: number | null;
}

/** A thread repository over a task fixture: enough for the archive and restore routes. */
class TaskBackedThreadRepo {
  private readonly states = new Map<number, ThreadState>();

  constructor(private readonly taskRepo: ITaskRepository) {}

  find(id: number): Thread | null {
    const task = this.taskRepo.findById(id);
    if (!task) return null;
    return this.toThread(task);
  }

  list(filter: ThreadFilter = {}): Thread[] {
    return [...this.states.keys()]
      .map((id) => this.find(id))
      .filter((thread): thread is Thread => {
        if (!thread) return false;
        if (filter.projectId !== undefined && thread.projectId !== filter.projectId) return false;
        if (filter.parentId !== undefined && thread.parentId !== filter.parentId) return false;
        if (filter.archived !== undefined && (thread.archivedAt !== null) !== filter.archived) return false;
        return true;
      });
  }

  markArchived(id: number, withParent: boolean): boolean {
    const thread = this.require(id);
    this.states.set(id, {
      archivedAt: thread.archivedAt ?? ARCHIVED_AT,
      archivedWithParent: withParent,
      parentId: thread.parentId,
    });
    return true;
  }

  markUnarchived(id: number): void {
    const thread = this.require(id);
    this.states.set(id, { archivedAt: null, archivedWithParent: false, parentId: thread.parentId });
  }

  hasOpenConversations(): boolean {
    return false;
  }

  restoreConversations(): void {}

  setArchivedWithParent(id: number, withParent: boolean): void {
    const thread = this.require(id);
    this.states.set(id, {
      ...this.states.get(id),
      archivedWithParent: withParent,
      parentId: thread.parentId,
    });
  }

  private require(id: number): Thread {
    const thread = this.find(id);
    if (!thread) throw new ThreadError('thread_not_found', `Thread ${id} does not exist`);
    return thread;
  }

  private toThread(task: Task): Thread {
    const state = this.states.get(task.id);
    const archivedAt = state && 'archivedAt' in state
      ? state.archivedAt ?? null
      : task.status === 'archived' ? ARCHIVED_AT : null;
    return {
      id: task.id,
      title: task.title,
      projectId: task.projectId,
      parentId: state?.parentId ?? null,
      mainSessionId: null,
      archivedAt,
      archivedWithParent: state?.archivedWithParent ?? false,
      origin: null,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    };
  }
}

/** Adds the thread repository and the archive service the task routes take, using the fixture's task repository. */
export function withThreadArchive<T extends ArchiveDeps>(
  options: T,
  threadRepo: SqliteThreadRepository = new TaskBackedThreadRepo(options.taskRepo) as unknown as SqliteThreadRepository,
): T & { threadRepo: SqliteThreadRepository; threadArchiveService: ThreadArchiveService; threadGate: ThreadGate; taskCleanupService: TaskCleanupService } {
  const taskCleanupService = new TaskCleanupService({
    taskRepo: options.taskRepo,
    serverRepo: options.serverRepo,
    worktreeServiceFactory: options.worktreeServiceFactory,
    transportFactory: options.transportFactory,
    projectServerRepo: options.projectServerRepo,
    projectRepo: options.projectRepo,
    muxDriverRegistry: options.muxDriverRegistry,
    windowRepo: options.windowRepo,
    logRepo: options.logRepo,
    taskTempFiles: options.taskTempFiles,
    folders: UNGUARDED_FOLDERS,
  });
  const closer = new TaskThreadRunCloser({
    stopStepRuns: async () => [],
    taskRepo: options.taskRepo,
    taskCleanupService,
    executeTaskUseCase: options.executeTaskUseCase,
    windowRepo: options.windowRepo,
    projectRepo: options.projectRepo,
    logRepo: options.logRepo,
    auditLog: options.auditLogService,
    log: { warn: () => {} },
  });
  const threadGate = new ThreadGate(threadRepo, new KeyedMutex());
  const threadArchiveService = new ThreadArchiveService(threadRepo, closer, NO_CONVERSATIONS, threadGate);
  return { ...options, threadRepo, threadArchiveService, threadGate, taskCleanupService };
}
