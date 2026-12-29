import { mergeFinishedEntry } from "./finishedWindows";
import { describe, it, expect } from 'vitest';
import { DEFAULT_FINISHED_RETENTION } from './finishedRetentionSettings';
import {
  activityKey,
  activityKeyForEntry,
  markSeen,
  pruneFinished,
  removeDeletedFinished,
  upsertFinished,
  type FinishedEntry,
} from './finishedWindows';

function entry(overrides: Partial<FinishedEntry> = {}): FinishedEntry {
  return { serverName: 'local', target: 'azito:win--a', finishedAt: 1_000, ...overrides };
}

describe('pruneFinished', () => {
  it('drops entries older than the TTL and keeps the rest', () => {
    const now = 10 * DEFAULT_FINISHED_RETENTION.retentionMs;
    const fresh = entry({ target: 'azito:fresh', finishedAt: now - 60_000 });
    const stale = entry({ target: 'azito:stale', finishedAt: now - DEFAULT_FINISHED_RETENTION.retentionMs - 1 });
    expect(pruneFinished([fresh, stale], now)).toEqual([fresh]);
  });

  it('returns the same reference when nothing expired (no needless re-render)', () => {
    const now = 10 * DEFAULT_FINISHED_RETENTION.retentionMs;
    const list = [entry({ finishedAt: now - 1 })];
    expect(pruneFinished(list, now)).toBe(list);
  });
});

describe('upsertFinished', () => {
  it('appends a completion for a window with no finished row yet', () => {
    const list = [entry({ target: 'azito:other' })];
    const added = entry({ target: 'azito:win--a', finishedAt: 5_000 });
    expect(upsertFinished(list, added)).toEqual([list[0], added]);
  });

  it('replaces the existing row for the same window instead of discarding the new completion', () => {
    // 同じウィンドウが2ターン目を開始・完了した場合（ポーリング間隔内で working を挟むこともある）。
    // 古い行を据え置くと「完了 · 今」が更新されず、未読数にも出ない（未読キーは finishedAt を含む）。
    const first = entry({ finishedAt: 1_000, label: 'old', taskId: 1 });
    const second = entry({ finishedAt: 9_000, label: 'new', taskId: 2 });
    const result = upsertFinished([first], second);
    expect(result).toEqual([second]);
    expect(result[0].finishedAt).toBe(9_000);
  });

  it('matches on server+target, not on the other metadata', () => {
    const first = entry({ serverName: 'local', target: 'azito:win--a', finishedAt: 1_000 });
    const otherServer = entry({ serverName: 'remote', target: 'azito:win--a', finishedAt: 2_000 });
    expect(upsertFinished([first], otherServer)).toHaveLength(2);
  });
});

describe('activityKey with windowId', () => {
  it('uses wid: prefix when windowId is provided', () => {
    expect(activityKey('local', 'azito:win--a', 42)).toBe('wid:42');
  });

  it('falls back to windowKey when windowId is undefined', () => {
    expect(activityKey('local', 'azito:win--a')).toBe(activityKey('local', 'azito:win--a', undefined));
  });

  it('activityKeyForEntry uses windowId when available', () => {
    const e = entry({ windowId: 99 });
    expect(activityKeyForEntry(e)).toBe('wid:99');
  });

  it('activityKeyForEntry falls back to target when no windowId', () => {
    const e = entry({ windowId: undefined });
    expect(activityKeyForEntry(e)).toBe(activityKey('local', 'azito:win--a'));
  });
});

describe('upsertFinished with windowId', () => {
  it('matches by windowId when present', () => {
    const first = entry({ windowId: 10, finishedAt: 1_000 });
    const second = entry({ windowId: 10, target: 'azito:different', finishedAt: 9_000 });
    const result = upsertFinished([first], second);
    expect(result).toHaveLength(1);
    expect(result[0].finishedAt).toBe(9_000);
  });

  it('does not match windowId entry with target-only entry', () => {
    const withId = entry({ windowId: 10, finishedAt: 1_000 });
    const withoutId = entry({ target: 'azito:win--a', finishedAt: 2_000 });
    const result = upsertFinished([withId], withoutId);
    expect(result).toHaveLength(2);
  });
});

