import { useId, useState, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import type { BatchCandidate, WorkflowRunPreview } from '@azito/contract';
import { pressValue } from '../../../../hooks/usePressGuard';
import { Button, Chip, FormTextarea, Notice, VisibleText } from '../../../ui';
import ExternalTextCheck from '../ExternalTextCheck';
import { problemText } from '../problemText';
import { ProblemText } from '../StepPreviewList';
import BatchAfterPicker from './BatchAfterPicker';
import BatchResume from './BatchResume';
import { REQUEST_MAX, type DraftItem, type PreviousChoice } from './batchModel';
import { isToBeRead, type BatchItemView } from './useBatchTarget';

interface BatchItemCardProps {
  candidate: BatchCandidate;
  /** The row left the list while it was being pointed at. */
  gone: boolean;
  /** Undefined: not chosen. */
  item: DraftItem | undefined;
  items: readonly DraftItem[];
  /** What the preview says of it; undefined until one has read it. */
  view: BatchItemView | undefined;
  problems: WorkflowRunPreview['problems'];
  request: string;
  changed: boolean;
  /** Its request was changed elsewhere and has not been looked at. */
  textChanged: boolean;
  read: boolean;
  /** Carried over, with a request written for it that will therefore not run. */
  writtenNotRun: boolean;
  /** An issue that was added already had this sub-thread. */
  reused: boolean;
  /** The batch before had taken it in. */
  wasDone: boolean;
  headRef: Ref<HTMLParagraphElement>;
  titleOf: (threadId: number) => string;
  onToggle: (chosen: boolean) => void;
  onRequest: (request: string) => void;
  onAfter: (after: number[]) => void;
  onPrevious: (choice: PreviousChoice | undefined) => void;
  onRead: (checked: boolean) => void;
  onSeenText: () => void;
  onOpen: () => void;
}

/** One sub-thread as a choice for the batch, with what is to be done in it once it is chosen. */
export default function BatchItemCard(props: BatchItemCardProps) {
  const { candidate, gone, item, items, view, problems, request, changed, textChanged, read, writtenNotRun, reused, wasDone, headRef, titleOf } = props;
  const { t } = useTranslation('workspace');
  const [open, setOpen] = useState<boolean | null>(null);
  const ids = { title: useId(), request: useId(), detail: useId() };
  const { threadId, unavailable } = candidate;
  const press = (action: string) => pressValue(action, String(threadId));
  const expanded = textChanged || (open ?? (problems.length > 0 || request.trim() === ''));
  const reason = unavailable && (problemText(t, unavailable.code) ?? unavailable.code);
  return (
    <li
      className="batch-item"
      data-chosen={item ? true : undefined}
      data-marked={changed || undefined}
      data-problem={problems.length > 0 || undefined}
      // Where the person is taken to when it is not as it was shown, or has something to put right.
      {...((changed || problems.length > 0) && { tabIndex: -1, 'aria-labelledby': ids.title })}
    >
      <div className="batch-item-head">
        <label className="batch-item-choice" data-press={press('choose')}>
          <input type="checkbox" checked={item !== undefined} disabled={gone || (!item && unavailable !== null)}
            onChange={(event) => props.onToggle(event.target.checked)} />
          <span id={ids.title} className="batch-item-title"><VisibleText text={candidate.title} /></span>
        </label>
        {candidate.issueNumber !== null && <span className="workflow-meta">#{candidate.issueNumber}</span>}
        {changed && <Chip tone="red">{t('workflow.start.mark.changed')}</Chip>}
        <Button size="sm" data-press={press('open')} onClick={props.onOpen}>{t('workflow.batchStart.open')}</Button>
      </div>
      {/* The preview says the same of a chosen one. */}
      {reason && !problems.some((problem) => problem.code === unavailable!.code) && <p className="workflow-meta">{reason}</p>}
      {reused && <p className="workflow-meta" role="status">{t('workflow.batchStart.reused')}</p>}
      {!item && wasDone && <p className="workflow-meta">{t('workflow.batchStart.staysMerged')}</p>}
      {problems.map((problem, index) => (
        <p key={index} className="batch-problem"><ProblemText problem={problem} /></p>
      ))}
      {item && view?.resume && (
        <BatchResume threadId={threadId} resume={view.resume} value={item.previous} wasDone={wasDone} onChange={props.onPrevious}
          onLeaveOut={() => props.onToggle(false)} />
      )}
      {writtenNotRun && <p className="batch-problem" role="status">{t('workflow.batchStart.notRun')}</p>}
      {item && view && isToBeRead(view) && (
        <ExternalTextCheck text={view.external!} request={view.request} checked={read} onChange={props.onRead} headRef={headRef} />
      )}
      {item && (
        <>
          <button type="button" className="batch-item-more" aria-expanded={expanded} aria-controls={ids.detail}
            data-press={press('more')} onClick={() => setOpen(!expanded)}
          >
            {t('workflow.batchStart.detail')}
            {item.after.length > 0 && <span className="workflow-meta">{t('workflow.batchStart.waits', { count: item.after.length })}</span>}
          </button>
          <div id={ids.detail} className="batch-item-detail" hidden={!expanded}>
            <label htmlFor={ids.request} className="workflow-meta">{t('workflow.batchStart.request')}</label>
            <FormTextarea id={ids.request} rows={4} maxLength={REQUEST_MAX} value={request}
              onChange={(event) => props.onRequest(event.target.value)} />
            {textChanged && (
              <Notice
                tone="warning"
                role="alert"
                // Of outside text, reading all of it above says this too.
                action={view && isToBeRead(view) ? undefined
                  : <Button size="sm" data-press={press('seen')} onClick={props.onSeenText}>{t('workflow.start.seen')}</Button>}
              >
                {t('workflow.batchStart.textChanged')}
              </Notice>
            )}
            <BatchAfterPicker item={item} items={items} titleOf={titleOf} onChange={props.onAfter} />
          </div>
        </>
      )}
    </li>
  );
}
