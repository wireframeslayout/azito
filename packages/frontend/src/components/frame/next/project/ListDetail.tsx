import { useEffect, useRef, type ReactNode } from 'react';
import { useCloseOnBack } from '../../../../hooks/useCloseOnBack';
import { usePressedTarget } from '../../../../hooks/usePressedTarget';
import { EyebrowBack } from '../../../ui/EyebrowBack';
import { pickPress } from '../../../ui/PickList';
import { useContainerSize } from '../tabs/useContainerSize';

/** Under this width of the tab, the list and the chosen one take turns. */
const NARROW_PX = 640;

interface ListDetailProps {
  /** The key of the chosen row of the list. */
  selected: string | undefined;
  isVisible: boolean;
  backLabel: string;
  onBack: () => void;
  list: ReactNode;
  /** What is shown of the chosen one, or in its place while none is. */
  detail: ReactNode;
}

/** A list and what is chosen in it, side by side or, where narrow, one after the other. */
export default function ListDetail({ selected, isVisible, backLabel, onBack, list, detail }: ListDetailProps) {
  const root = useRef<HTMLDivElement>(null);
  const listPane = useRef<HTMLDivElement>(null);
  const detailPane = useRef<HTMLDivElement>(null);
  const pressed = usePressedTarget();
  const width = useContainerSize(root)?.width;
  const isNarrow = width !== undefined && width < NARROW_PX;
  const isListShown = !isNarrow || selected === undefined;
  const isDetailShown = !isNarrow || selected !== undefined;
  useCloseOnBack(isVisible && isNarrow && selected !== undefined, onBack);

  // The keyboard goes with the pane that takes the other's place, or with what is let go. Not on the first drawing.
  const last = useRef(selected);
  useEffect(() => {
    const before = last.current;
    last.current = selected;
    if (before === selected || !isVisible) return;
    if (selected !== undefined) {
      if (isNarrow) detailPane.current!.focus();
      return;
    }
    // Only where what had it went away with the chosen one.
    if (document.activeElement !== document.body && !detailPane.current!.contains(document.activeElement)) return;
    const rows = [...listPane.current!.querySelectorAll<HTMLElement>('[data-press]:not(:disabled)')];
    (rows.find((row) => row.dataset.press === pickPress(before!)) ?? rows[0] ?? listPane.current!).focus();
  }, [selected, isNarrow, isVisible]);

  return (
    <div ref={root} className={isNarrow ? 'list-detail is-narrow' : 'list-detail'} {...pressed}>
      <div ref={listPane} tabIndex={-1} className={isListShown ? 'list-detail-list' : 'list-detail-list is-away'} inert={!isListShown}>
        {list}
      </div>
      <div ref={detailPane} tabIndex={-1} className={isDetailShown ? 'list-detail-content' : 'list-detail-content is-away'} inert={!isDetailShown}>
        {isNarrow && selected !== undefined && <div><EyebrowBack label={backLabel} onBack={onBack} /></div>}
        {detail}
      </div>
    </div>
  );
}
