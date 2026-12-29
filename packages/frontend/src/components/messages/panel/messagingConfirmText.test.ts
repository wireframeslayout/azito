import { describe, expect, it } from 'vitest';
import en from '../../../i18n/locales/en/chat.json';
import { confirmTextKeys } from './messagingConfirmText';

describe('confirmTextKeys', () => {
  const unattended = 'messaging.confirm.unattended';
  it.each([
    [true, true, ['messaging.confirm.peers', 'messaging.confirm.usage']],
    [true, false, ['messaging.confirm.peers', 'messaging.confirm.usage', unattended]],
    [true, null, ['messaging.confirm.peers', 'messaging.confirm.usage', unattended]],
    [false, true, ['messaging.confirm.peers', 'messaging.confirm.noWake']],
    [false, false, ['messaging.confirm.peers', 'messaging.confirm.noWake', unattended]],
    [false, null, ['messaging.confirm.peers', 'messaging.confirm.noWake', unattended]],
  ])('wakes %s, asksPermission %s', (wakes, asksPermission, keys) => {
    expect(confirmTextKeys({ wakes, asksPermission })).toEqual(keys);
    for (const key of keys) expect(en.messaging.confirm).toHaveProperty(key.split('.')[2]);
  });
});
