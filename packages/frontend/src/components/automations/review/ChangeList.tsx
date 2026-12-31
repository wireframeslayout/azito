import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { annotatedDiff, diffCells, splitLines } from '@azito/shared';
import LineDiff from '../../diff/LineDiff';
import { Button, VisibleText } from '../../ui';
import type { Change } from './approvedChanges';

/** With few lines changed it is open from the start: unchanged runs are folded, however long the text. */
const FEW_LINES = 24;
/** Lines drawn at first, and with each asking for more. */
const PAGE_LINES = 200;
/** Above this, matching the two line by line would hold the screen: the text as it is now is shown instead. */
const MAX_CELLS = 1_000_000;

function ChangeItem({ change }: { change: Change }) {
  const { t } = useTranslation('automations');
  // Null: given up on.
  const [diff] = useState(() => (diffCells(change.before, change.after) > MAX_CELLS ? null : annotatedDiff(change.before, change.after)));
  const [open, setOpen] = useState(() => diff !== null && diff.filter((line) => line.type !== 'same').length <= FEW_LINES);
  const title = t(`review.change.${change.kind}`, { name: change.name });
  const mark = change.before === '' ? 'added' : change.after === '' ? 'removed' : 'changed';
  return (
    <li>
      <details className="automation-fold" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>
          <VisibleText text={title} />{' '}
          <span className="automation-meta">{change.kind === 'module' && `${t('review.moduleIs')} `}{t(`review.change.${mark}`)}</span>
        </summary>
        {open && (diff ? <LineDiff lines={diff} label={title} pageSize={PAGE_LINES} /> : <TooLarge text={change.after} label={title} />)}
      </details>
    </li>
  );
}

function TooLarge({ text, label }: { text: string; label: string }) {
  const { t } = useTranslation('automations');
  const lines = splitLines(text);
  const [shown, setShown] = useState(PAGE_LINES);
  return (
    <>
      <p className="automation-meta">{t('review.tooLarge')}</p>
      <pre className="automation-text" tabIndex={0} aria-label={label}><VisibleText text={lines.slice(0, shown).join('\n')} /></pre>
      {shown < lines.length && <Button size="sm" onClick={() => setShown(shown + PAGE_LINES)}>{t('review.more', { count: lines.length - shown })}</Button>}
    </>
  );
}

export default function ChangeList({ changes }: { changes: Change[] }) {
  return <ul className="automation-list">{changes.map((change) => <ChangeItem key={`${change.id}:${change.before.length}:${change.after.length}`} change={change} />)}</ul>;
}
