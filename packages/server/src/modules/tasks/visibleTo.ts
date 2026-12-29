import type { Principal } from '../../shared/auth/Principal';
import type { NotificationEvent } from '../notifications/NotificationEvent';
import type { ITaskRepository, Task } from './Task';

export type TaskTitles = Pick<ITaskRepository, 'findOwnTitle'>;

export function isReadClient(principal: Principal | undefined): boolean {
  return principal?.class === 'client' && principal.scope === 'read';
}

/**
 * A title that follows a chat's is an excerpt of what was said in it: a `read` client gets the task's number instead.
 * The title is read now, not taken from the caller: what was kept in an event or a summary may be an older, followed one.
 */
function titleForReader(tasks: TaskTitles, taskId: number): string {
  return tasks.findOwnTitle(taskId) ?? `#${taskId}`;
}

/** The run's summary repeats the title as it was when the run ended. */
function summaryForReader(summaryJson: string, title: string): string {
  const summary = JSON.parse(summaryJson) as Record<string, unknown>;
  return 'title' in summary ? JSON.stringify({ ...summary, title }) : summaryJson;
}

export function visibleTo<T extends Pick<Task, 'id' | 'title' | 'summaryJson'>>(principal: Principal | undefined, tasks: TaskTitles, task: T): T {
  if (!isReadClient(principal)) return task;
  const title = titleForReader(tasks, task.id);
  return { ...task, title, summaryJson: task.summaryJson === null ? null : summaryForReader(task.summaryJson, title) };
}

export function visibleActivity<T extends { taskId?: number; taskTitle?: string }>(principal: Principal | undefined, tasks: TaskTitles, activity: T): T {
  if (!isReadClient(principal) || activity.taskId === undefined || activity.taskTitle === undefined) return activity;
  return { ...activity, taskTitle: titleForReader(tasks, activity.taskId) };
}

export function visibleEvent(principal: Principal | undefined, tasks: TaskTitles, event: NotificationEvent): NotificationEvent {
  if (event.type === 'agent:activity') return { ...event, payload: visibleActivity(principal, tasks, event.payload) };
  if (event.type !== 'task:status' || !isReadClient(principal) || event.payload.title === undefined) return event;
  return { ...event, payload: { ...event.payload, title: titleForReader(tasks, event.payload.taskId) } };
}
