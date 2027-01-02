import { useRef, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { AnchoredPanel } from '../../ui/AnchoredPanel';
import { Icon } from '../../ui/Icon';
import MessagesPanel, { type MessagesPanelProps } from './MessagesPanel';
import './messages.css';

const PANEL_WIDTH = 360;

interface MessagesButtonProps extends Omit<MessagesPanelProps, 'onClose'> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Set where another button stands for this one: none is drawn here. */
  anchorRef?: RefObject<HTMLButtonElement | null>;
}

export const messageCount = (overview: MessagesButtonProps['overview']): number => overview.peers.reduce((sum, peer) => sum + peer.count, 0);

/** The count of a conversation's messages in its heading, with the list under it. */
export default function MessagesButton({ open, onOpenChange, toggle, anchorRef, ...panel }: MessagesButtonProps) {
  const { t } = useTranslation('chat');
  const button = useRef<HTMLButtonElement>(null);
  const anchor = anchorRef ?? button;
  const count = messageCount(panel.overview);
  const close = () => onOpenChange(false);
  return (
    <>
      {!anchorRef && <button
        ref={button}
        type="button"
        className="icon-btn toolbar-text-btn messages-button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('messaging.button', { count })}
        title={t('messaging.title')}
        onClick={() => onOpenChange(!open)}
      >
        <Icon name="link" size={14} />
        <span>{count}</span>
      </button>}
      <AnchoredPanel
        anchorRef={anchor}
        open={open}
        onClose={close}
        label={t('messaging.title')}
        width={PANEL_WIDTH}
        className="messages-panel"
        bodyClassName="messages-panel-body"
        initialFocus={(body) => body.querySelector<HTMLElement>('.messages-peer') ?? body.querySelector<HTMLElement>('input, button')}
      >
        <MessagesPanel
          {...panel}
          onClose={close}
          toggle={{
            ...toggle,
            onChange: (next) => {
              // The confirmation is not stacked on the panel, and gives the focus back to the button.
              if (next) {
                close();
                anchor.current?.focus({ preventScroll: true });
              }
              toggle.onChange(next);
            },
          }}
        />
      </AnchoredPanel>
    </>
  );
}
