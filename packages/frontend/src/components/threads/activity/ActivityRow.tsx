import { formatRelativeTime } from '../../../utils/time';
import { VisibleText } from '../../ui';
import { Icon } from '../../ui/Icon';
import { ListRow } from '../../ui/ListRow';
import type { RowSpec } from './activityRows';

interface ActivityRowProps {
  row: RowSpec;
  /** Marks the row for a list that keeps the reading place. */
  anchor?: string;
}

export default function ActivityRow({ row, anchor }: ActivityRowProps) {
  const { target } = row;
  const reason = target && 'reason' in target ? target.reason : null;
  return (
    <ListRow
      size="sm"
      iconTone="plain"
      icon={<Icon name={row.icon} size={14} />}
      title={<span title={row.title} data-row={anchor}><VisibleText text={row.title} oneLine /></span>}
      description={(
        <>
          <span className="activity-row-meta">{row.kind} · {formatRelativeTime(row.at)}</span>
          {reason && <span className="activity-row-reason">{reason}</span>}
        </>
      )}
      href={target && 'href' in target ? target.href : undefined}
      onClick={target && 'run' in target ? target.run : undefined}
    />
  );
}
