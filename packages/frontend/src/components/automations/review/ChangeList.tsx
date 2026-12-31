import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { annotatedDiff } from '@azito/shared';
import LineDiff from '../../diff/LineDiff';
import { VisibleText } from '../../ui';
import type { Change } from './approvedChanges';

/** A short change is open from the start; a long one is drawn when it is opened. */
const SHORT_LINES = 24;

function ChangeItem({ change }: { change: Change }) {
  const { t } = useTranslation('automations');
  const [open, setOpen] = useState(() => change.before.split('\n').length + change.after.split('\n').length <= SHORT_LINES);
  const title = t(`review.change.${change.kind}`, { name: change.name });
  const mark = change.before === '' ? 'added' : change.after === '' ? 'removed' : 'changed';
  return (
    <li>
      <details className="automation-fold" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary><VisibleText text={title} /> <span className="automation-meta">{t(`review.change.${mark}`)}</span></summary>
        {open && <LineDiff lines={annotatedDiff(change.before, change.after)} label={title} />}
      </details>
    </li>
  );
}

export default function ChangeList({ changes }: { changes: Change[] }) {
  return <ul className="automation-list">{changes.map((change) => <ChangeItem key={change.id} change={change} />)}</ul>;
}
