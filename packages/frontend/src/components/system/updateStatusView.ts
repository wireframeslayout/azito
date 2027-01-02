import type { SystemUpdateStatus, UpdateStatusResponse } from '../../hooks/useSystemUpdate';
import type { UpdateStartResult } from '../../hooks/useSystemUpdate';
import type { TFunction } from 'i18next';

export const STATUS_LABEL_KEYS: Record<SystemUpdateStatus, string> = {
  'up-to-date': 'system.statusUpToDate',
  'checking': 'system.statusChecking',
  'update-available': 'system.statusUpdateAvailable',
  'check-failed': 'system.statusCheckFailed',
  'no-asset': 'system.statusNoAsset',
  'confirming': 'system.statusConfirming',
  'running': 'system.statusRunning',
  'restarting': 'system.statusRestarting',
  'success': 'system.statusSuccess',
  'failed': 'system.statusFailed',
  'disabled': 'system.statusDisabled',
  'blocked': 'system.statusBlocked',
};

/** The chip text: the translated label, or the status name itself when the hub reports one this build does not know (a newer hub), so the chip is never empty. */
export function updateStatusLabel(status: string, translate: (key: string) => string): string {
  const key = (STATUS_LABEL_KEYS as Record<string, string | undefined>)[status];
  return key === undefined ? status : translate(key);
}

export type UpdateStatusTone = 'green' | 'accent' | 'red' | 'orange' | 'default';

export function updateStatusTone(status: SystemUpdateStatus): UpdateStatusTone {
  if (status === 'up-to-date' || status === 'success') return 'green';
  if (status === 'update-available') return 'accent';
  if (status === 'check-failed' || status === 'failed') return 'red';
  if (status === 'no-asset') return 'orange';
  return 'default';
}

/** The sentence under the status chip for a check that did not end in "up to date" / "update available". `danger`: the check itself failed; `warning`: it worked, but there is nothing this host can install. */
export interface UpdateStatusNotice {
  severity: 'danger' | 'warning';
  key: string;
  values: Record<string, string>;
}

/** What to say of GitHub's limit, with the time to try again when GitHub named one. */
export function rateLimitNotice(checkError: NonNullable<UpdateStatusResponse['checkError']>): UpdateStatusNotice {
  return checkError.retryAt === null
    ? { severity: 'danger', key: 'system.githubRateLimited', values: {} }
    : { severity: 'danger', key: 'system.githubRateLimitedUntil', values: { retryAt: new Date(checkError.retryAt).toLocaleString() } };
}

export function updateStatusNotice(status: Pick<UpdateStatusResponse, 'status' | 'latestVersion' | 'missingAsset' | 'checkError'>): UpdateStatusNotice | null {
  if (status.status === 'check-failed') {
    if (status.checkError?.code === 'github_rate_limited') return rateLimitNotice(status.checkError);
    return { severity: 'danger', key: 'system.checkFailedDetail', values: {} };
  }
  if (status.status === 'no-asset') {
    if (status.latestVersion === null || status.missingAsset === null) {
      throw new Error('a no-asset update status must carry latestVersion and missingAsset');
    }
    return { severity: 'warning', key: 'system.noAssetDetail', values: { version: status.latestVersion, asset: status.missingAsset } };
  }
  return null;
}

/** Builds the update refusal from codes and values so thread details follow the selected UI language. */
export function updateStartRefusal(result: UpdateStartResult, t: TFunction): string {
  if (result.code === 'github_rate_limited') {
    const notice = rateLimitNotice({ code: 'github_rate_limited', retryAt: result.retryAt ?? null });
    return t(notice.key, notice.values);
  }
  if (result.code !== 'active_work' || !result.activeWork?.length) return result.error ?? t('system.couldNotStart');
  const lines = result.activeWork.map((work) => {
    // A plain task is stopped on its own screen, a workflow in its thread's tab or in Actions.
    const waits = t(`system.${work.kind === 'thread' ? 'taskWaits' : 'workflowWaits'}.${work.status}`);
    const key = work.parentThreadId !== undefined ? 'system.workBatchMember'
      : work.kind === 'batch' ? 'system.workBatch' : work.kind === 'workflow' ? 'system.workWorkflow' : 'system.workThread';
    return t(key, {
      threadId: work.threadId,
      title: work.title,
      state: waits,
      parentThreadId: work.parentThreadId ?? '',
      subThreadIds: work.subThreadIds.map((id) => `#${id}`).join(', '),
    });
  });
  return `${t('system.activeWorkIntro', { count: lines.length })}\n${lines.map((line) => `• ${line}`).join('\n')}`;
}
