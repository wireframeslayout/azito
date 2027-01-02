import { useTranslation } from 'react-i18next';
import type { FileList, StepFiles as Files } from '@azito/contract';
import { VisibleText } from '../../ui';
import './workflow.css';

/** How many names are read before the rest is opened. */
const SHOWN = 10;

function Names({ names }: { names: readonly string[] }) {
  return (
    <ul className="workflow-file-names">
      {names.map((name, index) => <li key={index}><VisibleText text={name} oneLine /></li>)}
    </ul>
  );
}

/** The first names, the rest of those that came behind a disclosure, and how many did not come. */
function FileNames({ title, list, note, next }: { title: string; list: FileList; note?: string; next?: string }) {
  const { t } = useTranslation('workspace');
  const rest = list.names.slice(SHOWN);
  const folders = list.folders ?? [];
  const beyond = list.total - list.names.length - folders.reduce((sum, { count }) => sum + count, 0);
  return (
    <div className="workflow-files">
      <p className="workflow-files-title">{title}</p>
      {note && <p className="workflow-meta">{note}</p>}
      <Names names={[...list.names.slice(0, SHOWN), ...folders.map(({ path, count }) => t('workflow.files.folder', { path, n: count }))]} />
      {rest.length > 0 && (
        <details className="workflow-files-rest">
          <summary>{t('workflow.files.rest', { n: rest.length })}</summary>
          <Names names={rest} />
        </details>
      )}
      {beyond > 0 && <p className="workflow-meta">{t('workflow.files.more', { n: beyond })}</p>}
      {next && <p className="workflow-files-next">{next}</p>}
    </div>
  );
}

/** What a sub-thread's push did not commit, as it was then: a person may have taken it in since. */
export function LeftAtPush({ list, how }: { list: FileList; how: string | undefined }) {
  const { t } = useTranslation('workspace');
  return <FileNames title={t('workflow.files.leftAtPush', { n: list.total })} list={list} next={how} />;
}

/** What there is to do about changed files; nothing once a person has approved them. */
function useChangedNext(changed: Files['changed']): string | undefined {
  const { t } = useTranslation('workspace');
  if (!changed || changed.approved) return undefined;
  const approving = changed.newFiles > 0 && changed.remembered ? ` ${t('workflow.files.changedApprove')}` : '';
  return `${t('workflow.files.changedNext')}${approving}`;
}

/** Which files a step changed, added or left out. Nothing where nothing is known of them. */
export default function StepFiles({ files }: { files: Files | null }) {
  const { t } = useTranslation('workspace');
  const changedNext = useChangedNext(files?.changed);
  if (!files) return null;
  const { changed, changedAgain, added, left } = files;
  const none = t('workflow.files.none');
  return (
    <>
      {changed && (
        <>
          {changed.total > 0 && (
            <FileNames
              title={t('workflow.files.changed', { n: changed.total })} list={changed} next={changedNext}
              note={changed.remembered ? undefined : t('workflow.files.tooMany')}
            />
          )}
          {changed.branch && (
            <p className="workflow-meta">
              <VisibleText text={t('workflow.files.branch', { from: changed.branch.from ?? none, to: changed.branch.to ?? none })} oneLine />
            </p>
          )}
          {changed.head && (
            <p className="workflow-meta">{t('workflow.files.commit', { from: changed.head.from ?? none, to: changed.head.to ?? none })}</p>
          )}
        </>
      )}
      {changedAgain && <FileNames title={t('workflow.files.changedAgain', { n: changedAgain.total })} list={changedAgain} />}
      {added && <FileNames title={t('workflow.files.added', { n: added.total })} list={added} note={t('workflow.files.addedNote')} />}
      {left && <FileNames title={t('workflow.files.left', { n: left.total })} list={left} note={t('workflow.files.leftNote')} next={t('workflow.files.leftHow')} />}
    </>
  );
}
