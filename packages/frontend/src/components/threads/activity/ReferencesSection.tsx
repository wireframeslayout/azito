import type { RouteResponse, ThreadReference } from '@azito/contract';
import { callApiWithStatus } from '../../../api/contractClient';
import { useLoaded } from '../../../hooks/useLoaded';
import { Button } from '../../ui';
import ActivityRow from './ActivityRow';
import { useActivityRows, type RowSpec } from './activityRows';
import ActivitySection from './ActivitySection';
import type { ActivityHost } from './threadActivityContext';
import { useActivityNotices, useSectionReload } from './useThreadActivity';

const SHOWN = 2;

/** `datetime('now')` writes UTC without saying so; the note's time is ISO 8601 already. */
const timeOf = (at: string): number => Date.parse(at.includes('T') ? at : `${at.replace(' ', 'T')}Z`);

interface SectionProps {
  host: ActivityHost;
  isVisible: boolean;
  onOpened: () => void;
}

export default function ReferencesSection({ host, isVisible, onOpened }: SectionProps) {
  const rows = useActivityRows(host, onOpened);
  const { t } = rows;
  const id = String(host.threadId);
  const references = useLoaded<ThreadReference[]>(id, () => callApiWithStatus('GET /api/threads/:id/references', { params: { id } }));
  const note = useLoaded<RouteResponse<'GET /api/threads/:id/note'>>(id, () => callApiWithStatus('GET /api/threads/:id/note', { params: { id } }));
  const refreshReferences = useSectionReload(isVisible, references.refresh, { poll: true });
  const refreshNote = useSectionReload(isVisible, note.refresh, { poll: true });
  useActivityNotices(host, ['references'], refreshReferences);
  useActivityNotices(host, ['note'], refreshNote);

  const read = references.data && note.data;
  const written = note.data && note.data.version > 0 && note.data.updatedAt !== null
    ? rows.note({ version: note.data.version, updatedAt: note.data.updatedAt }, host.threadId)
    : null;
  const specs = [...(references.data ?? []).map(rows.reference), written]
    .filter((row): row is RowSpec => row !== null)
    .sort((a, b) => timeOf(b.at) - timeOf(a.at));
  const count = read ? references.data!.length + (written ? 1 : 0) : null;
  return (
    <ActivitySection
      name="references"
      threadId={host.threadId}
      title={t('threadActivity.section.references')}
      count={count}
      loading={!read}
      error={references.error?.error ?? note.error?.error ?? null}
      onRetry={() => { references.refresh(); note.refresh(); }}
      emptyText={count === 0 ? t('threadActivity.noReferences') : null}
    >
      <ul className="activity-list">{specs.slice(0, SHOWN).map((row) => <ActivityRow key={row.key} row={row} />)}</ul>
      {specs.length > 0 && (
        <div className="activity-more">
          <Button size="sm" variant="ghost" disabled>{t('threadActivity.showAll')}</Button>
          <span className="activity-row-reason">{t('threadActivity.reason.references')}</span>
        </div>
      )}
    </ActivitySection>
  );
}
