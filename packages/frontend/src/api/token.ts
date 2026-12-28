const STORAGE_KEY = 'azito_ui_token';
const TTL_MS = 60 * 24 * 60 * 60 * 1000;
const REFRESH_INTERVAL_MS = 60 * 60 * 1000;
// A number, not null: a tab or a hub of an earlier version reads it as a valid entry, where null would be thrown away as broken
// and sign the device out. It is also far enough ahead that the refresh below never pulls it back.
export const NEVER_EXPIRES = Number.MAX_SAFE_INTEGER;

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

/**
 * False when neither storage takes it; what was stored then stays. Whichever takes it, the other's older entry goes, so that a
 * previous token (localStorage is read first) never comes back in place of this one.
 */
function write(entry: StoredToken): boolean {
  const value = JSON.stringify(entry);
  // localStorage unavailable (quota / privacy mode): the token is kept for this tab only.
  for (const [target, other] of [[localStorage, sessionStorage], [sessionStorage, localStorage]]) {
    try {
      target.setItem(STORAGE_KEY, value);
    } catch {
      continue;
    }
    other.removeItem(STORAGE_KEY);
    return true;
  }
  return false;
}

/**
 * Where an entry without an expiry goes: localStorage or nowhere, since sessionStorage is gone with the tab. False when it is
 * refused; what was stored then stays, in either place.
 */
function writeLasting(entry: StoredToken): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entry));
  } catch {
    return false;
  }
  sessionStorage.removeItem(STORAGE_KEY);
  return true;
}

/**
 * Changes the expiry of the token already kept. When localStorage refuses it, the entry there stays as it is: the other tabs
 * read it, and removing it would sign them out.
 */
function rewrite(entry: StoredToken): boolean {
  if (localStorage.getItem(STORAGE_KEY) === null) return write(entry);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entry));
    return true;
  } catch {
    // The token stays valid until the expiry it has.
    return false;
  }
}

/**
 * Whether a token could be kept here at all, or with `lasting` beyond this tab: asked before something is done that only makes
 * sense if it can.
 */
export function canStoreToken({ lasting = false }: { lasting?: boolean } = {}): boolean {
  const probe = `${STORAGE_KEY}_probe`;
  return (lasting ? [localStorage] : [localStorage, sessionStorage]).some((storage) => {
    try {
      storage.setItem(probe, probe);
    } catch {
      return false;
    }
    storage.removeItem(probe);
    return true;
  });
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
    rewrite({ token: stored.token, expiresAt: now + TTL_MS });
  }
  return stored.token;
}

/**
 * False when the token could not be saved: nothing has changed then. Only a registered device's token can be kept without an
 * expiry; asking that for another one saves nothing either.
 */
export function setUiToken(token: string, { neverExpires = false }: { neverExpires?: boolean } = {}): boolean {
  if (neverExpires && !isClientToken(token)) return false;
  const saved = neverExpires ? writeLasting({ token, expiresAt: NEVER_EXPIRES }) : write({ token, expiresAt: Date.now() + TTL_MS });
  if (!saved) return false;
  window.dispatchEvent(new Event('azito:token-changed'));
  return true;
}

export function isTokenNeverExpiring(): boolean {
  return readStored(Date.now())?.expiresAt === NEVER_EXPIRES;
}

// The browser's `storage` event only reports other tabs, so a switch made in this one is told to the subscribers directly.
const expiryListeners = new Set<() => void>();

/** For `useSyncExternalStore` over `isTokenNeverExpiring`. Returns the unsubscribe. */
export function subscribeTokenExpiry(onChange: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) onChange();
  };
  expiryListeners.add(onChange);
  window.addEventListener('storage', onStorage);
  return () => {
    expiryListeners.delete(onChange);
    window.removeEventListener('storage', onStorage);
  };
}

/**
 * Switches this device between no expiry and the usual 60 days. The sign-in stays the same, so nothing is announced. False
 * when no device token is kept or the change could not be saved: what was stored then stays.
 */
export function setDeviceTokenExpiry(neverExpires: boolean): boolean {
  const stored = readStored(Date.now());
  if (stored === null || !isClientToken(stored.token)) return false;
  const saved = neverExpires
    ? writeLasting({ token: stored.token, expiresAt: NEVER_EXPIRES })
    : rewrite({ token: stored.token, expiresAt: Date.now() + TTL_MS });
  if (!saved) return false;
  expiryListeners.forEach((listener) => listener());
  return true;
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

/** The token a stored value holds, whatever its expiry. */
function tokenIn(raw: string | null): string | null {
  if (raw === null || !isEnvelope(raw)) return raw;
  const { token } = JSON.parse(raw) as { token?: unknown };
  return typeof token === 'string' ? token : null;
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== STORAGE_KEY) return;
    const token = tokenIn(e.newValue);
    // Only the expiry was moved: the same sign-in.
    if (token === tokenIn(e.oldValue)) return;
    // Removed: the token prompt takes the app's place. Another token: who this is, what may be asked for and every open
    // connection belong to the old one, so the app is loaded again.
    if (token === null) window.dispatchEvent(new Event('azito:token-changed'));
    else window.location.reload();
  });
}
