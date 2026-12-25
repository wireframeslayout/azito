import { Mark } from './Mark';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useToast } from '../../../hooks/useToast';
import { Button, EyebrowBack, Notice, SectionHeader } from '../../ui';
import { invertDiff } from './diffModel';
import { HistoryList } from './HistoryList';
import { LoadBoundary } from './LoadBoundary';
import { PageChips } from './PageChips';
import { RevertDialog } from './RevertDialog';
import { useLoad } from './useLoad';
import { messageOf, pageInput, wikiCall } from './wikiApi';
import { WikiDiff } from './WikiDiff';
import { WikiMarkdown } from './WikiMarkdown';
import { pageKey, type PageDetail, type PageRef, type Project } from './wikiTypes';

interface PageViewProps {
  target: PageRef;
  projects: Project[];
  pending: number;
  revision: number;
  onBack: () => void;
  onEdit: () => void;
  onShowProposals: () => void;
  onChanged: () => void;
}

interface ActionsProps {
  page: PageDetail;
  onDone: () => void;
}

/** "Seen" and "go back": both name the version that is on screen. */
function SeenActions({ page, onDone }: ActionsProps) {
  const { t } = useTranslation('wiki');
  const { showToast } = useToast();
  const [allowAuto, setAllowAuto] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reverting, setReverting] = useState(false);

  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await action();
      showToast(done);
      setReverting(false);
    } catch (err) {
      showToast(messageOf(err), { error: true });
    } finally {
      setBusy(false);
      onDone();
    }
  };
  const review = () => run(() => wikiCall('POST /api/wiki/pages/:pageId/review', {
    ...pageInput(page), body: { version: page.version, ...(allowAuto ? { allowAuto: true } : {}) },
  }), t('page.marked'));
  const revert = () => run(() => wikiCall('POST /api/wiki/pages/:pageId/revert-to-seen', {
    ...pageInput(page), body: { version: page.version },
  }), t('revert.done'));

  return (
    <div className="wiki-row">
      <Button size="sm" variant="primary" disabled={busy} onClick={() => void review()}>{t('page.markSeen')}</Button>
      {page.unreviewedAutoUpdate && <Button size="sm" disabled={busy} onClick={() => setReverting(true)}>{t('revert.title')}</Button>}
      {page.autoApplyBlocked && (
        <label className="wiki-check">
          <input type="checkbox" checked={allowAuto} onChange={(e) => setAllowAuto(e.target.checked)} />
          {t('page.allowAuto')}
        </label>
      )}
      {reverting && (
        <RevertDialog title={t('revert.title')} effect={{ lines: invertDiff(page.changesSinceSeen) }} busy={busy}
          onConfirm={() => void revert()} onClose={() => setReverting(false)} />
      )}
    </div>
  );
}

function PageContent({ page, projects, pending, revision, onEdit, onShowProposals, onDone }: Omit<PageViewProps, 'target' | 'onBack' | 'onChanged'> & ActionsProps) {
  const { t } = useTranslation('wiki');
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, [page.pageId]);
  return (
    <div className="wiki-stack">
      <div className="wiki-row">
        <h3 ref={heading} tabIndex={-1} className="wiki-title wiki-grow">{page.title}</h3>
        {pending > 0 && <Button size="sm" onClick={onShowProposals}>{t('mark.pending', { count: pending })}</Button>}
        <Button size="sm" onClick={onEdit}>{t('page.edit')}</Button>
      </div>
      <div className="wiki-row">
        <PageChips page={page} projects={projects} />
        {page.autoApplyBlocked && <Mark tone="red">{t('mark.blocked')}</Mark>}
      </div>
      <p className="wiki-dim">{t('page.source', { source: page.source })}</p>
      {page.unreviewedAutoUpdate && (
        <section className="wiki-card wiki-stack wiki-pad" aria-label={t('mark.unseen')}>
          <SectionHeader>{t('mark.unseen')}</SectionHeader>
          <WikiDiff lines={page.changesSinceSeen} label={t('page.sinceSeen')} />
        </section>
      )}
      {page.autoApplyBlocked && <Notice tone="warning">{t('page.blockedHint')}</Notice>}
      <SeenActions page={page} onDone={onDone} />
      <article className="wiki-card wiki-pad wiki-body"><WikiMarkdown content={page.body} /></article>
      <section aria-label={t('page.history')}>
        <SectionHeader>{t('page.history')}</SectionHeader>
        <HistoryList scope="all" projects={projects} page={page} revision={revision} onChanged={onDone} />
      </section>
    </div>
  );
}

export function PageView({ target, onBack, onChanged, revision, ...rest }: PageViewProps) {
  const { t } = useTranslation('wiki');
  const loaded = useLoad(() => wikiCall('GET /api/wiki/pages/:pageId', pageInput(target)), `${pageKey(target)}|${revision}`, { keep: true });
  const done = () => {
    loaded.reload();
    onChanged();
  };
  return (
    <div className="wiki-stack">
      <div><EyebrowBack label={t('tabs.pages')} onBack={onBack} /></div>
      <LoadBoundary loaded={loaded}>
        {(page) => <PageContent page={page} revision={revision} onDone={done} {...rest} />}
      </LoadBoundary>
    </div>
  );
}
