import { useCallback, useEffect, useLayoutEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../hooks/useIsMobile';
import { AnchoredPanel } from '../ui/AnchoredPanel';
import { Icon } from '../ui/Icon';
import SubagentList, { type SubagentListProps } from './SubagentList';
import './transcript.css';

const PANEL_WIDTH = 360;

interface SubagentMenuProps extends SubagentListProps {
  /** Given the button the panel hangs under, for what closes a subagent to come back to. */
  buttonRef: MutableRefObject<HTMLButtonElement | null>;
  /** Whether the panel was asked for. */
  asked: boolean;
  onAsk: (asked: boolean) => void;
  /** Set where another button stands for this one: none is drawn here. */
  anchorRef?: RefObject<HTMLButtonElement | null>;
}

/** The button's words; with no list read yet the number is not known. */
export function subagentsLabel(t: TFunction, count: number, failed: boolean): string {
  const label = count === 0 ? t('transcript:subagents.title') : t('transcript:subagents.button', { count });
  return failed ? t('transcript:subagents.buttonWithError', { label }) : label;
}

/** The button of a chat's heading that holds its subagents: a panel under it, or a sheet on a phone. Nothing where there are none. */
export default function SubagentMenu({ buttonRef, asked, onAsk, anchorRef, onSelect, ...list }: SubagentMenuProps) {
  const { t } = useTranslation('transcript');
  const mobile = useIsMobile();
  const button = useRef<HTMLButtonElement | null>(null);
  const anchor = anchorRef ?? button;
  const count = list.agents.length;
  const offered = count > 0 || list.error !== null;
  const open = offered && asked;

  const close = useCallback(() => {
    onAsk(false);
    anchor.current?.focus({ preventScroll: true });
  }, [anchor, onAsk]);

  // A list that emptied while open does not open by itself when it fills again.
  useEffect(() => { if (!offered) onAsk(false); }, [offered, onAsk]);
  useLayoutEffect(() => { if (anchorRef) buttonRef.current = anchorRef.current; });

  if (!offered) return null;
  return (
    <>
      {!anchorRef && <button
        ref={(element) => {
          button.current = element;
          buttonRef.current = element;
        }}
        type="button"
        className="icon-btn toolbar-text-btn subagent-button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={subagentsLabel(t, count, list.error !== null)}
        onClick={() => (open ? close() : onAsk(true))}
      >
        {list.error && <span className="subagent-button-warning"><Icon name="warning" size={14} /></span>}
        {mobile ? <><Icon name="transcript" size={16} />{count > 0 && <span>{count}</span>}</> : <span>{subagentsLabel(t, count, false)}</span>}
      </button>}
      <AnchoredPanel
        anchorRef={anchor}
        open={open}
        onClose={close}
        label={t('subagents.title')}
        width={PANEL_WIDTH}
        className="subagent-panel"
        bodyClassName="subagent-menu-body"
        initialFocus={(body) => {
          const find = (selector: string) => body.querySelector<HTMLElement>(selector);
          return find('input') ?? find('[aria-current="true"]') ?? find('.subagent-row') ?? find('button');
        }}
      >
        <SubagentList {...list} onSelect={(agentId) => { close(); onSelect(agentId); }} />
      </AnchoredPanel>
    </>
  );
}
