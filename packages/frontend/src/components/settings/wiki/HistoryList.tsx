import { Mark } from './Mark';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useToast } from '../../../hooks/useToast';
import { formatRelativeTime } from '../../../utils/time';
import { Button, Chip, EmptyState } from '../../ui';
import { LoadBoundary } from './LoadBoundary';
import { useProvenanceText } from './provenance';
import { RevertDialog } from './RevertDialog';
import { useScopeLabel } from './ScopeChip';
import { useLoad } from './useLoad';
import { messageOf, scopeQuery, wikiCall } from './wikiApi';
import { inScope, type HistoryEntry, type PageRef, type Project, type ScopeFilter } from './wikiTypes';

interface HistoryListProps {
  scope: ScopeFilter;
  projects: Project[];
  /** Only this page's changes; the titles are then not repeated. */
  page?: PageRef;
  onOpen?: (ref: PageRef) => void;
  onChanged: () => void;
  /** Changes when something else changed the wiki. */
  revision: number;
}

interface EntryProps extends Pick<HistoryListProps, 'projects' | 'page' | 'onOpen'> {
  entry: HistoryEntry;
  busy: boolean;
  onRevert: (entry: HistoryEntry) => void;
}

function Entry({ entry, projects, page, onOpen, busy, onRevert }: EntryProps) {
  const { t } = useTranslation('wiki');
  const scopeLabel = useScopeLabel(projects);
  const provenanceText = useProvenanceText();
  const from = entry.provenance;
  const revertible = entry.kind === 'apply' && entry.status === 'done' && !entry.reverted;
  const when = formatRelativeTime(entry.createdAt);
  return (
    <li className="wiki-card wiki-history">
      <div className="wiki-grow">
        {!page && (
          <button type="button" className="wiki-link" onClick={() => onOpen?.(entry)}>{entry.title}</button>
        )}
        <div className="wiki-row wiki-dim">
          <span>{t(`history.kind.${entry.kind}`)}</span>
          {entry.auto && <Mark tone="orange">{t('history.auto')}</Mark>}
          {!entry.auto && entry.kind === 'apply' && <Chip>{t('history.person')}</Chip>}
          {entry.reverted && <Chip>{t('history.reverted')}</Chip>}
          {entry.status === 'conflict' && <Mark tone="red">{t('history.conflict')}</Mark>}
          {!page && <span>{scopeLabel(entry.scope)}</span>}
          <time dateTime={entry.createdAt}>{when}</time>
        </div>
        {from && <div className="wiki-dim">{provenanceText(from)}</div>}
      </div>
      {revertible && (
        <Button size="sm" disabled={busy} onClick={() => onRevert(entry)} aria-label={t('history.revertOf', { title: entry.title, when })}>
          {t('history.revert')}
        </Button>
      )}
    </li>
  );
}

/** One change to take back: what it would do is read and shown first. */
function RevertOne({ entry, busy, onConfirm, onClose }: { entry: HistoryEntry; busy: boolean; onConfirm: () => void; onClose: () => void }) {
  const { t } = useTranslation('wiki');
  const preview = useLoad(() => wikiCall('GET /api/wiki/operations/:id/diff', { params: { id: String(entry.operationId) } }), String(entry.operationId));
  const effect = preview.data && {
    lines: preview.data.diff,
    pageFile: true,
    ...(preview.data.revertible ? {} : { blocked: t('history.changedSince') }),
  };
  return (
    <RevertDialog title={t('history.revertConfirm', { title: entry.title })} note={t('history.revertMessage')}
      effect={effect} error={preview.error} busy={busy} onConfirm={onConfirm} onClose={onClose} />
  );
}

export function HistoryList({ scope, projects, page, onOpen, onChanged, revision }: HistoryListProps) {
  const { t } = useTranslation('wiki');
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState<HistoryEntry | null>(null);
  const query = page ? { ...scopeQuery(page.scope), pageId: page.pageId } : {};
  const loaded = useLoad(() => wikiCall('GET /api/wiki/history', { query }), `${JSON.stringify(query)}|${revision}`, { keep: true });

  const revert = async (entry: HistoryEntry) => {
    setBusy(true);
    try {
      await wikiCall('POST /api/wiki/operations/:id/revert', { params: { id: String(entry.operationId) } });
      setAsked(null);
      showToast(t('history.done'));
      loaded.reload();
      onChanged();
    } catch (err) {
      showToast(messageOf(err), { error: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <LoadBoundary loaded={loaded}>
      {(all) => {
        // The global pages' history is every scope's entry of that kind; a page's own history is already narrowed by the hub.
        const entries = all.filter((e) => (page ? e.scope.type === page.scope.type : inScope(e.scope, scope)));
        if (entries.length === 0) return page ? <p className="wiki-dim">{t('history.none')}</p> : <EmptyState title={t('history.none')} />;
        return (
          <>
            <ul className="wiki-stack wiki-list">
              {entries.map((entry) => (
                <Entry key={entry.operationId} entry={entry} projects={projects} page={page} onOpen={onOpen} busy={busy} onRevert={setAsked} />
              ))}
            </ul>
            {asked && <RevertOne entry={asked} busy={busy} onConfirm={() => void revert(asked)} onClose={() => setAsked(null)} />}
          </>
        );
      }}
    </LoadBoundary>
  );
}
