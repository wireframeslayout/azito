import webpush from 'web-push';
import { expect, it } from 'vitest';
import { PushNotificationService } from './PushNotificationService';
import { resolveVapidSubject } from './vapidSubject';

it.each([
  [undefined, 'mailto:admin@example.com'],
  [' ', 'mailto:admin@example.com'],
  ['me@example.org', 'mailto:me@example.org'],
  ['mailto:me@example.org', 'mailto:me@example.org'],
  ['https://example.org/contact', 'https://example.org/contact'],
])('signs the requests with one well-formed contact: %s', (configured, contact) => {
  const keys = webpush.generateVAPIDKeys();
  new PushNotificationService(keys, resolveVapidSubject(configured));
  const receiver = webpush.generateVAPIDKeys();
  const { headers } = webpush.generateRequestDetails(
    { endpoint: 'https://web.push.apple.com/Q', keys: { p256dh: receiver.publicKey, auth: Buffer.alloc(16).toString('base64url') } }, 'x',
  );
  const claims = /t=[^.]+\.([^.]+)\./.exec(headers.Authorization as string)![1];
  expect(JSON.parse(Buffer.from(claims, 'base64url').toString()).sub).toBe(contact);
});
