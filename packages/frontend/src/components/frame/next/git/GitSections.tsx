import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { formatRelativeTime } from '../../../../utils/time';
import { STATUS_COLOR } from '../../../diff/types';
import { Badge } from '../../../ui/Badge';
import { Icon } from '../../../ui/Icon';
import { ListRow } from '../../../ui/ListRow';
import { VisibleText } from '../../../ui/VisibleText';
import { Notice } from '../../../ui';
import { FILE_LIMIT, type ChangedFile } from './gitOverview';
import type { GitOverview, PullState } from './useGitOverview';

/** What of the diff to open: all of it, at a file, or a commit's. */
export interface DiffRequest {
  file?: ChangedFile;
  commit?: string;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="git-fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function BranchFact({ branch }: { branch: GitOverview['branch'] }) {
  const { t } = useTranslation('workspace');
  return (
    <Fact label={t('threadGit.branch')}>
      {branch.name !== null ? <code><VisibleText text={branch.name} oneLine /></code> : (
        <>
          {branch.head && <code>{branch.head.slice(0, 7)}</code>}
          <span className="git-dim">{t('threadGit.detached')}</span>
        </>
      )}
    </Fact>
  );
}

function PullFact({ pull }: { pull: PullState }) {
  const { t } = useTranslation('workspace');
  if (pull.kind === 'notSearched') return null;
  return (
    <Fact label={t('threadGit.pull')}>
      {pull.kind === 'found' ? (
        <>
          <span className="git-pull-number">#{pull.pull.number}</span>
          <span><VisibleText text={pull.pull.title} oneLine /></span>
          <Badge tone={pull.pull.state === 'open' ? 'green' : 'neutral'}>{t(`threadGit.pullState.${pull.pull.state}`)}</Badge>
        </>
      ) : <span className="git-dim">{t(`threadGit.pullProblem.${pull.kind}`)}</span>}
    </Fact>
  );
}

function FileRow({ file, onOpen }: { file: ChangedFile; onOpen: () => void }) {
  const { t } = useTranslation('workspace');
  const cut = file.file.lastIndexOf('/');
  const letter = file.untracked ? 'U' : file.status;
  return (
    <ListRow
      size="sm"
      iconTone="plain"
      icon={<span className="git-status" style={{ color: STATUS_COLOR[letter] }}>{letter}</span>}
      title={<span className="literal-text" title={file.file}><VisibleText text={file.file.slice(cut + 1)} oneLine /></span>}
      description={cut > 0 ? <span className="literal-text"><VisibleText text={file.file.slice(0, cut)} oneLine /></span> : undefined}
      chips={(
        <span className="git-stat">
          {file.untracked && <Badge tone="accent">{t('threadGit.untracked')}</Badge>}
          {file.isBinary ? <span>{t('threadGit.binary')}</span> : (
            <>
              <span className="git-added">+{file.additions}</span>
              <span className="git-deleted">−{file.deletions}</span>
            </>
          )}
        </span>
      )}
      onClick={onOpen}
    />
  );
}

export default function GitSections({ overview, onOpenDiff }: { overview: GitOverview; onOpenDiff: (request: DiffRequest) => void }) {
  const { t } = useTranslation('workspace');
  const { branch, base, missingBase, pull, files, truncated, commits } = overview;
  const rest = files.length - FILE_LIMIT;
  return (
    <>
      <dl className="git-facts">
        <BranchFact branch={branch} />
        <Fact label={t('threadGit.base')}>
          {base !== null ? <code><VisibleText text={base} oneLine /></code> : <span className="git-dim">{t('threadGit.noBase')}</span>}
        </Fact>
        <PullFact pull={pull} />
      </dl>

      <section className="git-section" aria-labelledby="git-files-heading">
        <h3 id="git-files-heading">{t('threadGit.files')}<span className="git-count">{files.length}</span></h3>
        {base === null && (
          <p className="git-dim" role={missingBase === null ? undefined : 'status'}>
            {missingBase === null ? t('threadGit.uncommittedOnly') : t('threadGit.baseMissing', { branch: missingBase })}
          </p>
        )}
        {truncated && <Notice tone="warning" style={{ margin: '0 var(--space-3) var(--space-2)' }}>{t('threadGit.truncated')}</Notice>}
        {files.length === 0 ? !truncated && (
          <p className="git-dim">{base === null ? t('threadGit.noChanges') : t('threadGit.noDifference', { base })}</p>
        ) : (
          <ul className="git-list">
            {files.slice(0, FILE_LIMIT).map((file) => (
              <FileRow key={`${file.untracked}:${file.file}`} file={file} onOpen={() => onOpenDiff({ file })} />
            ))}
          </ul>
        )}
        {rest > 0 && <p className="git-dim">{t('threadGit.moreFiles', { count: rest })}</p>}
      </section>

      <section className="git-section" aria-labelledby="git-commits-heading">
        <h3 id="git-commits-heading">{t('threadGit.commits')}<span className="git-count">{commits.length}</span></h3>
        {commits.length === 0 ? <p className="git-dim">{t('threadGit.noCommits')}</p> : (
          <ul className="git-list">
            {commits.map((commit) => (
              <ListRow
                key={commit.hash}
                size="sm"
                iconTone="plain"
                icon={<Icon name="git-commit" size={14} />}
                title={<span title={commit.subject}><VisibleText text={commit.subject} oneLine /></span>}
                description={<><span className="literal-text">{commit.shortHash}</span> · {formatRelativeTime(commit.date)}</>}
                onClick={() => onOpenDiff({ commit: commit.hash })}
              />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
