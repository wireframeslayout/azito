import { Notice } from '../ui';

/** Why the window was not made: it stays in the dialog until the next try, and is brought into view where the form scrolls. */
export default function AddWindowFailure({ reason }: { reason: string | null }) {
  if (reason === null) return null;
  return (
    <div ref={(element) => element?.scrollIntoView?.({ block: 'nearest' })} style={{ marginTop: 'var(--space-3)', overflowWrap: 'anywhere' }}>
      <Notice tone="danger" role="alert">{reason}</Notice>
    </div>
  );
}
