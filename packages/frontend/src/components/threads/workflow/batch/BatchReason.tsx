import { useTranslation } from 'react-i18next';
import { VisibleText } from '../../../ui';
import { readBatchReason } from '../reasonText';

interface BatchReasonProps {
  reason: string;
  /** Says what there is to do about it, where there is something. */
  withNext: boolean;
  /** Nobody is asked: a start that was refused is tried again by itself. */
  retrying?: boolean;
}

/** After these words come the names of the files that are in the way: they are read without opening anything. */
const NAMING_FILES: ReadonlySet<string> = new Set(['parent_uncommitted', 'sub_uncommitted', 'would_overwrite', 'merge_leftovers']);

/**
 * Why an item of a batch waits, or waited, in the screen's words, with what there is to do first. What the hub wrote beside
 * its words is kept folded; a reason this version does not know is shown as it is.
 */
export default function BatchReason({ reason, withNext, retrying = false }: BatchReasonProps) {
  const { t } = useTranslation('workspace');
  const { words, quoted, main } = readBatchReason(reason);
  return (
    <div className="batch-reason">
      {words.length > 0 && <p className="batch-reason-said">{words.map((word) => t(`workflow.batch.reason.${word}`)).join(' ')}</p>}
      {withNext && main !== null && <p className="batch-reason-next">{t(`workflow.batch.next.${retrying && main === 'start_refused' ? 'start_refused_retrying' : main}`)}</p>}
      {quoted !== '' && (words.length === 0 || (main !== null && NAMING_FILES.has(main))
        ? <p className="batch-reason-said"><VisibleText text={quoted} /></p>
        : (
          <details className="batch-reason-original">
            <summary>{t('workflow.batch.original')}</summary>
            <p><VisibleText text={quoted} /></p>
          </details>
        ))}
    </div>
  );
}
