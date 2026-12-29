import { useEffect, useRef, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { useOpenGlobalSearch } from '../../../search/GlobalSearch';
import { Icon } from '../../../ui/Icon';
import { IconButton } from '../../../ui/IconButton';
import NextSidebar from './NextSidebar';
import SidebarResizeHandle from './SidebarResizeHandle';
import { SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH, type SidebarLayout } from './useSidebarLayout';

/** The content beside the sidebar is never drawn narrower than this. */
const CONTENT_MIN_WIDTH = 320;

export default function SidebarColumn({ layout, onAddEnvironment }: { layout: SidebarLayout; onAddEnvironment: () => void }) {
  const { t } = useTranslation('workspace');
  const openSearch = useOpenGlobalSearch();
  const column = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const toggled = useRef(false);
  const { collapsed, width } = layout;

  // The button that was pressed is gone: the focus goes to the one that undoes it.
  useEffect(() => {
    if (!toggled.current) return;
    toggled.current = false;
    toggle.current?.focus();
  }, [collapsed]);

  const setCollapsed = (next: boolean) => {
    toggled.current = true;
    layout.setCollapsed(next);
  };

  const measure = () => {
    const element = column.current!;
    return {
      width: element.getBoundingClientRect().width,
      limit: Math.min(SIDEBAR_MAX_WIDTH, element.parentElement!.getBoundingClientRect().width - CONTENT_MIN_WIDTH),
    };
  };

  const style = { '--sidebar-width': `${width}px`, '--content-min-width': `${CONTENT_MIN_WIDTH}px` } as CSSProperties;

  return (
    <aside ref={column} className={collapsed ? 'next-sidebar is-collapsed' : 'next-sidebar'} style={style} aria-label={t('frame.next.sidebar')}>
      {collapsed ? (
        <IconButton ref={toggle} type="button" title={t('frame.next.expand')} aria-label={t('frame.next.expand')} onClick={() => setCollapsed(false)}>
          <Icon name="panel-left-open" size={16} />
        </IconButton>
      ) : (
        <>
          <NextSidebar onSearch={() => openSearch()} onAddEnvironment={onAddEnvironment} collapse={{ onCollapse: () => setCollapsed(true), ref: toggle }} />
          <SidebarResizeHandle
            label={t('frame.next.resize')}
            width={width}
            minWidth={SIDEBAR_MIN_WIDTH}
            maxWidth={SIDEBAR_MAX_WIDTH}
            defaultWidth={SIDEBAR_DEFAULT_WIDTH}
            measure={measure}
            onResize={layout.resize}
            onCommit={layout.commitWidth}
          />
        </>
      )}
    </aside>
  );
}
