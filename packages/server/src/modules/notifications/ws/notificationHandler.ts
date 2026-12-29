import type { WebSocket } from 'ws';
import type { NotificationBus } from '../NotificationBus';
import type { NotificationEvent } from '../NotificationEvent';

export function handleNotificationStream(
  ws: WebSocket,
  notificationBus: NotificationBus,
  /** The event as this socket's holder may see it. */
  visible: (event: NotificationEvent) => NotificationEvent,
): void {
  console.log('[notificationHandler] client connected');

  const onEvent = (event: NotificationEvent) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(visible(event)));
    }
  };

  notificationBus.on(onEvent);

  ws.on('close', () => {
    notificationBus.off(onEvent);
  });

  ws.on('error', () => {
    notificationBus.off(onEvent);
  });
}
