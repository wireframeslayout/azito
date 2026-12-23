import { useState, type ReactNode } from 'react';
import { useKeepFocus } from './useKeepFocus';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../hooks/useIsMobile';
import ContextMenu, { useContextMenu, type ContextMenuItem } from '../ContextMenu';
import { fileIconFor } from '../files/fileIconFor';
import { ActionSheet, SegmentedToggle, ToolbarButton } from '../ui';
import { Icon } from '../ui/Icon';
import { FileInfoDialog } from './FileInfoDialog';
import type { InfoDetail, ViewerFile, ViewSwitch } from './viewerTypes';

export interface ViewerBarProps {
  file: ViewerFile;
  dirty?: boolean;
  /** The switch between ways of showing the file (source / preview, table / text); menu rows on a phone. */
  view?: ViewSwitch;
  /** The main operations (save, edit). */
  actions?: ReactNode;
  /** Menu rows of the viewer itself, above the rows about the file. */
  menuItems?: ContextMenuItem[];
  /** Rows of the info dialog that only the viewer knows (encoding, lines). */
  details?: InfoDetail[];
}

const SEPARATOR: ContextMenuItem = { label: '', separator: true, onClick: () => {} };

/** The one bar over every opened file. */
export function ViewerBar({ file, dirty = false, view, actions, menuItems = [], details = [] }: ViewerBarProps) {
  const { t } = useTranslation('files');
  const mobile = useIsMobile();
  const context = useContextMenu();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const focus = useKeepFocus();
  const icon = fileIconFor(file.name);
  const fileItems: ContextMenuItem[] = [
    ...(mobile ? [{ label: t('explorer.download'), icon: <Icon name="download" size={16} />, onClick: file.download }] : []),
    ...file.menuItems,
    { label: t('viewer.info.title'), icon: <Icon name="info" size={16} />, onClick: () => setInfoOpen(true) },
  ];
  const viewItems: ContextMenuItem[] = mobile && view ? view.options.map((option) => ({ label: option.label, selected: option.value === view.value, onClick: () => view.onChange(option.value) })) : [];
  const items = [viewItems, menuItems, fileItems].filter((group) => group.length).flatMap((group, index) => index ? [SEPARATOR, ...group] : group);
  const openMenu = (button: HTMLElement) => {
    if (mobile) { setSheetOpen(true); return; }
    if (context.menu) { context.hide(); return; }
    const rect = button.getBoundingClientRect();
    context.showAt(rect.right, rect.bottom + 4, items, { label: t('viewer.more'), anchor: button });
  };
  return (
    <header className="viewer-bar">
      <div className="viewer-name">
        <span style={{ color: icon.color, display: 'inline-flex' }} aria-hidden="true"><Icon name={icon.icon} size={16} /></span>
        <h2 className="viewer-name-text" title={file.tooltip}>{file.name}</h2>
        {dirty && <span className="viewer-dirty"><span className="viewer-dirty-dot" aria-hidden="true" /><span className={mobile ? 'sr-only' : undefined}>{t('viewer.unsaved')}</span></span>}
      </div>
      <div className="viewer-bar-actions" ref={focus.area} onFocus={focus.onFocus} onBlur={focus.onBlur}>
        {!mobile && view && <SegmentedToggle options={view.options} value={view.value} onChange={view.onChange} ariaLabel={view.label} />}
        {actions}
        {!mobile && <ToolbarButton icon="download" label={t('explorer.download')} onClick={file.download} />}
        <ToolbarButton icon="more" label={t('viewer.more')} aria-haspopup={mobile ? 'dialog' : 'menu'} onClick={(event) => openMenu(event.currentTarget)} />
      </div>
      {context.menu && <ContextMenu menu={context.menu} onClose={context.hide} />}
      {mobile && sheetOpen && <ActionSheet open onClose={() => setSheetOpen(false)} title={file.name} items={items} />}
      {infoOpen && <FileInfoDialog file={file} details={details} mobile={mobile} onClose={() => setInfoOpen(false)} />}
    </header>
  );
}
