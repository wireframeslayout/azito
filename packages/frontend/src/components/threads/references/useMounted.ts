import { useEffect, useRef, type RefObject } from 'react';

/** False once the component has gone: a reply that comes late must not act for it. */
export function useMounted(): RefObject<boolean> {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  return mounted;
}
