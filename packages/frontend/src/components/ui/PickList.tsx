import type { ReactNode } from 'react';
import { useHeldStill } from '../../hooks/useHeldStill';
import { useKeptPlaces } from '../../hooks/useKeptPlaces';
import { pressValue, usePressGuard } from '../../hooks/usePressGuard';
import { OWN_GUARD } from '../../hooks/usePressedTarget';
import { lastInputModality } from '../../lib/inputModality';
import { Chip } from './Chip';
import { ListRow, ListRowGroup } from './ListRow';

export interface PickRow {
  key: string;
  title: ReactNode;
  description?: ReactNode;
  chips?: ReactNode;
}

interface PickListProps {
  rows: PickRow[];
  selected: string | undefined;
  onPick: (key: string) => void;
  /** Said of a row that left the data while the list was held. */
  goneLabel: string;
}

export const pickPress = (key: string): string => pressValue('pick', key);

/**
 * A list to choose one of. Nothing moves while it is pointed at or pressed, and a click is taken only for the row the
 * press began on.
 */
export function PickList({ rows, selected, onPick, goneLabel }: PickListProps) {
  const { still, handlers: hold } = useHeldStill();
  // What was pressed is what is meant: choosing changes nothing on the hub.
  const guard = usePressGuard((_key, pressedKey) => {
    if (pressedKey !== undefined && rows.some((row) => row.key === pressedKey)) onPick(pressedKey);
  });
  const [group] = useKeptPlaces([{ id: 'rows', rows: rows.map((row) => ({ ...row, gone: false })) }], still, 'rows');

  return (
    <div {...{ [OWN_GUARD]: true }} {...hold}
      // Only a keyboard holds the list by its focus: after a click the focus stays on a row, and would hold it for good.
      onFocus={() => { if (lastInputModality() === 'keyboard') hold.onFocus(); }}
      onPointerDownCapture={(event) => { hold.onPointerDownCapture(); guard.handlers.onPointerDownCapture(event); }}
      onPointerCancelCapture={guard.handlers.onPointerCancelCapture} onKeyDownCapture={guard.handlers.onKeyDownCapture}
      onClickCapture={guard.handlers.onClickCapture}
    >
      <ListRowGroup>
        {group.rows.map((row) => (
          <ListRow
            key={row.key}
            size="sm"
            title={row.title}
            description={row.description}
            chips={row.gone ? <Chip>{goneLabel}</Chip> : row.chips}
            selected={row.key === selected}
            disabled={row.gone}
            onClick={() => onPick(row.key)}
            buttonProps={{ 'data-press': pickPress(row.key), 'aria-current': row.key === selected || undefined }}
          />
        ))}
      </ListRowGroup>
    </div>
  );
}
