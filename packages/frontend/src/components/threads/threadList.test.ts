import { describe, expect, it } from 'vitest';
import { buildThreadTree, rowGroups, threadRows, visibleThreads } from './threadList';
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
    const rows = threadRows(rowGroups(buildThreadTree([aThread(1), aThread(2), aThread(3)], chats), null, new Map()), new Set([1, 2, 3]), 0);
    expect(keys(rows)).toEqual([['t:3', 1], ['c:13', 2], ['c:12', 2], ['t:2', 1], ['t:1', 1]]);
    expect(rows.map((row) => row.kind === 'thread' && row.expandable)).toEqual([true, false, false, false, false]);
  });

  it('keeps the newest ones and whatever must not be left out', () => {
    const tree = buildThreadTree(Array.from({ length: 30 }, (_, i) => aThread(i + 1)), []);
    expect(visibleThreads(tree, 7, (node) => node.thread.id === 2).map((node) => node.thread.id)).toEqual([30, 29, 28, 27, 26, 25, 24, 2]);
  });

  it('takes in no row that is not on screen while they are held', () => {
    const tree = buildThreadTree([aThread(1), aThread(2), aThread(3, { parentId: 2 })], []);
    const rows = threadRows(rowGroups(tree, new Set(['t:2']), new Map()), new Set([2]), 0);
    expect(keys(rows)).toEqual([['t:2', 1]]);
  });

  it('says where each row stands among its siblings, what follows the list included', () => {
    const tree = buildThreadTree([aThread(1), aThread(2), aThread(3, { parentId: 2 })], [aChat(11, 2), aChat(12, 2)]);
    const rows = threadRows(rowGroups(tree, null, new Map()), new Set([2]), 1);
    expect(rows.map((row) => [row.key, row.posinset, row.setsize])).toEqual([
      ['t:2', 1, 3], ['c:12', 1, 3], ['c:11', 2, 3], ['t:3', 3, 3], ['t:1', 2, 3],
    ]);
  });
});
