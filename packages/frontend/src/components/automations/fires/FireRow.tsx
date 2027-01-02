import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { AutomationFireView } from '@azito/contract';
import { pressValue } from '../../../hooks/usePressGuard';
import { parseServerDate } from '../../../utils/time';
import { Button } from '../../ui/Button';
import { VisibleText } from '../../ui/VisibleText';
import TextFold from '../review/TextFold';
import { Chip, type ChipTone } from '../../ui/Chip';
import { Icon, type IconName } from '../../ui/Icon';
import { formatRunTime } from '../automationText';
import { fireReason } from './fireReason';
import { destinationOfFire, resultOf, type FireOperation, type FireResult } from './fireModel';

const RESULTS: Record<FireResult, { tone: ChipTone; icon: IconName }> = {
  done: { tone: 'green', icon: 'circle-check' },
  running: { tone: 'accent', icon: 'play' },
  waiting_approval: { tone: 'orange', icon: 'warning' },
  queued: { tone: 'default', icon: 'history' },
  skipped: { tone: 'default', icon: 'chevron-right' },
  declined: { tone: 'default', icon: 'circle-stop' },
  failed: { tone: 'red', icon: 'warning' },
  stopped: { tone: 'default', icon: 'circle-stop' },
  cancelled: { tone: 'default', icon: 'circle-stop' },
};

/** What the hub did with the folder of a run that ended done. */
function worktreeText(t: TFunction<'automations'>, workspace: TFunction<'workspace'>, worktree: NonNullable<AutomationFireView['worktree']>): string {
  if (worktree.state === 'removed') return t('fires.worktreeRemoved');
  return workspace(`workflow.kept.${worktree.code}`, { detail: worktree.detail ?? '' });
}

interface FireRowProps {
  fire: AutomationFireView;
  /** One of the fires a row of skipped ones stands for. */
  grouped: boolean;
  operation: FireOperation | null;
  /** The number of the fire this one runs again, where it is among those read. */
  rerunNumber?: number;
  busy: boolean;
  onOpen: () => void;
  onOperate: (operation: FireOperation) => void;
}

export default function FireRow({ fire, grouped, operation, rerunNumber, busy, onOpen, onOperate }: FireRowProps) {
  const { t, i18n } = useTranslation('automations');
  const { t: workspace } = useTranslation('workspace');
  const result = resultOf(fire);
  const destination = destinationOfFire(fire);
  // The result says a declined one already.
  const reason = result === 'declined' ? null : fireReason(t, workspace, fire.reason);
  const trigger = fire.trigger === 'rerun' && rerunNumber !== undefined
    ? t('fires.trigger.rerunOf', { number: rerunNumber })
    : t(`fires.trigger.${fire.trigger}`);
  const body = (
    <>
      <span className="fire-row-head">
        <span className="fire-row-number">#{fire.number}</span>
        <span>{formatRunTime(parseServerDate(fire.createdAt).toISOString(), i18n.language)}</span>
        <span>{trigger}</span>
        <Chip tone={RESULTS[result].tone}>
          <Icon name={RESULTS[result].icon} size={14} /> {t(`fires.result.${result}`)}
        </Chip>
      </span>
      {fire.issue && (
        <span className="fire-row-issue">
          <VisibleText text={`#${fire.issue.number} ${fire.issue.title}`} />
          {fire.issue.author !== null && <span className="fire-row-meta"><VisibleText text={t('fires.author', { author: fire.issue.author })} /></span>}
        </span>
      )}
      {reason !== null && <span className="fire-row-meta">{reason}</span>}
      {fire.worktree !== null && <span className="fire-row-meta"><VisibleText text={worktreeText(t, workspace, fire.worktree)} /></span>}
      {fire.unattendedAuthor !== null && <span className="fire-row-meta"><VisibleText text={t('fires.unattended', { author: fire.unattendedAuthor })} /></span>}
      {fire.cancelRequested && fire.state === 'started' && <span className="fire-row-meta">{t('fires.stopping')}</span>}
      {(fire.childThread === 'archived' || fire.childThread === 'gone') && <span className="fire-row-meta">{t(`fires.thread.${fire.childThread}`)}</span>}
    </>
  );
  return (
    <div className={`fire-row${grouped ? ' is-grouped' : ''}`}>
      {destination
        ? <button type="button" className="fire-row-main row-hover" data-main data-press={pressValue('open', String(fire.id), destination)} onClick={onOpen}>{body}</button>
        : <div className="fire-row-main" tabIndex={-1} data-main>{body}</div>}
      {operation && (
        <Button size="sm" variant="ghost" loading={busy} data-press={pressValue('operate', String(fire.id), operation, fire.state)} onClick={() => onOperate(operation)}>
          {t(`fires.operation.${operation}`)}
        </Button>
      )}
      {fire.reasonDetail !== null && (
        <div className="fire-row-detail"><TextFold title={t('fires.detail')} text={fire.reasonDetail} /></div>
      )}
    </div>
  );
}
