// "Allow for this conversation". Claude proposes what that would mean (`permission_suggestions`); only the part that lasts
// no longer than the session is taken, and what was granted is remembered here, since claude forgets it when its process
// ends. A later request is allowed by itself only when all it proposes was granted before.

export type PermissionUpdate = Record<string, unknown>;

interface Rule {
  toolName?: string;
  ruleContent?: string;
}

/**
 * What granting a request for the conversation applies: its allow rules and folders. A request that proposes only a mode
 * (a file edit: "allow edits") applies that. A mode proposed beside rules would allow far more than was asked, so it is left
 * out. Nothing is ever written to a settings file: every destination becomes `session`.
 */
export function sessionUpdates(suggestions: PermissionUpdate[]): PermissionUpdate[] {
  const narrow = suggestions.filter((s) => (s.type === 'addRules' && s.behavior === 'allow') || s.type === 'addDirectories');
  const chosen = narrow.length > 0 ? narrow : suggestions.filter((s) => s.type === 'setMode' && s.mode === 'acceptEdits');
  return chosen.map((update) => ({ ...update, destination: 'session' }));
}

/** Each single thing the updates allow, as a string to compare. */
export function grantsOf(updates: PermissionUpdate[]): string[] {
  return updates.flatMap((update) => {
    if (update.type === 'addRules') return (update.rules as Rule[]).map((r) => `rule:${r.toolName}:${r.ruleContent ?? ''}`);
    if (update.type === 'addDirectories') return (update.directories as string[]).map((dir) => `dir:${dir}`);
    return [`mode:${String(update.mode)}`];
  });
}

export function isGranted(granted: ReadonlySet<string>, updates: PermissionUpdate[]): boolean {
  const wanted = grantsOf(updates);
  return wanted.length > 0 && wanted.every((grant) => granted.has(grant));
}
