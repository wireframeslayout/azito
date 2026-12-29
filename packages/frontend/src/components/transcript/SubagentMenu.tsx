import { useCallback, useEffect, useRef, useState, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../hooks/useIsMobile';
import { AnchoredPanel } from '../ui/AnchoredPanel';
import { Icon } from '../ui/Icon';
import SubagentList, { type SubagentListProps } from './SubagentList';
import './transcript.css';

const PANEL_WIDTH = 360;

interface SubagentMenuProps extends SubagentListProps {
  buttonRef: Ref<HTMLButtonElement>;
}

/** The button of a chat's heading that holds its subagents: a panel under it, or a sheet on a phone. Nothing where there are none. */
export default function SubagentMenu({ buttonRef, onSelect, ...list }: SubagentMenuProps) {
  const { t } = useTranslation('transcript');
  const mobile = useIsMobile();
  const [asked, setAsked] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);
  const count = list.agents.length;
  const offered = count > 0 || list.error !== null;
  const open = offered && asked;

  const close = useCallback(() => {
    setAsked(false);
    button.current?.focus({ preventScroll: true });
  }, []);

  // A list that emptied while open does not open by itself when it fills again.
  useEffect(() => { if (!offered) setAsked(false); }, [offered]);

  if (!offered) return null;
  // With no list read yet the number is not known.
  const label = count === 0 ? t('subagents.title') : t('subagents.button', { count });
  return (
    <>
      <button
        ref={(element) => {
          button.current = element;
          if (typeof buttonRef === 'function') buttonRef(element);
          else if (buttonRef) buttonRef.current = element;
        }}
        type="button"
        className="icon-btn toolbar-text-btn subagent-button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={list.error ? t('subagents.buttonWithError', { label }) : label}
        onClick={() => (open ? close() : setAsked(true))}
      >
        {list.error && <span className="subagent-button-warning"><Icon name="warning" size={14} /></span>}
        {mobile ? <><Icon name="transcript" size={16} />{count > 0 && <span>{count}</span>}</> : <span>{label}</span>}
      </button>
      <AnchoredPanel
        anchorRef={button}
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
