/**
 * A message that was sent and whose outcome is not known yet, kept per conversation across reloads: it goes out again under the same
 * ID (the hub accepts an ID once), so a lost answer never makes it run twice.
 */
export interface PendingSend {
  id: string;
  text: string;
}

const key = (sessionId: number) => `azito:chat-pending:${sessionId}`;

export function loadPendingSend(sessionId: number): PendingSend | null {
  try {
    const value = JSON.parse(localStorage.getItem(key(sessionId)) ?? 'null') as Partial<PendingSend> | null;
    return value && typeof value.id === 'string' && typeof value.text === 'string' ? value as PendingSend : null;
  } catch {
    return null;
  }
}

/** False when it could not be kept: then it must not be sent, since a reload would lose the ID. */
export function savePendingSend(sessionId: number, pending: PendingSend): boolean {
  try {
    localStorage.setItem(key(sessionId), JSON.stringify(pending));
    return true;
  } catch {
    return false;
  }
}

export function clearPendingSend(sessionId: number): void {
  localStorage.removeItem(key(sessionId));
}
