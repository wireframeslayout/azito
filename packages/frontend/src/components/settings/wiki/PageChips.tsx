import { useTranslation } from 'react-i18next';
import { Chip } from '../../ui';
import { ScopeChip } from './ScopeChip';
import type { PageSummary, Project } from './wikiTypes';

/** What a page is, in the order it matters: waiting for a look, then its lock, kind, scope and review date. */
export function PageChips({ page, projects, pending = 0 }: { page: PageSummary; projects: Project[]; pending?: number }) {
  const { t } = useTranslation('wiki');
  return (
    <>
      {page.unreviewedAutoUpdate && <Chip tone="orange">{t('mark.unseen')}</Chip>}
      {pending > 0 && <Chip tone="accent">{t('mark.pending', { count: pending })}</Chip>}
      {page.locked && <Chip tone="purple">{t('mark.locked')}</Chip>}
      <Chip>{t(`kind.${page.kind}`)}</Chip>
      <ScopeChip scope={page.scope} projects={projects} />
      <span className="wiki-dim">{page.reviewedOn ? t('reviewedOn', { date: page.reviewedOn }) : t('neverReviewed')}</span>
    </>
  );
}
