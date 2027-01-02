/** How many things wait for the person: an orange pill. Nothing waiting draws none. */
export function CountPill({ count, label, className }: {
  count: number;
  /** What the number counts, in words, where nothing around it says so. */
  label?: string;
  className?: string;
}) {
  if (count === 0) return null;
  return (
    <span className={className ? `count-pill ${className}` : 'count-pill'} title={label}>
      {label === undefined ? count : <><span aria-hidden="true">{count}</span><span className="sr-only">{label}</span></>}
    </span>
  );
}
