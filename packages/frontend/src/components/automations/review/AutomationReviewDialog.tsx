import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AutomationPreviewView, AutomationView } from '@azito/contract';
import { callApiWithStatus } from '../../../api/contractClient';
import { usePressedTarget } from '../../../hooks/usePressedTarget';
import { useToast } from '../../../hooks/useToast';
import { trustFolder } from '../../chat/createSession';
import { refusalOf } from '../../chat/sessionErrors';
import Modal from '../../Modal';
import { Button, LoadingState, Notice, VisibleText } from '../../ui';
import '../automations.css';
import { changesBetween, type Change } from './approvedChanges';
import ChangeList from './ChangeList';
import type { Destination } from './destinationOf';
import IssueCounts from './IssueCounts';
import ReviewDetails from './ReviewDetails';
import ReviewProblems from './ReviewProblems';
import ReviewSummary from './ReviewSummary';
import { useAutomationPreview } from './useAutomationPreview';

/** Refusals of turning on that have words of their own. */
const WORDED_REFUSALS = ['turned_off_meanwhile', 'thread_archived', 'too_many_issues', 'issues_unreadable', 'approval_too_large', 'repository_not_found'] as const;

interface ReviewDialogProps {
  automation: AutomationView;
  onClose: () => void;
  onEnabled: () => void;
  onGo: (destination: Destination) => void;
}

/** What the automation would run, to be read before it is turned on. Whether it may be is the hub's to say. */
export default function AutomationReviewDialog({ automation, onClose, onEnabled, onGo }: ReviewDialogProps) {
  const { t } = useTranslation('automations');
  const { showToast } = useToast();
  const pressed = usePressedTarget();
  const { preview, read } = useAutomationPreview(automation.id);
  const [includeExisting, setIncludeExisting] = useState(false);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  /** What was shown when the hub said it is not that any more, until the person has looked at what is there now. */
  const [outdated, setOutdated] = useState<AutomationPreviewView | null>(null);

  const view = preview.kind === 'read' ? preview.view : null;
  const sinceShown: Change[] = view && outdated ? changesBetween(outdated, view) : [];
  const sinceApproved: Change[] = view?.approved && view.contents ? changesBetween(view.approved, view) : [];
  const enableable = !!view?.fingerprint && view.problems.length === 0 && !outdated;

  const again = () => {
    setNotice(null);
    read();
  };

  const enable = async () => {
    if (!view || !enableable || sending) return;
    setSending(true);
    setNotice(null);
    try {
      const answer = await callApiWithStatus('POST /api/automations/:id/enable', {
        params: { id: String(automation.id) },
        body: { fingerprint: view.fingerprint!, ...(view.automation.target.kind === 'issues' && { includeExisting }) },
      });
      if (answer.status === 200) {
        showToast(t('review.enabled'));
        onEnabled();
        return;
      }
      const refusal = refusalOf(answer.body);
      if (refusal?.code === 'settings_changed') {
        setOutdated(view);
      } else {
        const worded = WORDED_REFUSALS.find((code) => code === refusal?.code);
        setNotice(worded ? t(`review.refused.${worded}`) : refusal?.error ?? `HTTP ${answer.status}`);
      }
      read();
    } catch (err) {
      setNotice(t('review.noAnswer', { reason: err instanceof Error ? err.message : String(err) }));
      read();
    } finally {
      setSending(false);
    }
  };

  const trust = async (path: string) => {
    try {
      const refused = await trustFolder(automation.projectId, view!.target.serverName!, path);
      if (refused) showToast(refused.error, { error: true });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { error: true });
    }
    again();
  };

  return (
    <div className="automation-contents" {...pressed}>
      <Modal
        title={t('review.title', { name: automation.name })}
        open
        onClose={onClose}
        maxWidth={720}
        busy={sending}
        actions={(
          <Button variant="primary" onClick={() => void enable()} loading={sending} disabled={!enableable}>
            {t(automation.enabled ? 'review.enableAgain' : 'review.enable')}
          </Button>
        )}
      >
        <div className="automation-review">
          {notice && <Notice tone="warning" role="alert"><VisibleText text={notice} /></Notice>}
          {preview.kind === 'reading' && (
            <div role="status">
              <LoadingState />
              <p className="automation-meta automation-center">{t('review.reading')}</p>
            </div>
          )}
          {preview.kind === 'failed' && (
            <Notice tone="danger" role="alert" sub={<VisibleText text={preview.error} />} action={<Button size="sm" onClick={again}>{t('retry')}</Button>}>
              {t('review.failed')}
            </Notice>
          )}
          {view && (
            <>
              <ReviewSummary view={view} />
              <ReviewProblems problems={view.problems} onGo={onGo} onTrust={(path) => void trust(path)} />
              {outdated && (
                <Notice tone="warning" role="alert" action={<Button size="sm" onClick={() => setOutdated(null)}>{t('review.seen')}</Button>}>
                  {t(sinceShown.length > 0 ? 'review.changedMeanwhile' : 'review.changedUnseen')}
                </Notice>
              )}
              {sinceShown.length > 0 && <ChangeList changes={sinceShown} />}
              {!outdated && view.approved && view.contents && (
                <section aria-label={t('review.sinceApproved')}>
                  <h3 className="automation-subtitle">{t('review.sinceApproved')}</h3>
                  {sinceApproved.length > 0 ? <ChangeList changes={sinceApproved} /> : <p className="automation-meta">{t('review.sameAsApproved')}</p>}
                </section>
              )}
              {view.automation.target.kind === 'issues' && view.issues !== undefined && (
                <IssueCounts counts={view.issues} includeExisting={includeExisting} onChange={setIncludeExisting} />
              )}
              <ReviewDetails view={view} />
            </>
          )}
        </div>
      </Modal>
    </div>
  );
}
