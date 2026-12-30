import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { focusWhenUsable } from '../../frame/next/tabs/focusWhenUsable';
import { panelDomId } from '../../frame/next/tabs/domIds';
import { AnchoredPanel } from '../../ui/AnchoredPanel';
import { Icon } from '../../ui/Icon';
import ActivityPanel from './ActivityPanel';
import { sectionHeadingId } from './ActivitySection';
import type { ActivityHost } from './threadActivityContext';

const PANEL_WIDTH = 400;

/** The header's button for the thread's activity, and the panel under it. */
export default function ActivityButton({ host, isVisible }: { host: ActivityHost; isVisible: boolean }) {
  const { t } = useTranslation('workspace');
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  // It hangs over the whole page: it goes with its thread.
  if (open && !isVisible) setOpen(false);
  const close = () => setOpen(false);
  const pin = (toHistory: boolean) => {
    const { threadId } = host;
    host.open('activity', { threadId }, null, 'right');
    close();
    focusWhenUsable(() => document.getElementById(toHistory
      ? sectionHeadingId(threadId, 'history')
      : panelDomId(`thread-${threadId}-`, `activity:${threadId}`)));
  };
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="icon-btn toolbar-btn activity-button"
        aria-label={t('threadActivity.title')}
        title={t('threadActivity.title')}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="history" size={16} />
      </button>
      <AnchoredPanel
        anchorRef={anchor}
        open={open && isVisible}
        onClose={close}
        label={t('threadActivity.title')}
        width={PANEL_WIDTH}
        className="activity-popover"
        bodyClassName="activity-popover-body"
        initialFocus={(body) => body.querySelector<HTMLElement>('.activity-toggle')}
      >
        <ActivityPanel host={host} isVisible={isVisible} variant="popover" onOpened={close} onPin={pin} />
      </AnchoredPanel>
    </>
  );
}
