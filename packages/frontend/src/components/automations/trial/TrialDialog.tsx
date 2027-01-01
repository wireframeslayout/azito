import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AutomationFireView, AutomationPreviewView, AutomationTrialPreview, AutomationView } from '@azito/contract';
import { usePressedTarget } from '../../../hooks/usePressedTarget';
import { useToast } from '../../../hooks/useToast';
import { useActionStore } from '../../actions/useWaitingItems';
import { trustFolder } from '../../chat/createSession';
import { useOpenActions } from '../../frame/next/useOpenActions';
import { useOpenThread } from '../../frame/next/useOpenThread';
import Modal from '../../Modal';
import ExternalTextCheck from '../../threads/workflow/ExternalTextCheck';
import '../../threads/workflow/workflow.css';
import { Button, LoadingState, Notice, VisibleText } from '../../ui';
import '../automations.css';
import { destinationOfFire } from '../fires/fireModel';
import { refusalText } from '../refusalText';
import { changesBetween, settingsBetween } from '../review/approvedChanges';
import ChangeList from '../review/ChangeList';
import type { Destination } from '../review/destinationOf';
import ReviewDetails from '../review/ReviewDetails';
import ReviewProblems from '../review/ReviewProblems';
import ReviewSummary from '../review/ReviewSummary';
import IssuePicker from './IssuePicker';
import { useTrial, type TrialRefusal, type TrialSubject } from './useTrial';

interface TrialDialogProps {
  automation: AutomationView;
  /** An ended fire whose issue is run again. */
  rerun?: AutomationFireView;
  /** With the fire that was started here, where one was. */
  onClose: (started?: AutomationFireView) => void;
  onGo: (destination: Destination) => void;
}

