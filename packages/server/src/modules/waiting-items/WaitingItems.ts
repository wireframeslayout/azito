import type { AnswerSource, SourceItem, SourceKind } from '../held-answers/AnswerSource';
import type { TaskWait, TaskWaitSource } from './taskStatusWait';
import type { HeldAnswerView } from '../held-answers/HeldAnswer';
import type { ProjectName, SqliteWaitingNamesRepository, ThreadName, WaitingNames } from './SqliteWaitingNamesRepository';

export const LIST_LIMIT = 500;

/** An item with what its thread and project are called. */
export type WaitingItem = SourceItem & {
  thread: Omit<ThreadName, 'archived'> | null;
  project: ProjectName | null;
};

export interface WaitingItemsDeps {
  sources: Record<SourceKind, AnswerSource<unknown>>;
  names: Pick<SqliteWaitingNamesRepository, 'namesOf'>;
  held: () => HeldAnswerView[];
  warn: (message: string) => void;
}

const idsOf = (ids: Array<number | null>): number[] => [...new Set(ids.filter((id): id is number => id !== null))];

function named(item: SourceItem, { threads, projects }: WaitingNames): WaitingItem {
  const thread = item.threadId === null ? undefined : threads.get(item.threadId);
  return {
    ...item,
    thread: thread ? { id: thread.id, title: thread.title, parent: thread.parent } : null,
    project: (item.projectId === null ? undefined : projects.get(item.projectId)) ?? null,
  };
}

/** Everything that waits for the user, wherever it is kept. Nothing is copied: each read asks every source. */
export class WaitingItems {
  constructor(private readonly deps: WaitingItemsDeps) {}

  /**
   * All that waits, oldest first, without what is in an archived thread. A source that fails is named in `unavailable`
   * and the others are still returned.
   */
  collect(): { items: WaitingItem[]; unavailable: SourceKind[] } {
    const found: SourceItem[] = [];
    const unavailable: SourceKind[] = [];
    for (const [name, source] of Object.entries(this.deps.sources) as Array<[SourceKind, AnswerSource<unknown>]>) {
      try {
        found.push(...source.list());
      } catch (err) {
        // The name of the error only: its message could quote what is asked.
        this.deps.warn(`[waiting-items] ${name} could not be listed (${err instanceof Error ? err.name : typeof err})`);
        unavailable.push(name);
      }
    }
    const names = this.namesOf(found);
    const items = found
      .filter((item) => item.threadId === null || !names.threads.get(item.threadId)?.archived)
      .map((item) => named(item, names))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return { items, unavailable };
  }

  /** The request of this kind that a task waits with now; undefined when there is none or it cannot be read. */
  waitOf(taskId: number, source: TaskWaitSource): TaskWait | undefined {
    try {
      const item = this.deps.sources[source].list().find((candidate) => candidate.threadId === taskId);
      return item && { source, itemId: item.itemId, rev: item.rev };
    } catch (err) {
      this.deps.warn(`[waiting-items] ${source} could not be listed (${err instanceof Error ? err.name : typeof err})`);
      return undefined;
    }
  }

  /** Read in one go, so that an answer sent meanwhile cannot be in neither part. */
  list(): { items: WaitingItem[]; held: HeldAnswerView[]; unavailable: SourceKind[]; total: number } {
    const { items, unavailable } = this.collect();
    return { items: items.slice(0, LIST_LIMIT), held: this.deps.held(), unavailable, total: items.length };
  }

  /** One with everything needed to answer it, also a closed one; null when there is none. */
  async one(source: SourceKind, itemId: string): Promise<{ item: WaitingItem; detail: unknown } | null> {
    const item = this.deps.sources[source].read(itemId);
    if (!item) return null;
    const detail = await this.deps.sources[source].detail(itemId);
    return detail === null ? null : { item: named(item, this.namesOf([item])), detail };
  }

  private namesOf(items: SourceItem[]): WaitingNames {
    return this.deps.names.namesOf(idsOf(items.map((item) => item.threadId)), idsOf(items.map((item) => item.projectId)));
  }
}
