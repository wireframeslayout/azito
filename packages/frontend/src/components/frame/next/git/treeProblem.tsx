import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Notice } from '../../../ui';
import { WORKTREE_PROBLEMS } from './gitOverview';

/**
 * Why the folder of a diff cannot be read as a working tree, and reading it again. `at`: what the diff is of, as last
 * asked for; what was found of something else is not said of it.
 */
export function useTreeProblem(at: string) {
  const [found, setFound] = useState<{ at: string; code: string } | null>(null);
  const [reload, setReload] = useState(0);
  return {
    /** The key of the sentence for it. */
    problem: found?.at === at ? WORKTREE_PROBLEMS[found.code] : undefined,
    onProblem: (code: string) => setFound({ at, code }),
    reload,
    readAgain: () => {
      setFound(null);
      setReload((n) => n + 1);
    },
  };
}

export function TreeProblemNotice({ problem, onRetry, more }: { problem: string; onRetry: () => void; more?: ReactNode }) {
  const { t } = useTranslation('workspace');
  return (
    <Notice
      tone="danger"
      role="alert"
      style={{ margin: 'var(--space-2)' }}
      action={(
        <span className="git-notice-actions">
          <Button size="sm" onClick={onRetry}>{t('threadFiles.retry')}</Button>
          {more}
        </span>
      )}
    >
      {t(problem)}
    </Notice>
  );
}
