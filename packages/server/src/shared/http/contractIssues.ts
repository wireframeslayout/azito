import type { WebSocketDefinition } from '@azito/contract';

export interface Schema {
  safeParse(value: unknown): { success: boolean; data?: unknown; error?: { issues: { path: PropertyKey[]; code?: string }[] } };
}

/** The keys of `value` that the parsed copy lost: zod drops what a schema does not name. Array items share a path. */
function lostKeys(value: unknown, parsed: unknown, path: string[]): string[] {
  if (Array.isArray(value) && Array.isArray(parsed)) return value.flatMap((item, i) => lostKeys(item, parsed[i], [...path, '*']));
  if (!value || !parsed || typeof value !== 'object' || typeof parsed !== 'object') return [];
  const kept = parsed as Record<string, unknown>;
  return Object.entries(value).flatMap(([name, field]) =>
    (name in kept ? lostKeys(field, kept[name], [...path, name]) : [[...path, name].join('.')]));
}

/** Where `value` differs from `schema`. With `lost`, also the fields the schema does not name, each marked with it. */
export function issuesOfValue(schema: Schema, value: unknown, lost?: string): string[] {
  const result = schema.safeParse(value);
  if (!result.success) return result.error?.issues.map((i) => `${i.path.join('.')}: ${i.code}`) ?? [];
  if (!lost) return [];
  return [...new Set(lostKeys(value, result.data, []).map((path) => `${path}: ${lost}`))];
}

/** One JSON message of a WebSocket (or the data of one server-sent event) held against the contract. */
export function webSocketMessageIssues(definition: WebSocketDefinition, direction: 'clientMessage' | 'serverMessage', frame: string): string[] {
  const schema = definition[direction];
  if (!schema) return ['undeclared_direction'];
  let value: unknown;
  try {
    value = JSON.parse(frame);
  } catch {
    return ['not_json'];
  }
  return issuesOfValue(schema, value, 'undocumented');
}
