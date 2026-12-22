export function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('input, textarea, select, [role="textbox"], [contenteditable]:not([contenteditable="false"]), .xterm');
}

const SPACE_ACTIVATED = [
  'button', 'summary', 'select', 'input', 'video', 'audio', 'a[role="button"]',
  ...['button', 'tab', 'checkbox', 'radio', 'switch', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'treeitem', 'combobox'].map(role => `[role="${role}"]`),
].join(', ');

/** Whether Space on this element (or the control around it) operates it, so a Space shortcut must stay out of the way. */
export function isSpaceActivatable(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest(SPACE_ACTIVATED);
}
