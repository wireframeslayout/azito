import { describe, it, expect } from 'vitest';
import enSettings from '../../i18n/locales/en/settings.json';
import jaSettings from '../../i18n/locales/ja/settings.json';
import type { SystemUpdateStatus } from '../../hooks/useSystemUpdate';
import { STATUS_LABEL_KEYS, updateStartRefusal, updateStatusLabel, updateStatusNotice, updateStatusTone } from './updateStatusView';

function lookup(tree: unknown, dotted: string): unknown {
  return dotted.split('.').reduce<unknown>((node, part) => {
    if (node === null || typeof node !== 'object') return undefined;
    return (node as Record<string, unknown>)[part];
  }, tree);
}

describe('update status view', () => {
  it.each([['ja', jaSettings], ['en', enSettings]])('%s has every status label and notice text', (_l, tree) => {
    for (const key of [...Object.values(STATUS_LABEL_KEYS), 'system.checkFailedDetail', 'system.noAssetDetail', 'system.githubRateLimited', 'system.githubRateLimitedUntil']) {
      expect(typeof lookup(tree, key), key).toBe('string');
    }
  });

  it('keeps no-asset apart from check-failed and from up-to-date', () => {
    expect(STATUS_LABEL_KEYS['no-asset']).not.toBe(STATUS_LABEL_KEYS['check-failed']);
    expect(STATUS_LABEL_KEYS['no-asset']).not.toBe(STATUS_LABEL_KEYS['up-to-date']);
    expect(updateStatusTone('no-asset')).toBe('orange');
    expect(updateStatusTone('check-failed')).toBe('red');
  });

  it('explains a missing asset with the version and the asset name, without the network advice', () => {
    const notice = updateStatusNotice({ status: 'no-asset', latestVersion: 'v0.11.2', missingAsset: 'azito-hub-v0.11.2-win32-x64.zip' });
    expect(notice).toEqual({
      severity: 'warning',
      key: 'system.noAssetDetail',
      values: { version: 'v0.11.2', asset: 'azito-hub-v0.11.2-win32-x64.zip' },
    });
    expect(lookup(enSettings, 'system.noAssetDetail')).not.toMatch(/network/i);
    expect(lookup(jaSettings, 'system.noAssetDetail')).not.toContain('ネットワーク');
  });

  it('keeps the network advice for a failed check', () => {
    expect(updateStatusNotice({ status: 'check-failed', latestVersion: null, missingAsset: null }))
      .toEqual({ severity: 'danger', key: 'system.checkFailedDetail', values: {} });
  });

  it('uses the rate-limit wording and preserves the supplied retry time', () => {
    expect(updateStatusNotice({ status: 'check-failed', latestVersion: null, missingAsset: null, checkError: { code: 'github_rate_limited', retryAt: '2030-03-17T17:46:40.000Z' } }))
      .toEqual({ severity: 'danger', key: 'system.githubRateLimitedUntil', values: { retryAt: new Date('2030-03-17T17:46:40.000Z').toLocaleString() } });
    expect(updateStatusNotice({ status: 'check-failed', latestVersion: null, missingAsset: null, checkError: { code: 'github_rate_limited', retryAt: null } }))
      .toEqual({ severity: 'danger', key: 'system.githubRateLimited', values: {} });
  });

  it('localizes structured thread and batch details and keeps unknown refusals unchanged', () => {
    const result = updateStartRefusal({ started: false, code: 'active_work', activeWork: [{ kind: 'batch', threadId: 8, title: 'Release', status: 'waiting_input', subThreadIds: [9, 10] }] }, ((key: string, values?: Record<string, unknown>) => `${key}:${JSON.stringify(values ?? {})}`) as never);
    expect(result).toContain('system.activeWorkIntro');
    expect(result).toContain('system.workBatch');
    expect(result).toContain('#9, #10');
    expect(updateStartRefusal({ started: false, error: 'raw server message' }, (() => 'fallback') as never)).toBe('raw server message');
  });

  it.each([['ja', jaSettings], ['en', enSettings]])('%s says how to stop each kind of work, and whose batch holds it', (_l, tree) => {
    for (const kind of ['taskWaits', 'workflowWaits']) {
      for (const status of ['running', 'in_progress', 'phase_review', 'waiting_input']) expect(typeof lookup(tree, `system.${kind}.${status}`)).toBe('string');
    }
    expect(lookup(tree, 'system.workBatchMember')).toContain('{{parentThreadId}}');
    const t = ((key: string) => key) as never;
    const refusal = updateStartRefusal({ started: false, code: 'active_work', activeWork: [
      { kind: 'workflow', threadId: 9, title: 'Sub', status: 'running', parentThreadId: 8, subThreadIds: [] },
      { kind: 'thread', threadId: 3, title: 'Old', status: 'phase_review', subThreadIds: [] },
    ] }, t);
    expect(refusal).toContain('system.workBatchMember');
    expect(refusal).toContain('system.workThread');
  });

  it.each<SystemUpdateStatus>(['up-to-date', 'update-available', 'disabled'])('has no notice for %s', (status) => {
    expect(updateStatusNotice({ status, latestVersion: 'v1.0.0', missingAsset: null })).toBeNull();
  });

  it('refuses a no-asset status that lacks its details instead of inventing text', () => {
    expect(() => updateStatusNotice({ status: 'no-asset', latestVersion: null, missingAsset: null })).toThrow();
  });

  it('translates a known status and shows an unknown one by its name instead of an empty chip', () => {
    const translate = (key: string): string => `t:${key}`;
    expect(updateStatusLabel('no-asset', translate)).toBe('t:system.statusNoAsset');
    expect(updateStatusLabel('something-new', translate)).toBe('something-new');
  });
});
