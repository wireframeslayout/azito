import type { RouteResponse } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { CopyableCommand, VisibleText } from '../../../ui';
import BatchReason from '../../../threads/workflow/batch/BatchReason';
import { readBatchReason } from '../../../threads/workflow/reasonText';
import { choiceLabel } from '../../actionTypes';
import RadioChoices from '../RadioChoices';
import { contentKey, defineKind, type DetailProps } from '../kindTypes';

type Detail = Extract<RouteResponse<'GET /api/waiting-items/:source/:itemId'>['detail'], { dependents: unknown }>;
type ItemDraft = { action: string };

/** The reasons whose work by hand is done in the sub-thread's folder. */
const WORK_IN_SUB: ReadonlySet<string> = new Set([
  'sub_worktree_missing', 'sub_branch_changed', 'sub_operation_in_progress', 'sub_uncommitted', 'sub_not_done', 'sub_changed',
  'fix_without_merge', 'fix_blocked_by_untracked', 'resume_changed', 'child_failed', 'child_stopped', 'child_lost', 'start_refused',
]);

/**
 * The folders a person may go to: both of a merge that stopped, the one the reason is about first; else the sub-thread's,
 * where the reason asks for work in it.
 */
function workFolders({ reason, merge, retry }: Detail): Array<{ name: 'parentFolder' | 'subFolder'; path: string; branch: string | null }> {
  const { main } = readBatchReason(reason);
  const inSub = main !== null && WORK_IN_SUB.has(main);
  const sub = { name: 'subFolder' as const, ...(merge ? merge.sub : { path: inSub ? retry.path : null, branch: null }) };
  const parent = { name: 'parentFolder' as const, path: merge?.parent.path ?? null, branch: merge?.parent.branch ?? null };
  return (inSub ? [sub, parent] : [parent, sub]).flatMap(({ path, ...rest }) => (path === null ? [] : [{ ...rest, path }]));
}

/**
 * A branch name that reads as one word in every shell the command may be pasted into. git also takes `;`, `$` and the like
 * in a name: no command is offered for one of those.
 */
const PLAIN_NAME = /^[\p{L}\p{M}\p{N}._/-]+$/u;

function renameCommand({ branch, renameTo }: NonNullable<Detail['retry']['heldBranch']>): string | null {
  return renameTo !== null && PLAIN_NAME.test(branch) && PLAIN_NAME.test(renameTo) ? `git branch -m ${branch} ${renameTo}` : null;
}

function Content({ detail }: DetailProps<Detail, ItemDraft>) {
  const { t } = useTranslation('workspace');
  const { retry, merge } = detail;
  const rename = retry.heldBranch && renameCommand(retry.heldBranch);
  return (
    <>
      {detail.attempt > 0 && <p className="action-meta-line">{t('actions.detail.step.attempt', { attempt: detail.attempt })}</p>}
      <section className="action-section">
        <h4>{t('actions.detail.item.reason')}</h4>
        <BatchReason reason={detail.reason} withNext />
        {workFolders(detail).map(({ name, path, branch }) => (
          <div key={name}>
            <p className="action-meta-line">
              <VisibleText text={branch === null ? t(`actions.detail.item.${name}Only`) : t(`actions.detail.item.${name}`, { branch })} />
            </p>
            <CopyableCommand command={path} />
          </div>
        ))}
      </section>
      {merge?.seenHead != null && (
        <section className="action-section">
          <h4>{t('actions.detail.item.merge')}</h4>
          <p className="action-meta-line">
            <VisibleText text={t('actions.detail.item.headMoved', { known: merge.knownHead?.slice(0, 12) ?? '—', seen: merge.seenHead.slice(0, 12) })} />
          </p>
        </section>
      )}
      {detail.dependents.length > 0 && (
        <section className="action-section">
          <h4>{t('actions.detail.item.dependents')}</h4>
          {detail.dependents.map(({ threadId, title }) => (
            <p key={threadId} className="action-meta-line"><VisibleText text={`#${threadId} ${title}`} oneLine /></p>
          ))}
        </section>
      )}
      <section className="action-section">
        <h4>{t('actions.detail.item.retry')}</h4>
        <p className="action-meta-line">
          {!retry.continues && retry.takenPath !== null && <VisibleText text={t('actions.detail.item.takenFolder', { path: retry.takenPath })} />}
          {!retry.continues && retry.takenPath === null && retry.heldBranch === null && t('actions.detail.item.newWorktree')}
          {retry.continues && (retry.uncommittedFiles === null
            ? t('actions.detail.item.uncommittedUnknown')
            : t('actions.detail.item.uncommitted', { count: retry.uncommittedFiles }))}
        </p>
        {retry.heldBranch !== null && (
          <>
            <p className="action-meta-line">
              <VisibleText text={t(`actions.detail.item.${rename === null ? 'heldBranchByHand' : 'heldBranch'}`, { branch: retry.heldBranch.branch })} />
            </p>
            <CopyableCommand command={retry.heldBranch.repository} />
            {rename !== null && <CopyableCommand command={rename} />}
          </>
        )}
      </section>
    </>
  );
}

function Answer({ detail, item, draft, setDraft, holds, press, disabled, missing }: DetailProps<Detail, ItemDraft>) {
  const { t } = useTranslation('workspace');
  /** What choosing it does, read before it is pressed. */
  const effectOf = (id: string): string => {
    if (id === 'remerge') {
      // A conflict starts the fix only while the item's one fix has not been made.
      const conflict = t(detail.fixUsed ? 'actions.detail.item.effect.conflictAsk' : 'actions.detail.item.effect.conflictFix');
      return t(detail.merge?.seenHead != null ? 'actions.detail.item.effect.remergeHead' : 'actions.detail.item.effect.remerge', { conflict });
    }
    if (id === 'retry') return t(detail.retry.continues ? 'actions.detail.item.effect.retryContinue' : 'actions.detail.item.effect.retryNew');
    return t(`actions.detail.item.effect.${id}`, { count: detail.dependents.length });
  };
  return (
    <RadioChoices
      ariaLabel={t('actions.choices')}
      press={press}
      choices={item.choices.map((choice) => ({ value: choice.id, label: choiceLabel(choice), description: effectOf(choice.id) }))}
      value={draft && holds('decision') ? draft.action : null}
      onSelect={(action) => setDraft({ action }, ['decision'])}
      disabled={disabled}
      answerMissing={missing === 'choose' || missing === 'reselect'}
    />
  );
}

export const runItemKind = defineKind<Detail, ItemDraft>({
  Content,
  Answer,
  // The `rev` is the hub's own name of what a choice would do: the attempt, the reason and the sub-threads that wait.
  parts: (_detail, item) => ({ decision: contentKey(item.rev) }),
  used: () => ['decision'],
  missing: (_detail, draft) => (draft ? null : 'choose'),
  contentOf: ({ reason, attempt, fixUsed, dependents, retry, merge }) => ({
    reason,
    merge: JSON.stringify(merge),
    attempt: String(attempt),
    fixUsed: String(fixUsed),
    dependents: JSON.stringify(dependents),
    // How many files are not committed, and the branch in the way, are shown, and change as the person does what they
    // were told to: neither undoes a choice. A start a branch still stands in the way of is refused and asked again.
    retry: JSON.stringify({ ...retry, uncommittedFiles: null, heldBranch: null }),
  }),
});
