import type { HTMLAttributes, MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlobUrl } from '../../hooks/useBlobUrl';
import { longPressStyle } from '../../hooks/useLongPress';
import { pressValue } from '../../hooks/usePressGuard';
import { formatSizeCompact } from '../../utils/formatSize';
import { formatRelativeTime } from '../../utils/time';
import { fileIconFor } from '../files/fileIconFor';
import type { FileEntry } from '../files/backend/FilesBackend';
import { Icon } from '../ui/Icon';
import { describeEntry, entryTooltip } from './entryText';
import { isImageName } from './storageFiles';

export interface StorageEntryRowProps {
  entry: FileEntry;
  /** Where an image's thumbnail is read from. */
  rawPath: string;
  isSelected: boolean;
  /** Its tab is the one on screen. */
  isOpen: boolean;
  /** Holds the list's one tab stop. */
  isTabStop: boolean;
  /** The phone's select mode: every row shows its checkbox beside the icon, and a tap selects. */
  isSelecting: boolean;
  isDropTarget: boolean;
  isDragged: boolean;
  /** Shows when it was updated instead of its size. */
  showDate: boolean;
  mobile: boolean;
  onPress: (event: MouseEvent) => void;
  onToggle: (withShift: boolean) => void;
  onMenu: (x: number, y: number, anchor?: HTMLElement) => void;
  onFocus: () => void;
  /** Drag and long-press handlers. */
  gestures: HTMLAttributes<HTMLDivElement>;
}

export function StorageEntryRow({ entry, rawPath, isSelected, isOpen, isTabStop, isSelecting, isDropTarget, isDragged, showDate, mobile, onPress, onToggle, onMenu, onFocus, gestures }: StorageEntryRowProps) {
  const { t, i18n } = useTranslation('storage');
  const tail = showDate ? (entry.lastModified ? formatRelativeTime(entry.lastModified) : '') : (entry.size === undefined ? '' : formatSizeCompact(entry.size));
  const className = ['storage-row row-hover', isSelected && 'row-selected', isOpen && 'is-open', isSelecting && 'is-selecting', isDropTarget && 'is-drop-target', isDragged && 'is-dragged'].filter(Boolean).join(' ');
  return (
    <div {...gestures} role="row" aria-selected={isSelected} aria-current={isOpen || undefined} aria-label={describeEntry(entry, t)} title={mobile ? undefined : entryTooltip(entry, t, i18n.language)}
      data-path={entry.path} data-press={pressValue('entry', entry.path)} tabIndex={isTabStop ? 0 : -1} className={className} style={longPressStyle}
      onFocus={onFocus} onClick={onPress}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); onMenu(event.clientX, event.clientY); }}>
      <span role="gridcell" className="storage-row-lead">
        {(!mobile || isSelecting) && <input type="checkbox" className="check-box storage-row-check" tabIndex={-1} checked={isSelected} aria-label={t('list.select', { name: entry.name })}
          onClick={(event) => event.stopPropagation()} onChange={(event) => onToggle((event.nativeEvent as globalThis.MouseEvent).shiftKey === true)} />}
        <span className="storage-row-icon"><EntryIcon entry={entry} rawPath={rawPath} /></span>
      </span>
      <span role="gridcell" className="storage-row-name">{entry.name}</span>
      <span role="gridcell" className="storage-row-tail">
        <span className="storage-row-meta">{tail}</span>
        {!isSelecting && <button type="button" tabIndex={-1} className="icon-btn storage-row-more" aria-label={t('menu.for', { name: entry.name })} aria-haspopup="menu"
          onClick={(event) => { event.stopPropagation(); const rect = event.currentTarget.getBoundingClientRect(); onMenu(rect.left, rect.bottom, event.currentTarget); }}>
          <Icon name="more" size={16} />
        </button>}
      </span>
    </div>
  );
}

export function EntryIcon({ entry, rawPath }: { entry: FileEntry; rawPath: string }) {
  if (entry.type === 'directory') return <Icon name="files" size={16} style={{ color: 'var(--accent)' }} />;
  if (isImageName(entry.name)) return <Thumbnail rawPath={rawPath} name={entry.name} />;
  const { icon, color } = fileIconFor(entry.name);
  return <Icon name={icon} size={16} style={{ color }} />;
}

function Thumbnail({ rawPath, name }: { rawPath: string; name: string }) {
  const { url } = useBlobUrl(rawPath);
  const { icon, color } = fileIconFor(name);
  return url ? <img src={url} alt="" draggable={false} className="storage-row-thumbnail" /> : <Icon name={icon} size={16} style={{ color }} />;
}
