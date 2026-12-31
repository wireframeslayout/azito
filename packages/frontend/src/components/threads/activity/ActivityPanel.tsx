import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { Button } from '../../ui';
import { Icon } from '../../ui/Icon';
import ArtifactsSection from './ArtifactsSection';
import ChangesSection from './ChangesSection';
import HistoryList from './HistoryList';
import ReferencesSection from './ReferencesSection';
import RunningSection from './RunningSection';
import WorkflowSection from './WorkflowSection';
import { SteadyContext, useSteadyPanel } from './steadyRows';
import type { ActivityHost } from './threadActivityContext';
import './activity.css';

interface ActivityPanelProps {
  host: ActivityHost;
  isVisible: boolean;
  /** Under the button (a sheet on a phone), or the pinned tab. */
  variant: 'popover' | 'tab';
  /** Something was opened from here. */
  onOpened: () => void;
  /** Puts the same into a tab; `toHistory` goes on to the history there. */
  onPin?: (toHistory: boolean) => void;
}

export default function ActivityPanel({ host, isVisible, variant, onOpened, onPin }: ActivityPanelProps) {
  const { t } = useTranslation('workspace');
  const mobile = useIsMobile();
  const [allHistory, setAllHistory] = useState(false);
  // A tab not seen yet reads nothing.
  const [seen, setSeen] = useState(isVisible);
  if (isVisible && !seen) setSeen(true);
  const pin = mobile ? undefined : onPin;
  const steady = useSteadyPanel();
  const section = { host, isVisible, onOpened };
  return (
    <div className="activity-panel" {...steady.handlers}>
      <div className="activity-head">
        <h3 className="activity-title">{t('threadActivity.title')}</h3>
        {pin && (
          <Button size="sm" variant="ghost" onClick={() => pin(false)}>
            <Icon name="pin" size={14} /> {t(host.canOpen('right') ? 'threadActivity.pinRight' : 'threadActivity.openTab')}
          </Button>
        )}
      </div>
      {seen && (
        <SteadyContext.Provider value={steady.steadiness}>
          <ArtifactsSection {...section} />
          <ReferencesSection {...section} />
          <ChangesSection {...section} />
          <RunningSection host={host} onOpened={onOpened} />
          <WorkflowSection {...section} />
          <HistoryList {...section} full={variant === 'tab' || allHistory} onShowAll={() => (pin ? pin(true) : setAllHistory(true))} />
        </SteadyContext.Provider>
      )}
    </div>
  );
}
