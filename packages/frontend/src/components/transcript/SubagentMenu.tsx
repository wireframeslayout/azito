import { useCallback, useEffect, useRef, useState, type CSSProperties, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useHotkey, useOverlayStack } from '../../hooks/useHotkeys';
import { useIsMobile } from '../../hooks/useIsMobile';
import { parseKeySpec } from '../../lib/hotkeys/keySpec';
import { shouldCloseOnKey } from '../modalEscape';
import { BottomSheet } from '../ui/BottomSheet';
import { Icon } from '../ui/Icon';
import { cycleFocus } from '../ui/overlayLogic';
import SubagentList, { type SubagentListProps } from './SubagentList';
import './transcript.css';

const PANEL_WIDTH = 360;
const EDGE = 8;

interface SubagentMenuProps extends SubagentListProps {
  buttonRef: Ref<HTMLButtonElement>;
}

/** Under the button, inside the window; narrower where the window is. */
function panelPlace(button: HTMLElement): CSSProperties {
  const rect = button.getBoundingClientRect();
  const width = Math.min(PANEL_WIDTH, window.innerWidth - EDGE * 2);
  const left = Math.max(EDGE, Math.min(rect.right - width, window.innerWidth - width - EDGE));
  const top = rect.bottom + 4;
  return { top, left, width, maxHeight: window.innerHeight - top - EDGE };
}

/** The button of a chat's heading that holds its subagents: a panel under it, or a sheet on a phone. Nothing where there are none. */
export default function SubagentMenu({ buttonRef, onSelect, ...list }: SubagentMenuProps) {
  const { t } = useTranslation('transcript');
  const mobile = useIsMobile();
  const [place, setPlace] = useState<CSSProperties | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const count = list.agents.length;
  const offered = count > 0 || list.error !== null;
  const open = offered && place !== null;
  const panelOpen = open && !mobile;
  const { id, isTop } = useOverlayStack(panelOpen, panel);

  const close = useCallback(() => {
    setPlace(null);
    button.current?.focus({ preventScroll: true });
  }, []);
  useHotkey({ action: 'local:overlay-close', spec: parseKeySpec('Escape'), scope: 'overlay', overlayId: id, handler: (event) => { if (shouldCloseOnKey(event)) close(); } }, panelOpen);

  // A list that emptied while open does not open by itself when it fills again.
  useEffect(() => { if (!offered) setPlace(null); }, [offered]);

  useEffect(() => {
    if (!open) return;
    const find = (selector: string) => content.current?.querySelector<HTMLElement>(selector);
    (find('input') ?? find('[aria-current="true"]') ?? find('.subagent-row') ?? find('button'))?.focus();
  }, [open]);

  useEffect(() => {
    if (!panelOpen || !isTop) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) close();
    };
    const trap = (event: KeyboardEvent) => { if (panel.current) cycleFocus(event, panel.current); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', trap);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', trap);
      window.removeEventListener('resize', close);
    };
  }, [panelOpen, isTop, close]);

  if (!offered) return null;
  // With no list read yet the number is not known.
  const label = count === 0 ? t('subagents.title') : t('subagents.button', { count });
  const body = (
    <div ref={content} className="subagent-menu-body">
      <SubagentList {...list} onSelect={(agentId) => { close(); onSelect(agentId); }} />
    </div>
  );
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
        onClick={(event) => (open ? close() : setPlace(panelPlace(event.currentTarget)))}
      >
        {list.error && <span className="subagent-button-warning"><Icon name="warning" size={14} /></span>}
        {mobile ? <><Icon name="transcript" size={16} />{count > 0 && <span>{count}</span>}</> : <span>{label}</span>}
      </button>
      {mobile
        ? <BottomSheet open={open} onClose={close} label={t('subagents.title')}>{body}</BottomSheet>
        : open && createPortal(
          <div ref={panel} className="subagent-panel floating-surface" role="dialog" aria-label={t('subagents.title')} style={place}>{body}</div>,
          document.getElementById('root') ?? document.body,
        )}
    </>
  );
}
