export type InputModality = 'keyboard' | 'mouse' | 'touch' | 'pen';

let last: InputModality = 'mouse';

if (typeof document !== 'undefined') {
  document.addEventListener('keydown', () => { last = 'keyboard'; }, true);
  document.addEventListener('pointerdown', (event) => { last = event.pointerType === 'touch' || event.pointerType === 'pen' ? event.pointerType : 'mouse'; }, true);
  // A touch with no pointer events (older WebViews) still counts as one.
  document.addEventListener('touchstart', () => { last = 'touch'; }, { capture: true, passive: true });
}

/** What the user operated the page with last. Unlike `(pointer: coarse)`, it tells a key press from a tap on a device that has both. */
export function lastInputModality(): InputModality {
  return last;
}
