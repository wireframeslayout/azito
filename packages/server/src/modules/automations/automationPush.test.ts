import { describe, expect, it, vi } from 'vitest';
import type { PushSubscriptionRecord } from '../notifications/SqlitePushSubscriptionRepository';
import { notifyApprovalWaiting, notifyAutomationPaused, notifyIssuesUnreadable } from './automationPush';

const subscription = (lang: string, clientId: number | null): PushSubscriptionRecord => ({
  id: 1, endpoint: 'https://push.example/1', keysP256dh: 'k', keysAuth: 'a', createdAt: '', lang, clientId,
});

async function told(reason: 'changed' | 'failures', sub: PushSubscriptionRecord) {
  const sendToAll = vi.fn().mockResolvedValue({});
  await notifyAutomationPaused({ threadId: 7, projectId: 3, reason }, 'Nightly', {
    push: { sendToAll },
    subscriptions: { findAll: () => [sub] },
    clients: { find: (id) => ({ id, scope: id === 2 ? 'read' : 'operator' }) as never },
  });
  return (sendToAll.mock.calls[0][1] as (s: PushSubscriptionRecord) => { title: string; body: string; data: unknown })(sub);
}

describe('the push of an automation turned off', () => {
  it('says which of the two it was, and leads to the thread', async () => {
    expect(await told('changed', subscription('ja', null))).toEqual({
      title: 'AZITO: オートメーションを切りました',
      body: 'オートメーション「Nightly」は、動かす中身が変わったため切れました。確かめてから入れ直してください',
      data: { url: '/workspace/3?task=7', taskId: 7 },
    });
    expect(await told('failures', subscription('ja', null))).toMatchObject({ body: 'オートメーション「Nightly」は、3 回続けて失敗したため切れました' });
    expect(await told('changed', subscription('en', 1))).toMatchObject({
      body: 'Automation "Nightly" was turned off because what it runs has changed. Check it and turn it on again',
    });
    expect(await told('failures', subscription('en', 1))).toMatchObject({ body: 'Automation "Nightly" was turned off after failing 3 times in a row' });
  });

  it('gives a device that may only read the number of the thread, not the name', async () => {
    const shown = await told('failures', subscription('en', 2));
    expect(shown.body).toBe('Automation "#7" was turned off after failing 3 times in a row');
    expect(JSON.stringify(shown)).not.toContain('Nightly');
  });
});

describe('the push of an automation over issues', () => {
  const sent = async (notify: typeof notifyApprovalWaiting | typeof notifyIssuesUnreadable, sub: PushSubscriptionRecord) => {
    const sendToAll = vi.fn().mockResolvedValue({});
    await notify({ threadId: 7, projectId: 3, numbers: [4, 5] }, 'Fixer', {
      push: { sendToAll },
      subscriptions: { findAll: () => [sub] },
      clients: { find: (id) => ({ id, scope: id === 2 ? 'read' : 'operator' }) as never },
    });
    return (sendToAll.mock.calls[0][1] as (s: PushSubscriptionRecord) => { body: string })(sub).body;
  };

  it('names the issues by number, and the automation only to a device that may act', async () => {
    expect(await sent(notifyApprovalWaiting, subscription('ja', null))).toBe('オートメーション「Fixer」のイシュー #4 #5 が、始める前の承認を待っています');
    expect(await sent(notifyApprovalWaiting, subscription('en', 2))).toBe('Automation "#7": issue #4 #5 waits for your approval before it starts');
  });

  it('says it is still on when issues cannot be read', async () => {
    expect(await sent(notifyIssuesUnreadable, subscription('ja', null))).toContain('切れていません。次の見回りで続けます');
  });
});
