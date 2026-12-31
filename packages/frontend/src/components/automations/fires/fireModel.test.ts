// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import i18n from '../../../i18n';
import type { AutomationFireView } from '@azito/contract';
import { aFire } from '../testAutomations';
import { fireReason, REASONS } from './fireReason';
import { destinationOfFire, fireRows, operationOf, resultOf } from './fireModel';
import { mergeNewest } from './useAutomationFires';

const skipped = (id: number) => aFire(id, { state: 'skipped', reason: 'busy' });
const keys = (rows: ReturnType<typeof fireRows>) => rows.map((row) => row.key);

describe('how a fire stands', () => {
  it('says every state and outcome', () => {
    const states: [Partial<AutomationFireView>, string][] = [
      [{ state: 'waiting_approval' }, 'waiting_approval'], [{ state: 'reserved' }, 'queued'], [{ state: 'started' }, 'running'],
      [{ state: 'ended', outcome: 'completed' }, 'done'], [{ state: 'ended', outcome: 'stopped' }, 'stopped'],
      [{ state: 'skipped' }, 'skipped'], [{ state: 'failed' }, 'failed'], [{ state: 'cancelled' }, 'cancelled'],
    ];
    for (const [fire, result] of states) expect(resultOf(aFire(1, fire))).toBe(result);
  });

  it('leads to the action while a person is asked, to the subthread where there is one, and nowhere else', () => {
    expect(destinationOfFire(aFire(1, { state: 'waiting_approval' }))).toBe('action');
    expect(destinationOfFire(aFire(1, { childThreadId: 9, childThread: 'archived' }))).toBe('thread');
    expect(destinationOfFire(aFire(1, { childThreadId: 9, childThread: 'gone' }))).toBeNull();
    expect(destinationOfFire(aFire(1, { childThreadId: null, childThread: null }))).toBeNull();
  });

  it('offers what can be done with it', () => {
    const issue = { number: 4, title: 'x', author: 'a' };
    expect(operationOf(aFire(1, { state: 'reserved' }), 'fixed')).toBe('cancel');
    expect(operationOf(aFire(1, { state: 'waiting_approval', issue }), 'issues')).toBe('cancel');
    expect(operationOf(aFire(1, { state: 'started' }), 'fixed')).toBe('stop');
    expect(operationOf(aFire(1, { state: 'failed', issue }), 'issues')).toBe('rerun');
    expect(operationOf(aFire(1, { state: 'failed', issue }), 'fixed')).toBeNull();
    expect(operationOf(aFire(1, { state: 'ended' }), 'issues')).toBeNull();
  });

  it('has words for every reason in both languages, and shows a code it does not know', async () => {
    for (const language of ['ja', 'en']) {
      await i18n.changeLanguage(language);
      const t = i18n.getFixedT(language, 'automations');
      for (const code of REASONS) expect(i18n.exists(`automations:fires.reason.${code}`, { lng: language }), `${language} ${code}`).toBe(true);
      expect(fireReason(t, 'something_new')).toContain('something_new');
      expect(fireReason(t, null)).toBeNull();
    }
  });
});

describe('skipped fires said as one', () => {
  const fires = [aFire(6, { state: 'started' }), skipped(5), skipped(4), skipped(3), aFire(2), skipped(1)];

  it('folds two or more in a row, and shows them one by one when opened', () => {
    const known = new Map<number, string>();
    expect(keys(fireRows(fires, new Set(), false, known))).toEqual(['f:6', 's:3', 'f:2', 'f:1']);
    expect(keys(fireRows(fires, new Set(['s:3']), false, known))).toEqual(['f:6', 's:3', 'f:5', 'f:4', 'f:3', 'f:2', 'f:1']);
  });

  it('keeps the key of a group that grows at either end, and says that more may be among the ones not read', () => {
    const known = new Map<number, string>();
    fireRows([skipped(5), skipped(4)], new Set(), true, known);
    const grown = fireRows([skipped(6), skipped(5), skipped(4), skipped(3)], new Set(), true, known);
    expect(grown).toMatchObject([{ key: 's:4', count: 4, more: true }]);
  });
});

describe('reading again over what is held', () => {
  const held = { fires: [aFire(3), aFire(2), aFire(1, { state: 'waiting_approval' })], nextBefore: null };

  it('takes what is new and what changed, and keeps the older ones', () => {
    const merged = mergeNewest(held, { pages: { fires: [aFire(4), aFire(3, { state: 'failed' })], nextBefore: 3 }, singles: [aFire(1, { state: 'cancelled' })] });
    expect(merged.fires.map((fire) => [fire.id, fire.state])).toEqual([[4, 'ended'], [3, 'failed'], [2, 'ended'], [1, 'cancelled']]);
    expect(merged.nextBefore).toBeNull();
  });

  it('lets go of what it held when what was read does not reach it', () => {
    const merged = mergeNewest(held, { pages: { fires: [aFire(9), aFire(8)], nextBefore: 8 }, singles: [] });
    expect(merged).toEqual({ fires: [aFire(9), aFire(8)], nextBefore: 8 });
  });
});
