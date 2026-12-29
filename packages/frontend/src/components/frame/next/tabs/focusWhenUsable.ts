/**
 * Focuses an element as soon as it can take the focus. Behind a confirmation that is closing, the page stays inert for
 * a few commits yet, and no fixed delay says when that ends.
 */
export function focusWhenUsable(find: () => HTMLElement | null | undefined, frames = 30): void {
  const element = find();
  if (element && !element.closest('[inert]')) element.focus();
  else if (frames > 0) requestAnimationFrame(() => focusWhenUsable(find, frames - 1));
}
