import { useEffect, useRef } from 'react';
import { Notice } from '../ui';

/** Why the window was not made: it stays in the dialog until the next try, and is brought into view where the form scrolls. */
export default function AddWindowFailure({ reason }: { reason: string | null }) {
  const box = useRef<HTMLDivElement>(null);
  // Once when it is told: drawn again while the form is being filled in, the view stays where the person is.
  useEffect(() => { box.current?.scrollIntoView?.({ block: 'nearest' }); }, [reason]);
  if (reason === null) return null;
  return (
    <div ref={box} style={{ marginTop: 'var(--space-3)', overflowWrap: 'anywhere' }}>
      <Notice tone="danger" role="alert">{reason}</Notice>
    </div>
  );
}
