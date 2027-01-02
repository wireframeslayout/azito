import { useId, type HTMLAttributes, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../ui/Icon';

interface ThreadRowProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  ref: Ref<HTMLDivElement>;
  level: number;
  posinset: number;
  setsize: number;
  title: string;
  /** Before the title, said by it: drawn only. */
  icon?: ReactNode;
  /** The line under the title; `''` keeps its place, undefined draws one line. */
  detail?: ReactNode;
  /** What follows the title on its line (a conversation's number). */
  meta?: ReactNode;
  /** Undefined: nothing to open, and no control for it. */
  expanded?: boolean;
  onToggle?: () => void;
  selected: boolean;
  /** It left the list and only keeps its place: it cannot be pressed. */
  gone: boolean;
  /** `data-press` of the opening control (`usePressGuard`). */
  togglePress?: string;
  working?: boolean;
  mark: ReactNode;
  /** Opens the row's menu at its "⋯", which is for the pointer: the keyboard has Shift+F10. Undefined: no menu. */
  onMenu?: (anchor: HTMLElement) => void;
  /** `data-press` of the "⋯" (`usePressGuard`). */
  menuPress?: string;
  /** A long press opens the menu: the "⋯" is a button seen only when it has the keyboard, for where no press is held. */
  quietMenu?: boolean;
}

/** One `treeitem` of the thread list: a thread (two lines) or a conversation (one). */
export default function ThreadRow({ ref, level, posinset, setsize, title, icon, detail, meta, expanded, onToggle, togglePress, selected, gone, working, mark, onMenu, menuPress, quietMenu, ...rest }: ThreadRowProps) {
  const { t } = useTranslation('workspace');
  const textId = useId();
  const markId = useId();
  const classes = ['thread-row', gone ? 'is-gone' : 'row-hover', selected && 'row-selected', working && 'aw-row-working'].filter(Boolean).join(' ');
  return (
    <div
      {...rest}
      ref={ref}
      role="treeitem"
      aria-level={level}
      aria-posinset={posinset}
      aria-setsize={setsize}
      aria-expanded={expanded}
      aria-selected={selected}
      aria-disabled={gone || undefined}
      aria-keyshortcuts={onMenu && 'Shift+F10'}
      // Named by what it shows: the button in it is not part of the name.
      aria-labelledby={quietMenu ? `${textId} ${markId}` : undefined}
      className={classes}
      data-level={level}
    >
      {/* For the pointer: the keyboard opens and closes with the arrows. */}
      <span
        className="thread-row-toggle"
        aria-hidden="true"
        data-press={togglePress}
        onClick={onToggle && ((event) => { event.stopPropagation(); onToggle(); })}
      >
        {expanded !== undefined && <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={14} />}
      </span>
      {icon}
      <span className="thread-row-text" id={textId}>
        <span className="thread-row-line">
          <span className="thread-row-title" title={title}>{title}</span>
          {meta}
        </span>
        {detail !== undefined && <span className="thread-row-detail">{detail}</span>}
      </span>
      {quietMenu ? <span className="thread-row-mark" id={markId}>{mark}</span> : mark}
      {onMenu && quietMenu && (
        <button
          type="button"
          className="thread-row-menu-quiet"
          tabIndex={rest.tabIndex}
          aria-label={t('frame.next.threads.rowMenu', { name: title })}
          data-press={menuPress}
          onClick={(event) => { event.stopPropagation(); onMenu(event.currentTarget); }}
          // The tree would take the key as one of the row.
          onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}
        >
          <Icon name="more" size={16} />
        </button>
      )}
      {onMenu && !quietMenu && (
        <span
          className="thread-row-more"
          aria-hidden="true"
          data-press={menuPress}
          onClick={(event) => { event.stopPropagation(); onMenu(event.currentTarget); }}
        >
          <Icon name="more" size={14} />
        </span>
      )}
    </div>
  );
}
