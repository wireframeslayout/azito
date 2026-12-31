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
import { changesBetween, settingsBetween, type Change } from './approvedChanges';
import ChangeList from './ChangeList';
import type { Destination } from './destinationOf';
import { refusalText } from '../refusalText';
import IssueCounts from './IssueCounts';
import ReviewDetails from './ReviewDetails';
import ReviewProblems from './ReviewProblems';
import ReviewSummary from './ReviewSummary';
import { useAutomationPreview } from './useAutomationPreview';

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
  const [outdated, setOutdated] = useState<{ view: AutomationPreviewView; includeExisting: boolean } | null>(null);

  const view = preview.kind === 'read' ? preview.view : null;
  // The choice over the issues open now was made of what is gone: it is asked for again.
  const sinceShown: Change[] = view && outdated ? [
    ...settingsBetween(t, outdated.view, view),
    ...(outdated.includeExisting
      ? [{ id: 'includeExisting', kind: 'includeExisting' as const, before: t('review.issues.existingToo'), after: t('review.issues.newOnly') }]
      : []),
    ...changesBetween(t, outdated.view, view),
  ] : [];
  const sinceApproved: Change[] = view?.approved && view.contents ? changesBetween(t, view.approved, view) : [];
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
        body: { fingerprint: view.fingerprint!, // What cannot be counted has no choice on the screen: none is sent for it.
          ...(view.automation.target.kind === 'issues' && { includeExisting: includeExisting && !!view.issues }) },
      });
      if (answer.status === 200) {
        showToast(t('review.enabled'));
        onEnabled();
        return;
      }
      const refusal = refusalOf(answer.body);
      if (refusal?.code === 'settings_changed') {
        setOutdated({ view, includeExisting });
        setIncludeExisting(false);
      } else {
        setNotice(refusalText(t, refusal?.code, refusal?.error ?? `HTTP ${answer.status}`));
      }
      read();
    } catch {
      setNotice(t('review.noAnswer'));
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
            <Notice tone="danger" role="alert" sub={preview.code && <VisibleText text={refusalText(t, preview.code, preview.error)} />} action={<Button size="sm" onClick={again}>{t('retry')}</Button>}>
              {t('review.failed')}
            </Notice>
          )}
          {view && (
            <>
              <ReviewSummary view={view} />
              <ReviewProblems problems={view.problems} steps={view.steps} onGo={onGo} onTrust={(path) => void trust(path)} />
              {outdated && (
                <Notice tone="warning" role="alert" action={<Button size="sm" onClick={() => setOutdated(null)}>{t('review.seen')}</Button>}>
                  {t(sinceShown.length > 0 ? 'review.changedMeanwhile' : 'review.changedUnseen')}
                </Notice>
              )}
              {sinceShown.length > 0 && <ChangeList changes={sinceShown} />}
              {!outdated && view.approved && view.contents && (
                <section aria-label={t('review.sinceApproved')}>
                  <h3 className="automation-subtitle">{t('review.sinceApproved')}</h3>
                  {sinceApproved.length > 0 ? <ChangeList changes={sinceApproved} /> : (
                    // Turned off for a change that is not to be seen here: it is not said to be the same.
                    <p className="automation-meta">{t(view.automation.pausedReason === 'changed' ? 'review.changedUnseen' : 'review.noneFound')}</p>
                  )}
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
