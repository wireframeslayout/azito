import type { KeyboardEvent, MouseEvent } from 'react';
import { isImeKey } from '../../lib/ime';

interface Props {
  rows: string[][];
  rowOffset: number;
  columns: number;
  disabled: boolean;
  onSelect: (row: number, column: number) => void;
  onChange: (row: number, column: number, value: string) => void;
  /** Right click, the menu key or Shift+F10 on a cell. */
  onCellMenu: (event: MouseEvent<HTMLInputElement>, row: number, column: number) => void;
}

const NUMERIC = /^\s*-?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?%?\s*$/;

export function DataGrid({ rows, rowOffset, columns, disabled, onSelect, onChange, onCellMenu }: Props) {
  const move = (event: KeyboardEvent<HTMLInputElement>, row: number, column: number) => {
    if (isImeKey(event.nativeEvent)) return;
    const rowDelta = event.key === 'ArrowDown' || event.key === 'Enter' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    const columnDelta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!rowDelta && !columnDelta) return;
    if (columnDelta && event.currentTarget.selectionStart !== event.currentTarget.selectionEnd) return;
    if (event.key === 'ArrowLeft' && event.currentTarget.selectionStart !== 0) return;
    if (event.key === 'ArrowRight' && event.currentTarget.selectionStart !== event.currentTarget.value.length) return;
    const target = event.currentTarget.closest('table')?.querySelector<HTMLInputElement>(`input[data-row="${row + rowDelta}"][data-column="${column + columnDelta}"]`);
    if (target) { event.preventDefault(); target.focus(); }
  };
  return <table className="csv-grid" role="grid"><tbody>{rows.map((row, index) => {
    const rowNumber = rowOffset + index;
    return <tr key={rowNumber} aria-rowindex={rowNumber + 1}>
      <th scope="row">{rowNumber + 1}</th>
      {Array.from({ length: columns }, (_, col) => <td key={col} aria-colindex={col + 1}>
        <input data-row={rowNumber} data-column={col} className={NUMERIC.test(row[col] || '') ? 'is-number' : undefined}
          aria-label={`${rowNumber + 1}, ${col + 1}`} value={row[col] || ''} readOnly={disabled} spellCheck={false}
          onFocus={() => onSelect(rowNumber, col)} onKeyDown={(event) => move(event, rowNumber, col)}
          onContextMenu={(event) => onCellMenu(event, rowNumber, col)} onChange={(event) => onChange(rowNumber, col, event.target.value)} />
      </td>)}
    </tr>;
  })}</tbody></table>;
}
