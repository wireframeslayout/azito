import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../../utils/time', () => ({ formatRelativeTime: () => 'now' }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) => {
      if (key === 'chat:title') return 'チャット';
      if (key === 'notifications:kinds.chatQuestion') return `チャットの質問: ${values?.title ?? ''}`;
      return key;
    },
  }),
}));
import { NotificationRow } from './NotificationCenterPanel';

describe('NotificationRow', () => {
  it('renders firewall instructions in the notification', () => {
    const html = renderToStaticMarkup(createElement(NotificationRow, {
      notification: { id: '1', kind: 'server_firewall', title: 'Windows Firewall', body: 'Inspect the active rule', read: false, createdAt: Date.now() },
      onSelect: () => {},
    }));
    expect(html).toContain('Windows Firewall');
    expect(html).toContain('Inspect the active rule');
  });

  it('does not show the old #id title of a chat notification', () => {
    const html = renderToStaticMarkup(createElement(NotificationRow, {
      notification: {
        id: 'old', kind: 'qa', messageKey: 'notifications:kinds.chatQuestion', messageParams: { title: '#7' },
        sessionId: 7, projectId: 3, read: false, createdAt: Date.now(),
      },
      onSelect: () => {},
    }));
    expect(html).toContain('チャットの質問: チャット');
    expect(html).not.toContain('#7');
  });

  it('keeps a chat title that looks like #id when it is not the conversation id', () => {
    const html = renderToStaticMarkup(createElement(NotificationRow, {
      notification: {
        id: 'titled', kind: 'qa', messageKey: 'notifications:kinds.chatQuestion', messageParams: { title: '#899' },
        sessionId: 7, projectId: 3, read: false, createdAt: Date.now(),
      },
      onSelect: () => {},
    }));
    expect(html).toContain('チャットの質問: #899');
  });
});
