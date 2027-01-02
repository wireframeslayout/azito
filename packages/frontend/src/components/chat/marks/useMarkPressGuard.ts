import type { MouseEvent } from 'react';
import { usePressGuard, type PressGuard } from '../../../hooks/usePressGuard';

/**
 * One guard over the whole log for the buttons of its rows of marks. A row that comes while something is pressed saw no
 * press of its own, so the guard is on what stays as rows come and go. Clicks elsewhere are left to their own.
 */
export function useMarkPressGuard(): PressGuard['handlers'] {
  const { handlers } = usePressGuard(() => {});
  return {
    ...handlers,
    onClickCapture: (event: MouseEvent) => {
      if ((event.target as Element).closest('.conversation-mark')) handlers.onClickCapture(event);
    },
  };
}
