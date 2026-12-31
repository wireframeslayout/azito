import type { SessionActivity } from '../sessions/SessionService';
import type { ThreadConversationRow, ThreadViewFilter, ThreadViewRow } from './SqliteThreadViewRepository';
import { SqliteThreadViewRepository } from './SqliteThreadViewRepository';

export interface ThreadView {
  id: number;
  title: string;
  projectId: number | null;
  parentId: number | null;
  mainSessionId: number | null;
  archivedAt: string | null;
  archivedWithParent: boolean;
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
  conversations: { open: number; working: number; waiting: number };
  openSubthreads: number;
  openActions: { confirm: number; todo: number };
  run: ThreadViewRow['run'];
  automation: ThreadViewRow['automation'];
  automationFire: ThreadViewRow['automationFire'];
}

export interface ThreadDetailView extends ThreadView {
  parent: { id: number; title: string } | null;
  subthreads: ThreadView[];
  conversationList: Array<{
    id: number;
    number: number;
    title: string | null;
    projectId: number;
    activity: SessionActivity;
    archivedAt: string | null;
    updatedAt: string;
  }>;
  hasAutomation: boolean;
  /** The subthreads of fires that are over, which `subthreads` leaves out. */
  doneFireSubthreads: number;
}

export class ThreadViews {
  constructor(
    private readonly repository: SqliteThreadViewRepository,
    private readonly activitiesOf: (sessionIds: number[]) => Map<number, SessionActivity>,
  ) {}

  list(filter: ThreadViewFilter): { threads: ThreadView[]; total: number } {
    const result = this.repository.list(filter);
    const conversations = this.group(result.conversations);
    const activities = this.activities(result.conversations.filter((row) => row.archivedAt === null));
    return { threads: result.threads.map((thread) => {
      const rows = conversations.get(thread.id) ?? [];
      return this.view(thread, rows, activities);
    }), total: result.total };
  }

  detail(id: number): ThreadDetailView | null {
    const thread = this.repository.find(id);
    if (!thread) return null;
    const subthreads = this.repository.children(id);
    const conversationRows = this.repository.conversations([id, ...subthreads.map(({ id: childId }) => childId)]);
    const conversations = this.group(conversationRows);
    const activities = this.activities(conversationRows);
    const parent = thread.parentId === null ? null : this.repository.find(thread.parentId);
    const conversationList = (conversations.get(id) ?? []).map((conversation) => ({
      id: conversation.id,
      number: conversation.number,
      title: conversation.title,
      projectId: conversation.projectId,
      activity: activities.get(conversation.id) ?? 'idle',
      archivedAt: conversation.archivedAt,
      updatedAt: conversation.updatedAt,
    }));
    return {
      ...this.view(thread, conversations.get(id) ?? [], activities),
      parent: parent ? { id: parent.id, title: parent.title } : null,
      subthreads: subthreads.map((child) => this.view(child, conversations.get(child.id) ?? [], activities)),
      conversationList,
      hasAutomation: this.repository.hasAutomation(id),
      doneFireSubthreads: this.repository.doneFireChildren(id),
    };
  }

  private group(rows: ThreadConversationRow[]): Map<number, ThreadConversationRow[]> {
    const grouped = new Map<number, ThreadConversationRow[]>();
    for (const row of rows) {
      const list = grouped.get(row.taskId) ?? [];
      list.push(row);
      grouped.set(row.taskId, list);
    }
    return grouped;
  }

  private activities(rows: ThreadConversationRow[]): Map<number, SessionActivity> {
    return this.activitiesOf([...new Set(rows.map((row) => row.id))]);
  }

  private view(thread: ThreadViewRow, conversations: ThreadConversationRow[], activities: Map<number, SessionActivity>): ThreadView {
    const active = conversations.filter((conversation) => conversation.archivedAt === null);
    let working = 0;
    let waiting = 0;
    for (const conversation of active) {
      const activity = activities.get(conversation.id);
      if (activity === 'running' || activity === 'background') working += 1;
      if (activity === 'waiting' || activity === 'needs_resolution') waiting += 1;
    }
    const mainSessionId = thread.mainSessionId ?? active[0]?.id ?? null;
    return {
      id: thread.id,
      title: thread.title,
      projectId: thread.projectId,
      parentId: thread.parentId,
      mainSessionId,
      archivedAt: thread.archivedAt,
      archivedWithParent: thread.archivedWithParent,
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
      lastActivityAt: thread.lastActivityAt,
      conversations: { open: active.length, working, waiting },
      openSubthreads: thread.openSubthreads,
      openActions: thread.openActions,
      run: thread.run,
      automation: thread.automation,
      automationFire: thread.automationFire,
    };
  }
}
