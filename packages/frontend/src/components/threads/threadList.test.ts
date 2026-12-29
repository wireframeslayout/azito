import { describe, expect, it } from 'vitest';
import { buildThreadTree, holdOrder, threadRows, visibleThreads } from './threadList';
import { aChat, aThread, at } from './testThreads';

const keys = (rows: ReturnType<typeof threadRows>) => rows.map((row) => [row.key, row.level]);

describe('the tree of threads', () => {
  it('puts subthreads under their parent, which rises with them', () => {
    const tree = buildThreadTree([aThread(1), aThread(2), aThread(3, { parentId: 1, lastActivityAt: at(90) })], []);
    expect(tree.map((node) => node.thread.id)).toEqual([1, 2]);
    expect(tree[0].children.map((node) => node.thread.id)).toEqual([3]);
  });

  it('keeps a subthread whose parent is not listed beside the others', () => {
    const tree = buildThreadTree([aThread(1), aThread(2, { parentId: 99 })], []);
    expect(tree.map((node) => node.thread.id)).toEqual([2, 1]);
  });

  it('draws rows for two conversations or more, and none for one or an archived one', () => {
    const chats = [aChat(11, 2), aChat(12, 3), aChat(13, 3), aChat(14, 2, { archivedAt: at(1) })];
    const rows = threadRows(buildThreadTree([aThread(1), aThread(2), aThread(3)], chats), new Set([1, 2, 3]), null);
    expect(keys(rows)).toEqual([['t:3', 1], ['c:13', 2], ['c:12', 2], ['t:2', 1], ['t:1', 1]]);
    expect(rows.map((row) => row.kind === 'thread' && row.expandable)).toEqual([true, false, false, false, false]);
  });

  it('keeps the newest ones and whatever must not be left out', () => {
    const tree = buildThreadTree(Array.from({ length: 30 }, (_, i) => aThread(i + 1)), []);
    expect(visibleThreads(tree, 7, (node) => node.thread.id === 2).map((node) => node.thread.id)).toEqual([30, 29, 28, 27, 26, 25, 24, 2]);
  });

  it('holds the order it had, with what is new after it', () => {
    const held = new Map([['b', 0], ['a', 1]]);
    expect(holdOrder(['c', 'a', 'b'], held, (key) => key)).toEqual(['b', 'a', 'c']);
    expect(holdOrder(['c', 'a'], null, (key) => key)).toEqual(['c', 'a']);
  });
});
