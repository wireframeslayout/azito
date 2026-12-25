import type { ReactNode } from 'react';
import { Chip, type ChipTone } from '../../ui';

const TOKEN: Record<Exclude<ChipTone, 'default'>, string> = { red: 'danger', orange: 'warning', green: 'success', accent: 'accent', purple: 'purple' };

/**
 * A status chip of the wiki. The status colors are fixed, so on a light theme their own text is too faint: mixed with the
 * theme's text color they stay readable on light and dark surfaces.
 */
export function Mark({ tone, children }: { tone: Exclude<ChipTone, 'default'>; children: ReactNode }) {
  return <Chip tone={tone} style={{ color: `color-mix(in srgb, var(--${TOKEN[tone]}) 55%, var(--surface-fg))` }}>{children}</Chip>;
}
