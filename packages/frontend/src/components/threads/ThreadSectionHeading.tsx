import type { ReactNode } from 'react';
import { pressValue } from '../../hooks/usePressGuard';
import { Icon } from '../ui/Icon';
import ThreadMark from './ThreadMark';
import type { ThreadSignals } from './threadSignals';

interface ThreadSectionHeadingProps {
  /** Tells its button from the others in `data-press`. */
  section: string;
  label: string;
  open: boolean;
  onToggle: () => void;
  /** What waits in the section, said also while it is closed. */
  signals: ThreadSignals;
  /** At the right end. */
  children?: ReactNode;
}

/** The heading over one part of the thread list, which folds it. */
export default function ThreadSectionHeading({ section, label, open, onToggle, signals, children }: ThreadSectionHeadingProps) {
  return (
    <div className="thread-section">
      <h3>
        <button type="button" className="thread-section-toggle row-hover" aria-expanded={open} data-press={pressValue('section', `section/${section}`)} onClick={onToggle}>
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} />
          <span>{label}</span>
        </button>
      </h3>
      <ThreadMark signals={signals} />
      {children}
    </div>
  );
}