/** What one run of the automation would be, to be read before it is started. It acts outside as any run does. */
export default function TrialDialog({ automation, rerun, onClose, onGo }: TrialDialogProps) {
  const { t } = useTranslation('automations');
  const { showToast } = useToast();
  const pressed = usePressedTarget();
  const openThread = useOpenThread();
  const openActions = useOpenActions();
  const store = useActionStore();
  const { target, threadId } = automation;
  const first: TrialSubject | null = rerun ? { rerunOf: rerun.id } : target.kind === 'fixed' ? {} : null;
  const trial = useTrial(automation.id, first);
  const { preview, sending, outdated } = trial;
  /** The text the person said they read. */
  const [readText, setReadText] = useState<string | null>(null);
  const head = useRef<HTMLParagraphElement>(null);

  const view = preview.kind === 'read' ? preview.view : null;
  const issue = view?.issue ?? null;
  const busy = sending.kind === 'sending';
  const textRead = !issue || readText === view!.fingerprint;
  const startable = !!view?.fingerprint && view.problems.length === 0 && !outdated && textRead;
  const picked = trial.subject && 'issue' in trial.subject ? trial.subject.issue : null;

  // What is shown, what is compared and the fingerprint that is sent are all of one answer: never of what the screen held.
  const shown = (of: AutomationTrialPreview): AutomationPreviewView => ({ ...of, approved: null });
  const changes = view && outdated
    ? [...settingsBetween(t, shown(outdated), shown(view)), ...changesBetween(t, outdated, view)]
    : [];
  const pushes = view?.contents?.steps.some((step) => step.verify === 'push') ?? true;

  const close = () => onClose(sending.kind === 'started' ? sending.fire : undefined);
  const goToFire = (fire: AutomationFireView) => {
    close();
    if (destinationOfFire(fire) === 'action') {
      store.requestOpen({ source: 'automation_fire', id: String(fire.id) }, threadId);
      openActions({ threadId });
    } else openThread({ threadId: fire.childThreadId!, focus: true, showRun: fire.runId ?? undefined });
  };

  const trust = async (path: string) => {
    try {
      const refused = await trustFolder(automation.projectId, view!.target.serverName!, path);
      if (refused) showToast(refused.error, { error: true });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { error: true });
    }
    trial.read(trial.subject!);
  };

  const refusal = (why: TrialRefusal) => (
    <Notice
      tone="warning"
      role="alert"
      action={why.fire && destinationOfFire(why.fire) && <Button size="sm" onClick={() => goToFire(why.fire!)}>{t('trial.goToFire', { number: why.fire.number })}</Button>}
    >
      <VisibleText text={refusalText(t, why.code, why.error)} />
    </Notice>
  );

  const started = sending.kind === 'started' ? sending.fire : null;

  return (
    <div className="automation-contents" {...pressed}>
      <Modal
        title={t(rerun ? 'trial.rerunTitle' : 'trial.title', { name: automation.name, number: rerun?.number })}
        open
        onClose={close}
        maxWidth={720}
        busy={busy}
        hideCancel={started !== null}
        actions={started ? (
          <>
            <Button onClick={close}>{t('trial.close')}</Button>
            {destinationOfFire(started) && <Button variant="primary" autoFocus onClick={() => goToFire(started)}>{t('trial.open')}</Button>}
          </>
        ) : (
          <Button variant="primary" onClick={() => void trial.start()} loading={busy} disabled={!startable}>
            {t(sending.kind === 'unanswered' ? 'trial.sendAgain' : rerun ? 'trial.rerun' : 'trial.start')}
          </Button>
        )}
      >
        <div className="automation-review">
          {started ? (
            <Notice tone="success">{t('trial.started', { number: started.number })}</Notice>
          ) : (
            <>
              {view && <Notice tone="warning">{t(pushes ? 'trial.outside' : 'trial.outsideNoPush')}</Notice>}
              {sending.kind === 'unanswered' && <Notice tone="warning" role="alert">{t('trial.unanswered')}</Notice>}
              {sending.kind === 'refused' && refusal(sending.refusal)}
              {!rerun && target.kind === 'issues' && (
                <IssuePicker
                  projectId={automation.projectId}
                  repositoryId={target.repositoryId}
                  value={picked}
                  disabled={busy}
                  onPick={(number) => trial.read({ issue: number })}
                />
              )}
              {preview.kind === 'reading' && (
                <div role="status">
                  <LoadingState />
                  <p className="automation-meta automation-center">{t('review.reading')}</p>
                </div>
              )}
              {preview.kind === 'failed' && (
                <>
                  {refusal(preview.refusal)}
                  <Button size="sm" onClick={() => trial.read(trial.subject!)}>{t('retry')}</Button>
                </>
              )}
              {view && (
                <>
                  <ReviewSummary view={shown(view)} once />
                  <ReviewProblems problems={view.problems} steps={view.steps} onGo={onGo} onTrust={(path) => void trust(path)} />
                  {outdated && (
                    <Notice tone="warning" role="alert" action={<Button size="sm" onClick={trial.seen}>{t('review.seen')}</Button>}>
                      {t(outdated.issue && issue && outdated.issue.text !== issue.text ? 'trial.textChanged' : 'trial.changed')}
                    </Notice>
                  )}
                  {changes.length > 0 && <ChangeList changes={changes} />}
                  {issue && (
                    <>
                      {issue.author !== null && <p className="automation-meta"><VisibleText text={t('fires.author', { author: issue.author })} /></p>}
                      {issue.notes.map((note) => <Notice key={note} tone="warning">{t(`trial.note.${note}`)}</Notice>)}
                      <ExternalTextCheck
                        // The text the run is given begins with the title.
                        text={{ title: '', description: issue.text }}
                        checked={textRead}
                        onChange={(checked) => setReadText(checked ? view.fingerprint : null)}
                        headRef={head}
                      />
                      <p className="automation-meta">{t(rerun ? 'trial.rerunAsks' : 'trial.laterTaken')}</p>
                    </>
                  )}
                  <ReviewDetails view={shown(view)} />
                </>
              )}
            </>
          )}
        </div>
      </Modal>
    </div>
  );
}
