import type { ClientService } from '../clients/ClientService';
import type { PausedReason } from './Automation';
import { getPushMessage, type PushMessageKey } from '../notifications/push/pushCatalog';
import { taskPushUrl } from '../notifications/push/pushLinks';
import type { PushNotificationService } from '../notifications/push/PushNotificationService';
import type { SqlitePushSubscriptionRepository } from '../notifications/SqlitePushSubscriptionRepository';

export interface AutomationPushDeps {
  push: Pick<PushNotificationService, 'sendToAll'>;
  subscriptions: Pick<SqlitePushSubscriptionRepository, 'findAll'>;
  clients: Pick<ClientService, 'find'>;
}

interface Told {
  threadId: number;
  projectId: number;
}

/** A `read` device gets the thread's number in place of the automation's name. */
async function tell(
  { threadId, projectId }: Told, name: string, key: PushMessageKey, params: Record<string, string>,
  { push, subscriptions, clients }: AutomationPushDeps,
): Promise<void> {
  await push.sendToAll(subscriptions.findAll(), (sub) => ({
    ...getPushMessage(sub.lang, key, {
      ...params,
      name: sub.clientId !== null && clients.find(sub.clientId)?.scope === 'read' ? `#${threadId}` : name,
    }),
    data: { url: taskPushUrl(projectId, threadId), taskId: threadId },
  }));
}

/** Tells that the hub turned an automation off. */
export const notifyAutomationPaused = (
  event: Told & { reason: PausedReason }, name: string, deps: AutomationPushDeps,
): Promise<void> => tell(event, name, `automation.${event.reason}`, {}, deps);

/** Tells that issues wait for a person, by their numbers alone. */
export const notifyApprovalWaiting = (
  event: Told & { numbers: number[] }, name: string, deps: AutomationPushDeps,
): Promise<void> => tell(event, name, 'automation.approval', { numbers: event.numbers.map((number) => `#${number}`).join(' ') }, deps);

export const notifyIssuesUnreadable = (event: Told, name: string, deps: AutomationPushDeps): Promise<void> => (
  tell(event, name, 'automation.issuesUnreadable', {}, deps)
);
