import { Button } from '../ui';
import { Icon } from '../ui/Icon';

interface ForkDividerProps {
  /** Where the conversation was forked from. */
  label: string;
  /** What has become of that conversation, or why what was taken over is not shown. */
  note?: string;
  /** Not set: there is nowhere to go. */
  action?: { label: string; onClick: () => void };
}

/** The line between what a forked conversation took over and what was said in it. */
export default function ForkDivider({ label, note, action }: ForkDividerProps) {
  return (
    <div className="fork-divider" role="group" aria-label={label}>
      <div className="fork-divider-line">
        <Icon name="fork" size={14} />
        <span className="fork-divider-label">{label}</span>
      </div>
      {note && <div className="fork-divider-note">{note}</div>}
      {action && <Button type="button" variant="ghost" size="sm" onClick={action.onClick}>{action.label}</Button>}
    </div>
  );
}
