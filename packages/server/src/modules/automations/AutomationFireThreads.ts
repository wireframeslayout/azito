// The subthread a fire works on: made for it, and put away again when no run was made of it.
import type { NotificationBus } from '../notifications/NotificationBus';
import type { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import type { ThreadArchiveService } from '../threads/ThreadArchiveService';
import type { Automation } from './Automation';
import type { AutomationFire } from './AutomationFire';
import type { SqliteAutomationFireRepository } from './SqliteAutomationFireRepository';

export interface AutomationFireThreadsDeps {
  fires: Pick<SqliteAutomationFireRepository, 'find' | 'setChildThread' | 'isUntouched'>;
  threads: Pick<SqliteThreadRepository, 'create'>;
  threadArchive: Pick<ThreadArchiveService, 'underParent' | 'archiveIfUntouched'>;
  notificationBus: Pick<NotificationBus, 'emit'>;
  warn(message: string): void;
}

export class AutomationFireThreads {
  constructor(private readonly deps: AutomationFireThreadsDeps) {}

  async make(fire: AutomationFire, automation: Automation): Promise<number> {
    const id = await this.deps.threadArchive.underParent(automation.threadId, () => {
      const { title, issue } = fire.input;
      const child = this.deps.threads.create({
        title, projectId: automation.projectId, parentId: automation.threadId,
        // An issue's title and body are someone else's words, on this thread from now on.
        ...(issue && { outside: { description: issue.body } }),
      });
      if (!this.deps.fires.setChildThread(fire.id, child.id)) throw new Error(`Fire ${fire.id} is no longer to be started`);
      return child.id;
    });
    this.deps.notificationBus.emit({ type: 'thread:updated', payload: { threadId: id } });
    return id;
  }

  /** A thread made for a run that was never made is put away, unless someone has used it since. */
  async putAwayUnused(fire: AutomationFire): Promise<void> {
    const childThreadId = this.deps.fires.find(fire.id)?.childThreadId ?? null;
    if (childThreadId !== null) await this.putAway(childThreadId, fire);
  }

  /** `fire` as it was when the thread was made for it: what the thread holds is compared with it. */
  async putAway(childThreadId: number, fire: AutomationFire): Promise<void> {
    try {
      const putAway = await this.deps.threadArchive.archiveIfUntouched(
        childThreadId, () => this.deps.fires.isUntouched(childThreadId, fire.input.title, fire.input.issue?.body ?? ''),
      );
      if (putAway) this.deps.notificationBus.emit({ type: 'thread:updated', payload: { threadId: childThreadId } });
    } catch (err) {
      this.deps.warn(`[automations] thread ${childThreadId} of fire ${fire.id} was not put away: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
