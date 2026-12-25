const STORAGE_KEY = 'azito_ui_token';
const TTL_MS = 60 * 24 * 60 * 60 * 1000;
const REFRESH_INTERVAL_MS = 60 * 60 * 1000;

interface StoredToken {
  token: string;
  expiresAt: number;
}

let migrated = false;

// Authorization ヘッダーに入れられるのは表示可能な ASCII（空白を除く）だけ。
// サーバー発行の hex トークンも、利用者が設定した `-` `_` 入りの値も通る。
const HEADER_SAFE_TOKEN = /^[\x21-\x7E]+$/;

export type TokenInputResult =
  | { ok: true; token: string }
  | { ok: false; reason: 'empty' | 'invalidChars' };

export function validateTokenInput(raw: string): TokenInputResult {
  const token = raw.trim();
  if (token === '') return { ok: false, reason: 'empty' };
  if (!HEADER_SAFE_TOKEN.test(token)) return { ok: false, reason: 'invalidChars' };
  return { ok: true, token };
}

// 保存形式の見分け: 新形式は JSON のオブジェクト、旧形式は生のトークン文字列。値の検証（parseStored）とは別。
function isEnvelope(raw: string): boolean {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null;
  } catch {
    return false;
  }
}

function parseStored(raw: string, now: number): StoredToken | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null) {
      const { token, expiresAt } = parsed as Record<string, unknown>;
      if (typeof token === 'string' && HEADER_SAFE_TOKEN.test(token) && typeof expiresAt === 'number' && expiresAt > now) {
        return { token, expiresAt };
      }
    }
  } catch {
    // corrupted — fall through to return null
  }
  return null;
}

function readStored(now: number): StoredToken | null {
  const raw = localStorage.getItem(STORAGE_KEY) ?? sessionStorage.getItem(STORAGE_KEY);
  if (raw === null) return null;
  const entry = parseStored(raw, now);
  if (entry === null) {
    localStorage.removeItem(STORAGE_KEY);
    sessionStorage.removeItem(STORAGE_KEY);
  }
  return entry;
}

function write(entry: StoredToken): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entry));
  } catch {
    // localStorage unavailable (quota / privacy mode): keep the token for this tab only
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(entry));
  }
}

function migrateFromSessionStorage(now: number): void {
  if (migrated) return;
  migrated = true;
  const legacy = sessionStorage.getItem(STORAGE_KEY);
  if (legacy === null || localStorage.getItem(STORAGE_KEY) !== null) return;
  // Only migrate old-format bare tokens; new-format JSON is never a migration candidate,
  // even when its value is invalid (readStored discards it).
  if (isEnvelope(legacy)) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ token: legacy, expiresAt: now + TTL_MS }));
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // localStorage unavailable — leave sessionStorage intact for this tab
  }
}

export function getUiToken(now: number = Date.now()): string {
  migrateFromSessionStorage(now);
  const stored = readStored(now);
  if (stored === null) return '';
  if (stored.expiresAt - TTL_MS + REFRESH_INTERVAL_MS < now) {
    write({ token: stored.token, expiresAt: now + TTL_MS });
  }
  return stored.token;
}

export function setUiToken(token: string): void {
  write({ token, expiresAt: Date.now() + TTL_MS });
  window.dispatchEvent(new Event('azito:token-changed'));
}

/** Why the hub threw the token away, carried on `azito:token-changed` so the token prompt can say it. */
export type TokenClearedDetail =
  | { refusedOperation: string }
  /** The device's registration was revoked, or its token re-issued. */
  | { deviceRevoked: true };

export function clearUiToken(reason?: TokenClearedDetail): void {
  localStorage.removeItem(STORAGE_KEY);
  sessionStorage.removeItem(STORAGE_KEY);
  window.dispatchEvent(new CustomEvent<TokenClearedDetail>('azito:token-changed', { detail: reason }));
}

/**
 * A task's own token (`azt.task.…`), pasted into the prompt by mistake. Only this one is thrown away when the hub asks for more
 * rights: a registered device's token stays, whatever it may not do.
 */
export function isTaskToken(token: string): boolean {
  return token.startsWith('azt.task.');
}

/** A registered device's own token (`azt.client.…`). */
export function isClientToken(token: string): boolean {
  return token.startsWith('azt.client.');
}

export function hasUiToken(): boolean {
  return getUiToken() !== '';
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) window.dispatchEvent(new Event('azito:token-changed'));
  });
}
