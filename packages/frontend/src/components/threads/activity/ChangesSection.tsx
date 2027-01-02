import type { ChangePlace } from '@azito/contract';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../../api/contractClient';
import { useWorkspaceCatalog } from '../../../hooks/useWorkspaceCatalog';
import { Button, Notice } from '../../ui';
import { Icon } from '../../ui/Icon';
import { ListRow } from '../../ui/ListRow';
import ActivitySection from './ActivitySection';
import { diffTargetOf } from './diffTarget';
import { openFrom } from './openFrom';
import type { ActivityHost } from './threadActivityContext';
import { useSteadyRows } from './steadyRows';
import { CHANGES_GAP_MS, useSectionRead, useWorkEnded } from './useThreadActivity';

/** After this without an answer the section says so; the answer is still taken when it comes. */
export const SLOW_CHANGES_MS = 10_000;

interface Changes {
  places: ChangePlace[];
  omitted: number;
}

function PlaceRow({ place, host, onOpened }: { place: ChangePlace; host: ActivityHost; onOpened: () => void }) {
  const { t } = useTranslation('workspace');
  const { allProjects } = useWorkspaceCatalog();
  const name = allProjects.find((project) => project.id === place.projectId)?.name ?? `#${place.projectId}`;
  const target = diffTargetOf(place);
  const reason = place.counted === 'recorded' ? t('threadActivity.problem.gone')
    : place.problem !== null ? t(`threadActivity.problem.${place.problem}`)
      : target ? null : t('threadActivity.untracked');
  const open = target && (() => {
    const data = { serverName: place.serverName, path: place.path, projectId: place.projectId, ...target };
    openFrom(onOpened, () => host.open('diff', data), host.panelId('diff', data));
  });
  return (
    <ListRow
      size="sm"
      iconTone="plain"
      icon={<Icon name="git-commit" size={14} />}
      title={<span title={place.path}>{name}</span>}
      description={(
        <>
          <span className="activity-row-meta">
            {place.branch && <span className="literal-text">{place.branch}</span>}
            {place.branch && place.counted === 'uncommitted' && ' · '}
            {place.counted === 'uncommitted' && t('threadActivity.uncommitted')}
          </span>
          {reason && <span className="activity-row-reason">{reason}</span>}
        </>
      )}
      chips={(
        <span className="activity-stat">
          {place.files !== null && <span>{t('threadActivity.files', { count: place.files })}</span>}
          {place.additions !== null && <span className="activity-added">+{place.additions}</span>}
          {place.deletions !== null && <span className="activity-deleted">−{place.deletions}</span>}
        </span>
      )}
      onClick={open ?? undefined}
    />
  );
}

interface SectionProps {
  host: ActivityHost;
  isVisible: boolean;
  onOpened: () => void;
}

export default function ChangesSection({ host, isVisible, onOpened }: SectionProps) {
  const { t } = useTranslation('workspace');
  const id = String(host.threadId);
  const fresh = useRef(false);
  const { data: latest, error, refresh, request, reading } = useSectionRead<Changes>(id, isVisible, () => {
    const again = fresh.current;
    fresh.current = false;
    return callApiWithStatus('GET /api/threads/:id/changes', { params: { id }, query: again ? { fresh: '1' } : {} });
  }, { poll: false, gapMs: CHANGES_GAP_MS });
  const { shown: data, release } = useSteadyRows(latest);
  useWorkEnded(host, request);

  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!reading) return;
    const timer = setTimeout(() => setSlow(true), SLOW_CHANGES_MS);
    return () => clearTimeout(timer);
  }, [reading]);
  const retry = () => {
    fresh.current = true;
    release();
    refresh();
  };

  const places = (data?.places ?? []).filter((place) => place.problem !== null || place.files !== 0);
  const failed = places.some((place) => place.problem === 'timeout' || place.problem === 'failed' || place.problem === 'unreachable');
  return (
    <ActivitySection
      name="changes"
      title={t('threadActivity.section.changes')}
      count={data ? places.length + data.omitted : null}
      refreshing={data !== null && reading !== 0}
      loading={!data && !slow}
      error={error?.error ?? null}
      onRetry={retry}
      // Said again once the read is done: until then the notice below stands in its place.
      emptyText={!slow && data && places.length === 0 && data.omitted === 0 ? t('threadActivity.noChanges') : null}
    >
      <ul className="activity-list">
        {places.map((place) => <PlaceRow key={`${place.serverName}:${place.path}`} place={place} host={host} onOpened={onOpened} />)}
      </ul>
      {data && data.omitted > 0 && <p className="activity-empty">{t('threadActivity.omitted', { count: data.omitted })}</p>}
      {failed && <Button size="sm" variant="ghost" onClick={retry}>{t('threadActivity.retry')}</Button>}
      {/* Under the rows, so that nothing moves. */}
      {slow && (
        <Notice tone="warning" action={<Button size="sm" onClick={retry}>{t('threadActivity.retry')}</Button>}>{t('threadActivity.slowChanges')}</Notice>
      )}
    </ActivitySection>
  );
}
