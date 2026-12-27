import { formatWindowId } from '@azito/shared';

interface WindowIdChipProps {
  id: number;
  /** What the number is of; "Window ID" unless the caller names it. */
  title?: string;
}

export function WindowIdChip({ id, title = 'Window ID' }: WindowIdChipProps) {
  return (
    <span title={title} style={{
      fontSize: 'var(--font-2xs)', color: 'var(--text-dim)', background: 'var(--bg-2, var(--bg))',
      borderRadius: 'var(--radius-sm)', padding: '1px 5px', flexShrink: 0, fontVariantNumeric: 'tabular-nums',
    }}>{formatWindowId(id)}</span>
  );
}
