import type { TFunction } from 'i18next';
import { callApiWithStatus } from '../../../../api/contractClient';
import { hasSavedBrowserTab } from '../../../../hooks/useTabPersistence';
import { browserTabKey, isAgentBrowserGroup } from '../../../../lib/browserGroup';
import type { CloseConfirm, TabData } from '../tabs/tabTypes';
import { isViewLive } from './liveViews';

/** A close is not left waiting longer than this for the hub: what it does not tell in time is not known. */
const STATUS_WAIT_MS = 3000;

/** Whether another window or device is connected to the browser; `unknown` also where the hub does not list it (an agent server). */
async function connectedElsewhere({ serverName, groupId }: TabData['browser']): Promise<'none' | 'inUse' | 'unknown'> {
  const key = browserTabKey(serverName, groupId);
  const wasLive = isViewLive(key);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const answer = await Promise.race([
      callApiWithStatus('GET /api/browser/status', { query: { server: serverName } }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), STATUS_WAIT_MS); }),
    ]);
    if (answer.status !== 200) return 'unknown';
    const pages = answer.body.pages.filter((page) => page.group === groupId);
    if (pages.length === 0) return 'unknown';
    const connected = pages.reduce((sum, page) => sum + page.clientCount, 0);
    // Its own connection is taken off only where it stood all along: taking off one too many would close without asking.
    return connected - (wasLive && isViewLive(key) ? 1 : 0) > 0 ? 'inUse' : 'none';
  } catch (error) {
    console.error('Who is connected to the browser could not be asked', error);
    return 'unknown';
  } finally {
    clearTimeout(timer);
  }
}

/** Closing a tab can close the browser on the server: asked first where it is, or may be, someone else's too. */
export function confirmBrowserClose(
  { data, isLast, t }: { data: TabData['browser']; isLast: boolean; t: TFunction },
): CloseConfirm | null | Promise<CloseConfirm | null> {
  if (!isLast) return null;
  const ask = (reason: 'agent' | 'otherScreen' | 'notMade' | 'inUse' | 'unknown'): CloseConfirm => ({
    title: t('workspace:frame.next.browser.close.title'),
    message: t(`workspace:frame.next.browser.close.${reason}`),
    confirmLabel: t('workspace:frame.next.browser.close.tabOnly'),
    releaseLabel: t('workspace:frame.next.browser.close.browserToo'),
  });
  if (isAgentBrowserGroup(data.groupId)) return ask('agent');
  if (hasSavedBrowserTab(data.serverName, data.groupId)) return ask('otherScreen');
  if (!data.made) return ask('notMade');
  return connectedElsewhere(data).then((elsewhere) => (elsewhere === 'none' ? null : ask(elsewhere)));
}
