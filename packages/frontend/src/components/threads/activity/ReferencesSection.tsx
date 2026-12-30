import type { RouteResponse, ThreadReference } from '@azito/contract';
import { callApiWithStatus } from '../../../api/contractClient';
import { Button } from '../../ui';
import ActivityRow from './ActivityRow';
import { useActivityRows, type RowSpec } from './activityRows';
import ActivitySection from './ActivitySection';
import { openFrom } from './openFrom';
import type { ActivityHost } from './threadActivityContext';
import { useSteadyRows } from './steadyRows';
import { useActivityNotices, useSectionRead } from './useThreadActivity';

const SHOWN = 2;

/** `datetime('now')` writes UTC without saying so; the note's time is ISO 8601 already. */
const timeOf = (at: string): number => Date.parse(at.includes('T') ? at : `${at.replace(' ', 'T')}Z`);

interface SectionProps {
  host: ActivityHost;
  isVisible: boolean;
  onOpened: () => void;
}

export default function ReferencesSection({ host, isVisible, onOpened }: SectionProps) {
  const rows = useActivityRows(host, onOpened, isVisible);
  const { t } = rows;
  const id = String(host.threadId);
  const references = useSectionRead<ThreadReference[]>(id, isVisible,
    () => callApiWithStatus('GET /api/threads/:id/references', { params: { id } }), { poll: true });
  const note = useSectionRead<RouteResponse<'GET /api/threads/:id/note'>>(id, isVisible,
    () => callApiWithStatus('GET /api/threads/:id/note', { params: { id } }), { poll: true });
  useActivityNotices(host, ['references'], references.request);
  useActivityNotices(host, ['note'], note.request);
  const shownReferences = useSteadyRows(references.data);
  const shownNote = useSteadyRows(note.data);

  const list = shownReferences.shown;
  const memo = shownNote.shown;
  const read = list && memo;
  const written = memo && memo.body.trim() !== '' && memo.updatedAt !== null
    ? rows.note({ version: memo.version, updatedAt: memo.updatedAt }, host.threadId)
    : null;
  const specs = [...(list ?? []).map(rows.reference), written]
    .filter((row): row is RowSpec => row !== null)
    .sort((a, b) => timeOf(b.at) - timeOf(a.at));
  const count = read ? specs.length : null;
  const openAll = () => {
    const data = { threadId: host.threadId };
    openFrom(onOpened, () => host.open('references', data), host.panelId('references', data));
  };
  return (
    <ActivitySection
      name="references"
      title={t('threadActivity.section.references')}
      count={count}
      loading={!read}
      error={references.error?.error ?? note.error?.error ?? null}
      onRetry={() => {
        shownReferences.release();
        shownNote.release();
        references.refresh();
        note.refresh();
      }}
      // Said below instead: the way to the tab, where one is added, stays when there is none.
      emptyText={null}
    >
      {count === 0 && <p className="activity-empty">{t('threadActivity.noReferences')}</p>}
      <ul className="activity-list">{specs.slice(0, SHOWN).map((row) => <ActivityRow key={row.key} row={row} />)}</ul>
      {read && (
        <div className="activity-more">
          <Button size="sm" variant="ghost" onClick={openAll}>{t('threadActivity.showAll')}</Button>
        </div>
      )}
    </ActivitySection>
  );
}
