export interface KeyHint {
  keys: string;
  label: string;
}

/** The keys that work here, in one line. */
export function KeyHints({ items, label }: { items: KeyHint[]; label: string }) {
  return (
    <ul className="key-hints" aria-label={label}>
      {items.map((item) => (
        <li key={item.keys}><kbd>{item.keys}</kbd>{item.label}</li>
      ))}
    </ul>
  );
}
