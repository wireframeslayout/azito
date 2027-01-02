import { useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react';
import { formatWindowId } from '@azito/shared';
import { useTranslation } from 'react-i18next';
import { pressValue, type PressGuard } from '../../hooks/usePressGuard';
import type { ContextMenuItem } from '../ContextMenu';
import type { HeadingPanel } from '../transcript/headingPanel';
import { Button, MenuButton } from '../ui';
import { Icon } from '../ui/Icon';
import SessionMark, { markOf } from './SessionMark';
import type { ChatSession } from './sessionTypes';

interface SessionRowActionsProps {
  session: ChatSession;
  press: PressGuard['handlers'];
  showsState?: boolean;
  /** Set while an earlier record is read and this row has room to say so: its name, and the way back. */
  earlier: { label: string; onLeave: () => void } | null;
  panels: readonly (HeadingPanel | null)[];
  /** Little room: the panels' buttons are rows of the menu, and what they would show stands on the menu's button. */
  tight: boolean;
  onOpenCli?: () => void;
  /** Null where the conversation's rows are in another menu; the buttons above are then all there is. */
  menu: { items: ContextMenuItem[]; ref: RefObject<HTMLDivElement | null> } | null;
  /** Where the focus goes when what had it leaves the row. */
  home: () => HTMLElement | null;
}

/**
 * One button's place: it says whose it is, is taken only as what was pressed, and does not take the focus away with it. A
 * panel open under it is closed as the place is taken down.
 */
function Place({ press, home, panel, children }: {
  press: string;
  home: SessionRowActionsProps['home'];
  panel?: HeadingPanel;
  children: ReactNode;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const latest = useRef(panel);
  latest.current = panel;
  useLayoutEffect(() => {
    const element = ref.current!;
    // Remembered, not read at the end: the row may leave the page, focus and all, before this is taken down.
    let held = element.contains(document.activeElement);
    const took = () => { held = true; };
    // Still in the page afterwards: the focus went elsewhere by itself.
    const left = () => queueMicrotask(() => { if (element.isConnected) held = element.contains(document.activeElement); });
    element.addEventListener('focusin', took);
    element.addEventListener('focusout', left);
    return () => {
      element.removeEventListener('focusin', took);
      element.removeEventListener('focusout', left);
      const open = latest.current?.open === true;
      if (open) latest.current!.close();
      // Moved once what takes its place is there.
      if (held || open) setTimeout(() => { if (document.activeElement === document.body) home()?.focus(); });
    };
  }, [home]);
  return <span ref={ref} className="thread-slot-item" data-press={press}>{children}</span>;
}

/** What a conversation has at the end of a row of tabs. */
export default function SessionRowActions({ session, press, showsState, earlier, panels, tight, onOpenCli, menu, home }: SessionRowActionsProps) {
  const { t } = useTranslation('chat');
  const name = session.title === null ? t('untitled', { number: session.number }) : `${session.title} ${formatWindowId(session.number)}`;
  const mark = markOf(session);
  const state = showsState && mark !== 'idle' ? (
    <span className="chat-header-state" title={t(`activity.${mark}`)}>
      <SessionMark session={session} />
      <span className="sr-only">{t(`activity.${mark}`)}</span>
    </span>
  ) : null;
  const menuRef = menu?.ref;
  const anchor = useMemo<RefObject<HTMLButtonElement | null> | undefined>(
    () => menuRef && { get current() { return menuRef.current?.querySelector('button') ?? null; } },
    [menuRef],
  );
  const held = tight ? panels.flatMap((panel) => panel?.row ?? []) : [];
  const count = held.reduce((sum, row) => sum + row.count, 0);
  const said = [`${t('menu')}: ${name}`, ...held.map((row) => row.label), ...(tight && state ? [t(`activity.${mark}`)] : [])].join(' · ');
  const item = (kind: string, node: ReactNode) => node && <Place press={pressValue(kind, String(session.id))} home={home}>{node}</Place>;
  return (
    <div className="thread-slot" role="group" aria-label={name} {...press}>
      {!tight && state}
      {item('current', earlier && (
        <Button size="sm" variant="ghost" title={t('conversations.goToCurrent')} aria-label={`${earlier.label}: ${t('conversations.goToCurrent')}`} onClick={earlier.onLeave}>
          <Icon name="arrow-left" size={14} /> {earlier.label}
        </Button>
      ))}
      {panels.map((panel, index) => panel && (
        // Made anew where its button comes or goes, as it is where the row moves.
        <Place key={`${index}-${tight}`} press={pressValue(`panel${index}`, String(session.id))} home={home} panel={panel}>
          {panel.render(tight ? anchor : undefined)}
        </Place>
      ))}
      {item('cli', onOpenCli && <Button size="sm" aria-label={`${t('cli.open')}: ${name}`} onClick={onOpenCli}>{t('cli.open')}</Button>)}
      {item('menu', menu && (
        <div ref={menu.ref} style={{ display: 'contents' }}>
          <MenuButton label={said} className={tight ? 'icon-btn toolbar-text-btn thread-slot-menu' : 'icon-btn toolbar-btn'} items={menu.items}>
            <Icon name="more" size={16} />
            {tight && (
              <>
                {held.some((row) => row.alert) && <span className="subagent-button-warning"><Icon name="warning" size={14} /></span>}
                {count > 0 && <span className="thread-slot-count" aria-hidden="true">{count}</span>}
                {state && <span aria-hidden="true">{state}</span>}
              </>
            )}
          </MenuButton>
        </div>
      ))}
    </div>
  );
}
