import type { KeptWorktreeView } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { CopyableCommand, VisibleText } from '../ui';

/** A worktree that was left where it is: why, and its place to be copied. */
export default function KeptWorktreeText({ worktree }: { worktree: KeptWorktreeView }) {
  const { t } = useTranslation('workspace');
  return (
    <>
      <p><VisibleText text={t(`workflow.kept.${worktree.code}`, { detail: worktree.detail ?? '' })} /></p>
      <CopyableCommand command={worktree.path} />
    </>
  );
}
