import type { InlineMessages } from './placeMessages';
import { readMessages, type InlineMessage } from './pendingContract';

const GROWTH_INTERVAL_MS = 10_000;
const IDS_PER_READ = 100;

export const NO_MESSAGES: InlineMessages = { byId: new Map(), unavailable: new Set() };

/**
 * Reads the messages of one conversation, one request at a time. What was read is kept when a later read fails; `publish`
 * is called only when something changed, so that the log is not drawn again for nothing.
 */
export function createMessageReader(number: number, noticeIds: () => readonly string[], publish: (messages: InlineMessages) => void) {
  const byId = new Map<string, InlineMessage>();
  /** Asked for and not returned: not asked for again. */
  const missing = new Set<string>();
  /** Not read because the request failed: asked for again at the next read. */
  const failed = new Set<string>();
  let changed = false;
  let stopped = false;
  let chain = Promise.resolve();
  let listedAt = 0;
  let lastUuid: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const keep = (rows: InlineMessage[]) => {
    for (const row of rows) {
      if (failed.delete(row.id) || JSON.stringify(byId.get(row.id)) !== JSON.stringify(row)) changed = true;
      byId.set(row.id, row);
    }
  };
  const mark = (set: Set<string>, id: string) => {
    if (!set.has(id)) changed = true;
    set.add(id);
  };

  const readList = async () => {
    listedAt = Date.now();
    try {
      keep(await readMessages(number));
    } catch {
      // What was read stays; the notices that are still unread are asked for by ID below, and marked there if that fails too.
    }
  };
  const readUnlisted = async () => {
    const wanted = noticeIds().filter((id) => !byId.has(id) && !missing.has(id));
    for (let from = 0; from < wanted.length; from += IDS_PER_READ) {
      const ids = wanted.slice(from, from + IDS_PER_READ);
      try {
        keep(await readMessages(number, ids));
        for (const id of ids.filter((id) => !byId.has(id))) {
          failed.delete(id);
          mark(missing, id);
        }
      } catch {
        for (const id of ids) mark(failed, id);
      }
    }
  };
  const run = (withList: boolean) => {
    chain = chain.then(async () => {
      if (stopped) return;
      if (withList) await readList();
      await readUnlisted();
      if (stopped || !changed) return;
      changed = false;
      publish({ byId: new Map(byId), unavailable: new Set([...missing, ...failed]) });
    });
  };

  return {
    read: () => run(true),
    /** New notices came into view. Before the first list there is nothing to compare them with: that read takes them. */
    readNotices: () => { if (listedAt > 0) run(false); },
    /** The record now ends at `uuid`: what grew is followed by a read, at most one in ten seconds. */
    recordEndsAt: (uuid: string) => {
      const grew = lastUuid !== undefined && lastUuid !== uuid;
      lastUuid = uuid;
      if (!grew || timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        run(true);
      }, Math.max(0, listedAt + GROWTH_INTERVAL_MS - Date.now()));
    },
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
