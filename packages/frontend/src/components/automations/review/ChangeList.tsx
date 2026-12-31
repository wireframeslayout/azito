import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { annotatedDiff } from '@azito/shared';
import LineDiff from '../../diff/LineDiff';
import { VisibleText } from '../../ui';
import type { Change } from './approvedChanges';

/** With few lines changed it is open from the start: unchanged runs are folded, however long the text. */
const FEW_LINES = 24;

function ChangeItem({ change }: { change: Change }) {
  const { t } = useTranslation('automations');
  const [diff] = useState(() => annotatedDiff(change.before, change.after));
  const [open, setOpen] = useState(() => diff.filter((line) => line.type !== 'same').length <= FEW_LINES);
  const title = t(`review.change.${change.kind}`, { name: change.name });
  const mark = change.before === '' ? 'added' : change.after === '' ? 'removed' : 'changed';
  return (
    <li>
      <details className="automation-fold" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary><VisibleText text={title} /> <span className="automation-meta">{t(`review.change.${mark}`)}</span></summary>
        {open && <LineDiff lines={diff} label={title} />}
      </details>
    </li>
  );
}

export default function ChangeList({ changes }: { changes: Change[] }) {
  return <ul className="automation-list">{changes.map((change) => <ChangeItem key={`${change.id}:${change.before.length}:${change.after.length}`} change={change} />)}</ul>;
}
