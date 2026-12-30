import { callApiWithStatus } from '../../api/contractClient';
import type { WaitingItem } from './actionTypes';

/**
 * Whether the hub says the item of this key is closed, or knows none. What is in an archived thread is not listed and is still
 * open. Rejects where the hub did not say.
 */
export async function isClosed(key: string): Promise<boolean> {
  const at = key.indexOf(':');
  const params = { source: key.slice(0, at) as WaitingItem['source'], itemId: key.slice(at + 1) };
  const { status, body } = await callApiWithStatus('GET /api/waiting-items/:source/:itemId', { params });
  if (status === 404) return true;
  if (status !== 200) throw new Error(`HTTP ${status}`);
  return !(body as { item: WaitingItem }).item.open;
}
