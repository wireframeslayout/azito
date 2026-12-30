import { callApi } from '../../../../api/contractClient';
import { failureOf } from '../../../../lib/failureReason';
import type { TabData, TabEnd } from '../tabs/tabTypes';

/** Closes the browser on the server, also for whoever else is using it: asked every time. */
export const endBrowser: TabEnd<TabData['browser']> = {
  label: (t) => t('workspace:frame.next.browser.end.label'),
  confirm: (t) => ({
    title: t('workspace:frame.next.browser.end.title'),
    message: t('workspace:frame.next.browser.end.message'),
    confirmLabel: t('workspace:frame.next.browser.end.confirm'),
  }),
  run: async ({ serverName, groupId }, t) => {
    const failure = await failureOf(callApi('POST /api/browser/close-group', { body: { server: serverName, group: groupId } }));
    return failure === null ? null : t('workspace:frame.next.browser.end.failed', { error: failure });
  },
};
