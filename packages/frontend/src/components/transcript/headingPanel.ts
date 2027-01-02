import type { ReactNode, RefObject } from 'react';

/** A button of a conversation's heading with a panel under it, which a menu can hold where there is no room for the button. */
export interface HeadingPanel {
  /** The button and its panel; with `anchor`, no button of its own: the panel hangs under that one. */
  render: (anchor?: RefObject<HTMLButtonElement | null>) => ReactNode;
  /** Whether its panel is open, and what closes it: one whose button's place is taken down cannot stay. */
  open: boolean;
  close: () => void;
  /** Its row in that menu; null while there is nothing to offer. */
  row: { label: string; count: number; alert: boolean; open: () => void } | null;
}
