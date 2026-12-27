/** Less than this is a browser's own bars coming and going, not a keyboard. */
export const KEYBOARD_HEIGHT_THRESHOLD = 150;

/**
 * With less than this left (a phone on its side), an app made to fit would be a strip with nothing in it: it keeps its height, and
 * the browser moves the page to where one writes.
 */
const LEAST_APP_HEIGHT = 200;

export interface ViewportReading {
  /** The page's own height (`100dvh`). A keyboard does not change it; `innerHeight` it does, once iOS has moved the page up. */
  pageHeight: number;
  visualHeight: number;
  /** Pinching makes the visual viewport smaller as a keyboard does; the scale tells them apart. */
  scale: number;
}

/** The height left above an on-screen keyboard, or null while there is none. */
export function heightAboveKeyboard({ pageHeight, visualHeight, scale }: ViewportReading): number | null {
  const visible = visualHeight * scale;
  return pageHeight - visible >= KEYBOARD_HEIGHT_THRESHOLD ? Math.round(visible) : null;
}

let current: number | null = null;
const listeners = new Set<() => void>();

export const isKeyboardOpen = (): boolean => current !== null;

export function subscribeToKeyboard(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * Keeps the app as tall as what can be seen (`--app-height`, read by `#root`), so that what is laid out at its bottom sits on the
 * keyboard. A browser leaves the page's height alone when the keyboard opens and iOS moves the whole page up instead.
 * Called once, for as long as the page lives; the returned function undoes it.
 */
export function followSoftKeyboard(): () => void {
  const viewport = window.visualViewport;
  if (!viewport) return () => {};
  const page = document.documentElement;

  const apply = () => {
    const height = heightAboveKeyboard({ pageHeight: page.getBoundingClientRect().height, visualHeight: viewport.height, scale: viewport.scale });
    const fits = height !== null && height >= LEAST_APP_HEIGHT;
    if (height !== current) {
      current = height;
      if (fits) page.style.setProperty('--app-height', `${height}px`);
      else page.style.removeProperty('--app-height');
      page.toggleAttribute('data-keyboard-open', height !== null);
      for (const listener of listeners) listener();
      // Once the smaller layout is in place.
      if (fits) {
        requestAnimationFrame(() => {
          // The keyboard moves in steps: only the last one counts.
          if (current !== height) return;
          revealField();
          // The field may have been what kept the page moved up.
          movePageBack(height, viewport.scale);
        });
      }
    }
    if (fits) movePageBack(height, viewport.scale);
  };

  viewport.addEventListener('resize', apply);
  viewport.addEventListener('scroll', apply);
  // Some browsers only tell the window when the keyboard closes.
  window.addEventListener('resize', apply);
  apply();
  return () => {
    viewport.removeEventListener('resize', apply);
    viewport.removeEventListener('scroll', apply);
    window.removeEventListener('resize', apply);
    current = null;
    page.style.removeProperty('--app-height');
    page.removeAttribute('data-keyboard-open');
  };
}

/**
 * A field in the lower half of a scrolling form is cut off when the app gets shorter: the browser brought it into view for the height
 * there was before. A terminal and an editor keep their own cursor in view.
 */
function revealField(): void {
  const field = document.activeElement;
  if (field?.matches('input, textarea, select') && !field.closest('.xterm')) field.scrollIntoView({ block: 'nearest' });
}

/** Undoes iOS's move of the page, unless the field being written in (in a dialog, say) would then be behind the keyboard. */
function movePageBack(visibleHeight: number, scale: number): void {
  if (window.scrollY === 0 || scale > 1) return;
  const field = document.activeElement;
  if (field && field !== document.body && field.getBoundingClientRect().bottom + window.scrollY > visibleHeight) return;
  window.scrollTo(0, 0);
}
