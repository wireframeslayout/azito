/** The window part of a stored 'session:window' target. */
export function windowNameFromTarget(tmuxTarget: string): string | undefined {
  const idx = tmuxTarget.indexOf(':');
  if (idx < 0) return undefined;
  return tmuxTarget.slice(idx + 1);
}
