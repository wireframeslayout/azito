import { callApiWithStatus } from '../../../api/contractClient';
import type { InlineMessage, InlineMessages } from './placeMessages';

const GROWTH_INTERVAL_MS = 10_000;
const IDS_PER_READ = 100;
/** What the hub takes as an ID (`z.uuid()` in the contract): one that is not refuses the whole request. */
const MESSAGE_ID = /^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|0{8}-0{4}-0{4}-0{4}-0{12}|f{8}-f{4}-f{4}-f{4}-f{12})$/i;

export const NO_MESSAGES: InlineMessages = { byId: new Map(), sent: [], unavailable: new Set() };

class MessagesReadError extends Error {
  constructor(readonly status: number) {
    super(`messages: HTTP ${status}`);
  }
}

async function readMessages(number: number, ids?: readonly string[]): Promise<InlineMessage[]> {
  const query = { number: `W-${number}`, ...(ids && { ids: ids.join(',') }) };
  const { status, body } = await callApiWithStatus('GET /api/messages', { query });
  if (status !== 200 || !Array.isArray(body)) throw new MessagesReadError(status);
  return body;
}

interface ReaderOptions {
  noticeIds: () => readonly string[];
  /** Whether the conversation is in front of the person: nothing is asked for while it is not. */
  isActive: () => boolean;
  /** Called only when something changed, so that the log is not drawn again for nothing. */
  publish: (messages: InlineMessages) => void;
}

/**
 * Reads the messages of one conversation, one read at a time: what is asked for during a read is one more read after it.
 * What was read is kept when a later read fails.
 */
export function createMessageReader(number: number, { noticeIds, isActive, publish }: ReaderOptions) {
  const byId = new Map<string, InlineMessage>();
  /** Newest first, as the list answers: a time has only seconds, so the order within one is the hub's. */
  let order: string[] = [];
  /** Asked for and not returned, or not an ID at all: not asked for again. */
  const missing = new Set<string>();
  /** Not read because the request failed: asked for again at the next read. */
  const failed = new Set<string>();
  let changed = false;
  let stopped = false;
  let running = false;
  let wantsList = false;
  let wantsGrowth = false;
  let wantsNotices = false;
  let listedAt: number | undefined;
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
  const messages = (): InlineMessages => ({
    byId: new Map(byId),
    sent: order.map((id) => byId.get(id)!).filter((message) => message.direction === 'out').reverse(),
    unavailable: new Set([...missing, ...failed]),
  });

  /** Returns the IDs of sent messages still on their way that the list no longer holds. */
  const readList = async (): Promise<string[]> => {
    try {
      const rows = await readMessages(number);
      keep(rows);
      const listed = new Set(rows.map((row) => row.id));
      const rest = order.filter((id) => !listed.has(id));
      order = [...listed, ...rest];
      return rest.filter((id) => {
        const message = byId.get(id)!;
        return message.direction === 'out' && (message.state === 'pending' || message.state === 'notified');
      });
    } catch {
      // What was read stays; the notices that are still unread are asked for by ID below, and marked there if that fails too.
      return [];
    }
  };
  const readIds = async (wanted: string[]) => {
    for (const id of wanted.filter((id) => !MESSAGE_ID.test(id))) mark(missing, id);
    const asked = wanted.filter((id) => MESSAGE_ID.test(id));
    for (let from = 0; from < asked.length; from += IDS_PER_READ) {
      const ids = asked.slice(from, from + IDS_PER_READ);
      try {
        const rows = await readMessages(number, ids);
        keep(rows);
        order.push(...rows.map((row) => row.id).filter((id) => !order.includes(id)));
        for (const id of ids.filter((id) => !byId.has(id))) {
          failed.delete(id);
          mark(missing, id);
        }
      } catch (error) {
        const refused = error instanceof MessagesReadError && error.status === 400;
        for (const id of ids) mark(refused ? missing : failed, id);
      }
    }
  };

  const growthDue = () => (listedAt === undefined ? 0 : listedAt + GROWTH_INTERVAL_MS - Date.now());
  const hold = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const pump = () => {
    if (stopped || running || !isActive()) return;
    const list = wantsList || (wantsGrowth && growthDue() <= 0);
    if (!list && !wantsNotices) {
      if (wantsGrowth && timer === undefined) {
        timer = setTimeout(() => {
          timer = undefined;
          pump();
        }, growthDue());
      }
      return;
    }
    running = true;
    wantsNotices = false;
    if (list) {
      hold();
      wantsList = false;
      wantsGrowth = false;
      listedAt = Date.now();
    }
    void (async () => {
      const unlisted = list ? await readList() : [];
      await readIds([...unlisted, ...noticeIds().filter((id) => !byId.has(id) && !missing.has(id))]);
      running = false;
      if (stopped) return;
      if (changed) {
        changed = false;
        publish(messages());
      }
      pump();
    })();
  };

  return {
    read: () => {
      wantsList = true;
      pump();
    },
    /** New notices came into view. Before the first list there is nothing to compare them with: that read takes them. */
    readNotices: () => {
      if (listedAt === undefined) return;
      wantsNotices = true;
      pump();
    },
    /** The record now ends at `uuid`: what grew is followed by a read, at most one in ten seconds. */
    recordEndsAt: (uuid: string) => {
      const grew = lastUuid !== undefined && lastUuid !== uuid;
      lastUuid = uuid;
      if (!grew) return;
      wantsGrowth = true;
      pump();
    },
    /** Takes away the read that is scheduled; what it was for is kept until `resume` or `read`. */
    hold,
    resume: pump,
    stop: () => {
      stopped = true;
      hold();
    },
  };
}
