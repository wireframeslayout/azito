import { Mark } from './Mark';
import { useTranslation } from 'react-i18next';
import { Chip } from '../../ui';
import { ScopeChip } from './ScopeChip';
import type { PageSummary, Project } from './wikiTypes';

/** What a page is, in the order it matters: waiting for a look, then its lock, kind, scope and review date. */
export function PageChips({ page, projects, pending = 0 }: { page: PageSummary; projects: Project[]; pending?: number }) {
  const { t } = useTranslation('wiki');
  return (
    <>
      {page.unreviewedAutoUpdate && <Mark tone="orange">{t('mark.unseen')}</Mark>}
      {pending > 0 && <Mark tone="accent">{t('mark.pending', { count: pending })}</Mark>}
      {page.locked && <Mark tone="purple">{t('mark.locked')}</Mark>}
      <Chip>{t(`kind.${page.kind}`)}</Chip>
      <ScopeChip scope={page.scope} projects={projects} />
      <span className="wiki-dim">{page.reviewedOn ? t('reviewedOn', { date: page.reviewedOn }) : t('neverReviewed')}</span>
    </>
  );
}
