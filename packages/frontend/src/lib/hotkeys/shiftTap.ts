export interface ShiftTap {
  down(e: KeyboardEvent, now: number): void;
  /** Whether this keyup ends a tap: Shift alone, pressed and released, with nothing in between. */
  up(e: KeyboardEvent, now: number, maxHoldMs: number): boolean;
  cancel(): void;
}

/** Tells a tap of Shift from Shift held for something else (a capital letter, Shift+Tab, Shift+click). */
export function createShiftTap(): ShiftTap {
  let pressedAt: number | null = null;
  return {
    down(e, now) {
      if (e.key === 'Shift' && e.repeat) return;
      const alone = e.key === 'Shift' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing && e.keyCode !== 229;
      pressedAt = alone ? now : null;
    },
    up(e, now, maxHoldMs) {
      if (e.key !== 'Shift') return false;
      const tapped = pressedAt !== null && now - pressedAt <= maxHoldMs && !e.isComposing;
      pressedAt = null;
      return tapped;
    },
    cancel() { pressedAt = null; },
  };
}
