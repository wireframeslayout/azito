import type { ThreadArtifact } from '@azito/contract';
import { useState } from 'react';
import { callApiWithStatus } from '../../../api/contractClient';
import { useLoaded } from '../../../hooks/useLoaded';
import { Button } from '../../ui';
import ActivityRow from './ActivityRow';
import { useActivityRows } from './activityRows';
import ActivitySection from './ActivitySection';
import type { ActivityHost } from './threadActivityContext';
import { useActivityNotices, useSectionReload } from './useThreadActivity';

const SHOWN = 5;

interface SectionProps {
  host: ActivityHost;
  isVisible: boolean;
  onOpened: () => void;
}

export default function ArtifactsSection({ host, isVisible, onOpened }: SectionProps) {
  const rows = useActivityRows(host, onOpened);
  const { t } = rows;
  const id = String(host.threadId);
  const { data, error, refresh } = useLoaded<{ artifacts: ThreadArtifact[]; total: number }>(id,
    () => callApiWithStatus('GET /api/threads/:id/artifacts', { params: { id } }));
  const request = useSectionReload(isVisible, refresh, { poll: true });
  useActivityNotices(host, ['references', 'note', 'thread', 'conversation'], request);
  const [all, setAll] = useState(false);
  const specs = (data?.artifacts ?? []).map(rows.artifact).filter((row) => row !== null);
  return (
    <ActivitySection
      name="artifacts"
      threadId={host.threadId}
      title={t('threadActivity.section.artifacts')}
      count={data ? data.total : null}
      loading={!data}
      error={error?.error ?? null}
      onRetry={refresh}
      emptyText={data && data.total === 0 ? t('threadActivity.none') : null}
    >
      <ul className="activity-list">{specs.slice(0, all ? undefined : SHOWN).map((row) => <ActivityRow key={row.key} row={row} />)}</ul>
      {!all && specs.length > SHOWN && <Button size="sm" variant="ghost" onClick={() => setAll(true)}>{t('threadActivity.showAll')}</Button>}
      {all && data && data.total > data.artifacts.length && (
        <p className="activity-empty">{t('threadActivity.latestOnly', { count: data.artifacts.length })}</p>
      )}
    </ActivitySection>
  );
}
