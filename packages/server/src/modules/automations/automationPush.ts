import type { ClientService } from '../clients/ClientService';
import type { PausedReason } from './Automation';
import { getPushMessage } from '../notifications/push/pushCatalog';
import { taskPushUrl } from '../notifications/push/pushLinks';
import type { PushNotificationService } from '../notifications/push/PushNotificationService';
import type { SqlitePushSubscriptionRepository } from '../notifications/SqlitePushSubscriptionRepository';

export interface AutomationPushDeps {
  push: Pick<PushNotificationService, 'sendToAll'>;
  subscriptions: Pick<SqlitePushSubscriptionRepository, 'findAll'>;
  clients: Pick<ClientService, 'find'>;
}

/** Tells that the hub turned an automation off. A `read` device gets its thread's number in place of its name. */
export async function notifyAutomationPaused(
  { threadId, projectId, reason }: { threadId: number; projectId: number; reason: PausedReason },
  name: string,
  { push, subscriptions, clients }: AutomationPushDeps,
): Promise<void> {
  await push.sendToAll(subscriptions.findAll(), (sub) => ({
    ...getPushMessage(sub.lang, `automation.${reason}`, {
      name: sub.clientId !== null && clients.find(sub.clientId)?.scope === 'read' ? `#${threadId}` : name,
    }),
    data: { url: taskPushUrl(projectId, threadId), taskId: threadId },
  }));
}
