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
      const child = this.deps.threads.create({ title: fire.input.title, projectId: automation.projectId, parentId: automation.threadId });
      if (!this.deps.fires.setChildThread(fire.id, child.id)) throw new Error(`Fire ${fire.id} is no longer to be started`);
      return child.id;
    });
    this.deps.notificationBus.emit({ type: 'thread:updated', payload: { threadId: id } });
    return id;
  }

  /** A thread made for a run that was never made is put away, unless someone has used it since. */
  async putAwayUnused(fire: AutomationFire): Promise<void> {
    const childThreadId = this.deps.fires.find(fire.id)?.childThreadId ?? null;
    if (childThreadId === null) return;
    try {
      const putAway = await this.deps.threadArchive.archiveIfUntouched(
        childThreadId, () => this.deps.fires.isUntouched(childThreadId, fire.input.title),
      );
      if (putAway) this.deps.notificationBus.emit({ type: 'thread:updated', payload: { threadId: childThreadId } });
    } catch (err) {
      this.deps.warn(`[automations] thread ${childThreadId} of fire ${fire.id} was not put away: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
