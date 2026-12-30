import { useEffect, useRef } from 'react';
import { addClosable, type Closable } from '../lib/closeOnBack';

/** Says that something is open that "back" may close. `close` returns false where it cannot be closed just now. */
export function useCloseOnBack(open: boolean, close: Closable['close']): void {
  const latest = useRef(close);
  latest.current = close;
  const self = useRef<Closable>({ close: () => latest.current() });
  useEffect(() => (open ? addClosable(self.current) : undefined), [open]);
}
