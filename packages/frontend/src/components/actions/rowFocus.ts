// Which row the keyboard is on, by its key. No React.

/** The row `step` from `current` among the rows in the order shown; the ends stay. */
export function moveRow(order: string[], current: string, step: 1 | -1): string {
  return order[order.indexOf(current) + step] ?? current;
}

/**
 * The row to be on after the rows changed: the same one, else the first after it that is still there, else the last before it.
 * The first row where there was none.
 */
export function keepRow(before: string[], order: string[], current: string | null): string | null {
  if (current !== null && order.includes(current)) return current;
  const at = current === null ? -1 : before.indexOf(current);
  if (at >= 0) {
    const shown = new Set(order);
    const near = before.slice(at + 1).find((key) => shown.has(key)) ?? before.slice(0, at).reverse().find((key) => shown.has(key));
    if (near !== undefined) return near;
  }
  return order[0] ?? null;
}
