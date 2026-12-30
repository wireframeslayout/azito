import { isReadClient, type Principal } from '../../shared/auth/Principal';
import type { NotificationEvent } from '../notifications/NotificationEvent';
import { visibleWindow, type ChatWindows } from '../windows/visibleTo';
import type { ITaskRepository, Task } from './Task';

export type TaskTitles = Pick<ITaskRepository, 'findOwnTitle'>;

/**
 * A title that follows a chat's is an excerpt of what was said in it: a `read` client gets the task's number instead.
 * The title is read now, not taken from the caller: what was kept in an event or a summary may be an older, followed one.
 */
function titleForReader(tasks: TaskTitles, taskId: number): string {
  return tasks.findOwnTitle(taskId) ?? `#${taskId}`;
}

/** A summary of a run, or of one of its phases, may repeat the title as it was then. */
function withTitle(summary: Record<string, unknown>, title: string): Record<string, unknown> {
  return 'title' in summary ? { ...summary, title } : summary;
}

function summaryForReader(summaryJson: string, title: string): string {
  const summary = JSON.parse(summaryJson) as Record<string, unknown>;
  const phases = Array.isArray(summary.phases) ? { phases: summary.phases.map((phase: Record<string, unknown>) => withTitle(phase, title)) } : {};
  return JSON.stringify(withTitle({ ...summary, ...phases }, title));
}

export function visibleTo<T extends Pick<Task, 'id' | 'title' | 'summaryJson'>>(principal: Principal | undefined, tasks: TaskTitles, task: T): T {
  if (!isReadClient(principal)) return task;
  const title = titleForReader(tasks, task.id);
  return { ...task, title, summaryJson: task.summaryJson === null ? null : summaryForReader(task.summaryJson, title) };
}

export function visibleActivity<T extends { taskId?: number; taskTitle?: string; windowId?: number; label?: string }>(
  principal: Principal | undefined, tasks: TaskTitles, windows: ChatWindows, activity: T,
): T {
  const shown = visibleWindow(principal, windows, activity.windowId, activity);
  if (!isReadClient(principal) || shown.taskId === undefined || shown.taskTitle === undefined) return shown;
  return { ...shown, taskTitle: titleForReader(tasks, shown.taskId) };
}

export function visibleEvent(principal: Principal | undefined, tasks: TaskTitles, windows: ChatWindows, event: NotificationEvent): NotificationEvent {
  if (!isReadClient(principal)) return event;
  switch (event.type) {
    case 'agent:activity':
      return { ...event, payload: visibleActivity(principal, tasks, windows, event.payload) };
    case 'task:status': {
      // `wait` names a request of the operator's list, which a `read` client has none of.
      const { wait: _wait, ...payload } = event.payload;
      return { ...event, payload: payload.title === undefined ? payload : { ...payload, title: titleForReader(tasks, payload.taskId) } };
    }
    case 'phase:completed':
      return event.payload.summary === null
        ? event
        : { ...event, payload: { ...event.payload, summary: withTitle(event.payload.summary, titleForReader(tasks, event.payload.taskId)) } };
    case 'agent-session:waiting':
      // It does not say who gave the chat its name: none is sent.
      return { ...event, payload: { ...event.payload, title: null } };
    default:
      return event;
  }
}
