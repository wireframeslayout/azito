import { callApiWithStatus } from '../../../api/contractClient';
import type { ActionStore } from '../actionStore';
import { itemKey, type DetailRead } from '../actionTypes';
import { withTimeout } from '../useSendAnswers';
import type { Draft } from '../answerDrafts';
import { realigned } from '../draftAnswer';
import { kindOf } from './detailKinds';

/** Reads one item into the store. False when it could not be read; the store holds why. */
export async function readDetail(store: ActionStore, key: string): Promise<boolean> {
  const at = key.indexOf(':');
  const params = { source: key.slice(0, at), itemId: key.slice(at + 1) };
  const seq = store.beginDetailRead(key);
  try {
    const { status, body } = await withTimeout((signal) => callApiWithStatus(
      'GET /api/waiting-items/:source/:itemId', { params: params as { source: DetailRead['item']['source']; itemId: string } }, { signal },
    ));
    if (status === 404) {
      store.setDetail(key, seq, null, {});
      return true;
    }
    if (status !== 200) {
      store.setDetailError(key, seq, (body as { error?: string } | null)?.error ?? `HTTP ${status}`);
      return false;
    }
    const read = body as DetailRead;
    const kind = kindOf(read.item.source);
    const last = store.getState().details[key]?.read;
    const realign = kind?.questions && ((draft: Draft) => realigned(
      draft, read.item, kind.parts!(read.detail, read.item), last ? kind.parts!(last.detail, last.item) : undefined,
      kind.questions!, kind.used!,
    ));
    store.setDetail(key, seq, read, kind?.contentOf(read.detail) ?? {}, read.item.open ? realign : undefined);
    // The list is behind what was just read.
    const listed = store.getState().list?.items.find((item) => itemKey(item) === key);
    if (listed && listed.rev !== read.item.rev) store.reread();
    return true;
  } catch (err) {
    store.setDetailError(key, seq, err instanceof Error ? err.message : String(err));
    return false;
  }
}
