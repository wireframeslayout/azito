import { useEffect, useState, type FocusEvent, type PointerEvent } from 'react';

/**
 * Whether the list is being worked on: a mouse over it, the keyboard in it, or something being pressed (a finger does not hover,
 * and what is under it must still be there when it is lifted).
 */
export function useHeldStill() {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pressed, setPressed] = useState(false);

  useEffect(() => {
    if (!pressed) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // After the click that follows the lifting.
    const release = () => { timer = setTimeout(() => setPressed(false), 0); };
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    };
  }, [pressed]);

  return {
    still: hovered || focused || pressed,
    handlers: {
      onPointerEnter: (event: PointerEvent) => { if (event.pointerType === 'mouse') setHovered(true); },
      onPointerLeave: () => setHovered(false),
      onPointerDownCapture: () => setPressed(true),
      onFocus: () => setFocused(true),
      onBlur: (event: FocusEvent) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); },
    },
  };
}
