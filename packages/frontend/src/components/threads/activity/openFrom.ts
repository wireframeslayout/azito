import { focusWhenUsable } from '../../frame/next/tabs/focusWhenUsable';

/** Opens from the activity, and takes the keyboard to what was opened: the row it was on may be gone. */
export function openFrom(onOpened: () => void, open: () => void, panelId?: string): void {
  onOpened();
  open();
  // After what closed has given the focus back.
  if (panelId) requestAnimationFrame(() => focusWhenUsable(() => document.getElementById(panelId)));
}
