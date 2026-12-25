/**
 * True while the input method owns the key, e.g. the Enter that fixes a Japanese conversion. Safari ends the
 * composition before that keydown, so `isComposing` is false there and only `keyCode` 229 tells.
 */
export function isImeKey(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}
