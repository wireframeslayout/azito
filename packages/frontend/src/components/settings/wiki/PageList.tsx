import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Chip, EmptyState, FilterField, ListRow, ListRowGroup } from '../../ui';
import { LoadBoundary } from './LoadBoundary';
import { PageChips } from './PageChips';
import { useLoad } from './useLoad';
import { wikiCall } from './wikiApi';
import { inScope, pageKey, type PageRef, type PageSummary, type Project, type ScopeFilter, type SearchHit } from './wikiTypes';

const SEARCH_DELAY_MS = 250;

interface PageListProps {
  scope: ScopeFilter;
  projects: Project[];
  /** Waiting proposals by page key. */
  pending: Map<string, number>;
  onOpen: (ref: PageRef) => void;
  onNew: () => void;
  /** Changes when the list is to be read again. */
  revision: number;
}

function useDebounced(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

const projectQuery = (scope: ScopeFilter): { projectId?: string } => (scope === 'all' || scope === 'global' ? {} : { projectId: scope });

export function PageList({ scope, projects, pending, onOpen, onNew, revision }: PageListProps) {
  const { t } = useTranslation('wiki');
  const [query, setQuery] = useState('');
  const q = useDebounced(query.trim());
  const loaded = useLoad<Array<PageSummary | SearchHit>>(
    () => (q ? wikiCall('GET /api/wiki/search', { query: { q, limit: '50', ...projectQuery(scope) } }) : wikiCall('GET /api/wiki/pages', { query: projectQuery(scope) })),
    `${scope}|${q}|${revision}`,
    { keep: true },
  );

  return (
    <div className="wiki-stack">
      <div className="wiki-row">
        <div className="wiki-grow"><FilterField label={t('pages.search')} value={query} onChange={setQuery} /></div>
        <Button size="sm" variant="primary" onClick={onNew}>{t('pages.new')}</Button>
      </div>
      <LoadBoundary loaded={loaded}>
        {(all) => {
          const pages = all.filter((page) => inScope(page.scope, scope));
          if (pages.length === 0) {
            return q
              ? <EmptyState title={t('pages.noHit')} />
              : <EmptyState title={t('pages.empty')} description={t('pages.emptyHint')} action={<Button onClick={onNew}>{t('pages.new')}</Button>} />;
          }
          return (
            <>
              <p className="sr-only" role="status">{t('pages.count', { count: pages.length })}</p>
              <ListRowGroup>
                {pages.map((page) => (
                  <ListRow
                    key={pageKey(page)}
                    title={page.title}
                    description={'snippet' in page ? page.snippet : undefined}
                    onClick={() => onOpen(page)}
                    chips={<>
                      {'match' in page && page.match === 'partial' && <Chip>{t('pages.partial')}</Chip>}
                      <PageChips page={page} projects={projects} pending={pending.get(pageKey(page))} />
                    </>}
                  />
                ))}
              </ListRowGroup>
            </>
          );
        }}
      </LoadBoundary>
    </div>
  );
}
