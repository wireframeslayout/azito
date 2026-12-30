import type { ThreadArtifact } from '@azito/contract';
import { useState } from 'react';
import { callApiWithStatus } from '../../../api/contractClient';
import { Button } from '../../ui';
import ActivityRow from './ActivityRow';
import { useActivityRows } from './activityRows';
import ActivitySection from './ActivitySection';
import type { ActivityHost } from './threadActivityContext';
import { useSteadyRows } from './steadyRows';
import { useActivityNotices, useSectionRead } from './useThreadActivity';

const SHOWN = 5;

interface SectionProps {
  host: ActivityHost;
  isVisible: boolean;
  onOpened: () => void;
}

export default function ArtifactsSection({ host, isVisible, onOpened }: SectionProps) {
  const rows = useActivityRows(host, onOpened, isVisible);
  const { t } = rows;
  const id = String(host.threadId);
  const { data: latest, error, refresh, request } = useSectionRead<{ artifacts: ThreadArtifact[]; total: number }>(id, isVisible,
    () => callApiWithStatus('GET /api/threads/:id/artifacts', { params: { id } }), { poll: true });
  const { shown: data, release } = useSteadyRows(latest);
  useActivityNotices(host, ['references', 'note', 'thread', 'conversation'], request);
  const [all, setAll] = useState(false);
  const specs = (data?.artifacts ?? []).map(rows.artifact).filter((row) => row !== null);
  // Without the ones of a kind this version does not show.
  const total = data ? data.total - (data.artifacts.length - specs.length) : null;
  return (
    <ActivitySection
      name="artifacts"
      title={t('threadActivity.section.artifacts')}
      count={total}
      loading={!data}
      error={error?.error ?? null}
      onRetry={() => { release(); refresh(); }}
      emptyText={total === 0 ? t('threadActivity.none') : null}
    >
      <ul className="activity-list">{specs.slice(0, all ? undefined : SHOWN).map((row) => <ActivityRow key={row.key} row={row} />)}</ul>
      {!all && specs.length > SHOWN && <Button size="sm" variant="ghost" onClick={() => setAll(true)}>{t('threadActivity.showAll')}</Button>}
      {all && data && data.total > data.artifacts.length && (
        <p className="activity-empty">{t('threadActivity.latestOnly', { count: data.artifacts.length })}</p>
      )}
    </ActivitySection>
  );
}
