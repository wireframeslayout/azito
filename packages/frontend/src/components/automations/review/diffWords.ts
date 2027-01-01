import type { TFunction } from 'i18next';

/** The fields of what is compared that have a name of their own, and those of their values that do. */
const FIELDS = [
  'id', 'label', 'kind', 'after', 'when', 'skill', 'question', 'choices', 'workflow', 'profiles', 'writes', 'confirm', 'conversation',
  'onFail', 'maxRetries', 'verify', 'harness', 'model', 'effort', 'permissionMode', 'extraArgsCount', 'name', 'layer', 'provider', 'url',
  'owner', 'repoName', 'tokenSummary', 'workingDirectory', 'branch', 'type', 'host', 'agentPort', 'sshHost', 'isolationIntent',
  'distributeCode', 'distributionRepositoryId', 'serverName', 'baseBranch', 'targetBranch', 'workBranch', 'taskSkipPr', 'skipPr',
  'continues', 'repository', 'selfReviewMaxAttempts', 'files',
] as const;
const VALUES = {
  permissionMode: ['bypassPermissions', 'default'],
  layer: ['builtin', 'user', 'global', 'project'],
  kind: ['agent', 'evaluate', 'threads'],
  conversation: ['run', 'new'],
  verify: ['push'],
} as const;

/** A field as a person reads it; one that has no words here is left as it is written. */
export function fieldName(t: TFunction<'automations'>, key: string): string {
  const known = FIELDS.find((field) => field === key);
  return known ? t(`field.${known}`) : key;
}

export function valueName(t: TFunction<'automations'>, key: string, value: unknown): string {
  if (typeof value === 'boolean') return t(value ? 'value.yes' : 'value.no');
  if (key === 'permissionMode') {
    const mode = VALUES.permissionMode.find((known) => known === value);
    if (mode) return t(`review.mode.${mode}`);
  }
  for (const group of ['layer', 'kind', 'conversation', 'verify'] as const) {
    const known = key === group ? (VALUES[group] as readonly string[]).find((candidate) => candidate === value) : undefined;
    if (known) return t(`value.${group}.${known}` as 'value.yes');
  }
  return String(value);
}

/** One `name: value` line each, in one order, so that the same value reads the same. */
export function wordedLines(t: TFunction<'automations'>, value: unknown, path: string[] = []): string[] {
  if (value === null || value === undefined) return [];
  if (typeof value !== 'object') {
    // The entries of a list are told by their place; the name of the list is that of the field.
    const field = [...path].reverse().find((part) => !/^\d+$/.test(part)) ?? '';
    const name = path.map((part) => (/^\d+$/.test(part) ? String(Number(part) + 1) : fieldName(t, part))).join(' / ');
    return [`${name}: ${valueName(t, field, value)}`];
  }
  return Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).flatMap(([key, item]) => wordedLines(t, item, [...path, key]));
}
