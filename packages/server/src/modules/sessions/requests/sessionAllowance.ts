import { sessionUpdates, type PermissionUpdate } from './permissionGrants';

export type SessionAllowanceItem =
  | { type: 'rule'; tool: string; content: string | null }
  | { type: 'directory'; path: string }
  /** File edits (and the file commands the harness counts as edits) in the conversation's folders. */
  | { type: 'accept_edits' };

function itemsOf(update: PermissionUpdate): SessionAllowanceItem[] | null {
  if (update.type === 'setMode') return [{ type: 'accept_edits' }];
  if (update.type === 'addDirectories') {
    const directories = update.directories;
    if (!Array.isArray(directories) || !directories.every((dir): dir is string => typeof dir === 'string')) return null;
    return directories.map((path) => ({ type: 'directory', path }));
  }
  const rules = update.rules;
  if (!Array.isArray(rules)) return null;
  const items: SessionAllowanceItem[] = [];
  for (const rule of rules as { toolName?: unknown; ruleContent?: unknown }[]) {
    if (typeof rule?.toolName !== 'string' || (rule.ruleContent !== undefined && typeof rule.ruleContent !== 'string')) return null;
    items.push({ type: 'rule', tool: rule.toolName, content: rule.ruleContent ?? null });
  }
  return items;
}

/**
 * What allowing this request for the conversation would apply, for the person to read before choosing it. It is made from the very
 * updates that are applied. Null when there is nothing to apply or any part of it cannot be named: then it is not offered.
 */
export function sessionAllowance(suggestions: PermissionUpdate[]): SessionAllowanceItem[] | null {
  const all = sessionUpdates(suggestions).map(itemsOf);
  if (!all.every((items): items is SessionAllowanceItem[] => items !== null)) return null;
  const items = all.flat();
  return items.length > 0 ? items : null;
}
