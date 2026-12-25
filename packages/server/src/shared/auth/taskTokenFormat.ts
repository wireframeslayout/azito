// ─── AZITO_TASK_TOKEN wire format ───
//
// `azt.task.<taskId>.<secret>` — secret is `crypto.randomBytes(32).hex`
// (64 lowercase hex chars, design v3 §2). The DB only ever stores
// sha256(secret); the plaintext token is returned once at issuance
// (SqliteTaskTokenRepository.issue) and never persisted.

import { createCapabilityTokenFormat } from './capabilityTokenFormat';

const taskTokenFormat = createCapabilityTokenFormat('task');

export interface ParsedTaskToken {
  taskId: number;
  secret: string;
}

/**
 * Parses a `Bearer azt.task.<taskId>.<secret>` Authorization header. Returns
 * null for any other shape (including a UI token) — including a
 * syntactically-matching but semantically invalid taskId (non-safe-integer,
 * zero, or negative), so a malformed token always fails closed as 401
 * rather than reaching the DB layer with a value it can't bind.
 */
export function parseTaskTokenHeader(authHeader: string | undefined): ParsedTaskToken | null {
  const parsed = taskTokenFormat.parseHeader(authHeader);
  return parsed ? { taskId: parsed.subjectId, secret: parsed.secret } : null;
}

export function formatTaskToken(taskId: number, secret: string): string {
  return taskTokenFormat.format(taskId, secret);
}