describe('removeDeletedFinished', () => {
  it('uses IDs when both exist and server and target otherwise', () => {
    const rows = [entry({ windowId: 1 }), entry({ windowId: 2 }), entry(),
      entry({ serverName: 'remote' }), entry({ target: 'other' })];
    expect(removeDeletedFinished(rows, { serverName: 'local', target: 'azito:win--a', windowId: 1 }))
      .toEqual([rows[1], rows[3], rows[4]]);
    expect(removeDeletedFinished(rows, { serverName: 'local', target: 'azito:win--a' }))
      .toEqual([rows[3], rows[4]]);
    expect(removeDeletedFinished(rows, { serverName: 'remote', target: 'other', windowId: 1 }))
      .toEqual([rows[1], rows[2], rows[3], rows[4]]);
  });
});

describe('removeDeletedFinished pane targets', () => {
  it.each([['azito:win--a.1', 'azito:win--a'], ['azito:win--a', 'azito:win--a.2']])('matches %s with %s when an ID is missing', (rowTarget, deletedTarget) => {
    expect(removeDeletedFinished([entry({ target: rowTarget, windowId: 1 })], { serverName: 'local', target: deletedTarget })).toEqual([]);
    expect(removeDeletedFinished([entry({ target: rowTarget })], { serverName: 'local', target: deletedTarget, windowId: 1 })).toEqual([]);
  });
});

describe('mergeFinishedEntry', () => {
  it('retains prior display metadata when completion omits it', () => {
    const previous = { serverName: 'local', target: 's:w', paneName: 'Latest', taskTitle: 'Task', paneTitle: 'Pane' };
    const result = mergeFinishedEntry({ serverName: 'local', target: 's:w', paneName: '', finishedAt: 1 }, previous);
    expect(result).toMatchObject({ paneName: 'Latest', taskTitle: 'Task', paneTitle: 'Pane' });
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  it('retains the W-number of a conversation when a later completion omits it', () => {
    const previous = { serverName: 'local', target: '', sessionId: 1, label: '前の会話', sessionNumber: 90 };
    const result = mergeFinishedEntry({ serverName: 'local', target: '', sessionId: 1, finishedAt: 1 }, previous);
    expect(result.sessionNumber).toBe(90);
  });
});

describe('confirmed history retention', () => {
  it('keeps unread entries and the newest confirmed entries, then expires both', () => {
    const rows = [
      { serverName: 's', target: 's:1', finishedAt: 100, seenAt: 101 },
      { serverName: 's', target: 's:2', finishedAt: 200, seenAt: 201 },
      { serverName: 's', target: 's:3', finishedAt: 300 },
    ];
    expect(pruneFinished(rows, 400, { maxCount: 1, retentionMs: 1000 }).map((r) => r.target)).toEqual(['s:2', 's:3']);
    expect(pruneFinished(rows, 400, { maxCount: 0, retentionMs: 1000 }).map((r) => r.target)).toEqual(['s:3']);
    expect(pruneFinished(rows, 400, { maxCount: 10, retentionMs: 150 }).map((r) => r.target)).toEqual(['s:3']);
  });
});


describe('markSeen', () => {
  it('only marks matching unread entries and preserves the reference when unchanged', () => {
    const rows = [entry({ seenAt: 20 }), entry({ target: 's:other' })];
    expect(markSeen(rows, 30, () => false)).toBe(rows);
    const seen = markSeen(rows, 30, () => true);
    expect(seen[0]).toBe(rows[0]);
    expect(seen[1].seenAt).toBe(30);
    expect(markSeen(seen, 40, () => true)).toBe(seen);
  });
});
