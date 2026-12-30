import { useEffect, useRef } from 'react';
import { focusWhenUsable } from '../tabs/focusWhenUsable';
import { navButtonId } from './MobileNav';

/** The last tab was closed and the list came in its place: the keyboard, which was on what is gone, goes to the menu. */
export function useFocusWhenListed(tabCount: number | null, listed: boolean): void {
  const had = useRef(tabCount);
  const emptied = useRef(false);

  useEffect(() => {
    if (had.current !== null && had.current > 0 && tabCount === 0) emptied.current = true;
    had.current = tabCount;
    if (!emptied.current || !listed) return;
    emptied.current = false;
    focusWhenUsable(() => document.getElementById(navButtonId('threads')));
  }, [tabCount, listed]);
}
