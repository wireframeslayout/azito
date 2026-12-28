import { beforeEach, describe, expect, it, vi } from 'vitest';

class FakeStorage {
  private store = new Map<string, string>();
  getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
}

const KEY = 'azito_ui_token';
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const TTL_MS = 60 * DAY_MS;

let local: FakeStorage;
let session: FakeStorage;

function storedExpiresAt(): number {
  return (JSON.parse(local.getItem(KEY)!) as { expiresAt: number }).expiresAt;
}

describe('ui token storage', () => {
  beforeEach(() => {
    vi.resetModules();
    local = new FakeStorage();
    session = new FakeStorage();
    (globalThis as unknown as { localStorage: Storage }).localStorage = local as unknown as Storage;
    (globalThis as unknown as { sessionStorage: Storage }).sessionStorage = session as unknown as Storage;
    (globalThis as unknown as { window: EventTarget }).window = new EventTarget();
  });

  it('setUiToken で保存したトークンを getUiToken で読み出せる', async () => {
    const { setUiToken, getUiToken } = await import('./token');
    setUiToken('tok');
    expect(getUiToken()).toBe('tok');
  });

  it('60 日経過後は空文字を返し、保存も消す', async () => {
    const { setUiToken, getUiToken } = await import('./token');
    setUiToken('tok');
    expect(getUiToken(Date.now() + TTL_MS + DAY_MS)).toBe('');
    expect(local.getItem(KEY)).toBeNull();
  });

  it('1 時間以上経過した読み出しで期限が延長される', async () => {
    const { setUiToken, getUiToken } = await import('./token');
    setUiToken('tok');
    const before = storedExpiresAt();
    const later = Date.now() + 2 * HOUR_MS;
    expect(getUiToken(later)).toBe('tok');
    expect(storedExpiresAt()).toBe(later + TTL_MS);
    expect(storedExpiresAt()).toBeGreaterThan(before);
  });

  it('1 時間未満では期限を延長しない', async () => {
    const { setUiToken, getUiToken } = await import('./token');
    setUiToken('tok');
    const before = storedExpiresAt();
    expect(getUiToken(Date.now() + 10 * 60 * 1000)).toBe('tok');
    expect(storedExpiresAt()).toBe(before);
  });

  it('sessionStorage の旧トークンを localStorage へ移行する', async () => {
    session.setItem(KEY, 'legacy');
    const { getUiToken } = await import('./token');
    expect(getUiToken()).toBe('legacy');
    expect(session.getItem(KEY)).toBeNull();
    expect(local.getItem(KEY)).not.toBeNull();
  });

  it('localStorage に既にある場合は sessionStorage から移行しない', async () => {
    const { setUiToken } = await import('./token');
    setUiToken('current');
    vi.resetModules();
    session.setItem(KEY, 'legacy');
    const { getUiToken } = await import('./token');
    expect(getUiToken()).toBe('current');
    expect(session.getItem(KEY)).toBe('legacy');
  });

  it('壊れた JSON は消して空文字を返す', async () => {
    local.setItem(KEY, '{not json');
    const { getUiToken } = await import('./token');
    expect(getUiToken()).toBe('');
    expect(local.getItem(KEY)).toBeNull();
  });

  it('expiresAt が数値でない場合は消して空文字を返す', async () => {
    local.setItem(KEY, JSON.stringify({ token: 'tok', expiresAt: 'soon' }));
    const { getUiToken } = await import('./token');
    expect(getUiToken()).toBe('');
    expect(local.getItem(KEY)).toBeNull();
  });

  it('localStorage が使えない環境で再読み込みしてもトークンが消えない', async () => {
    const throwingLocal = new FakeStorage();
    const origSet = throwingLocal.setItem.bind(throwingLocal);
    throwingLocal.setItem = (_key: string, _value: string) => {
      throw new DOMException('QuotaExceededError');
    };
    (globalThis as unknown as { localStorage: Storage }).localStorage = throwingLocal as unknown as Storage;
    const { setUiToken } = await import('./token');
    setUiToken('tok');
    expect(session.getItem(KEY)).not.toBeNull();

    vi.resetModules();
    const freshThrowingLocal = new FakeStorage();
    freshThrowingLocal.setItem = () => { throw new DOMException('QuotaExceededError'); };
    (globalThis as unknown as { localStorage: Storage }).localStorage = freshThrowingLocal as unknown as Storage;
    (globalThis as unknown as { window: EventTarget }).window = new EventTarget();
    const { getUiToken: getUiToken2 } = await import('./token');
    expect(getUiToken2()).toBe('tok');
    expect(session.getItem(KEY)).not.toBeNull();
  });

  it('clearUiToken は localStorage と sessionStorage の両方を消す', async () => {
    const { setUiToken, clearUiToken, hasUiToken } = await import('./token');
    setUiToken('tok');
    session.setItem(KEY, 'legacy');
    clearUiToken();
    expect(local.getItem(KEY)).toBeNull();
    expect(session.getItem(KEY)).toBeNull();
    expect(hasUiToken()).toBe(false);
  });

  it('非 ASCII を含む保存値は null 扱いで、両方のストレージから消える', async () => {
    const { getUiToken } = await import('./token');
    const bad = JSON.stringify({ token: 'tok\uFF11', expiresAt: Date.now() + TTL_MS });
    local.setItem(KEY, bad);
    session.setItem(KEY, bad);
    expect(getUiToken()).toBe('');
    expect(local.getItem(KEY)).toBeNull();
    expect(session.getItem(KEY)).toBeNull();
  });

  it.each([
    ['改行を含む', 'tok\nx'],
    ['全角数字', 'tok\uFF11'],
    ['全角文字', '\u3042\u3044'],
  ])('sessionStorage だけにある壊れた新形式（%s）は移行されず、両方から消える', async (_label, token) => {
    const { getUiToken } = await import('./token');
    session.setItem(KEY, JSON.stringify({ token, expiresAt: Date.now() + TTL_MS }));
    expect(getUiToken()).toBe('');
    expect(local.getItem(KEY)).toBeNull();
    expect(session.getItem(KEY)).toBeNull();
  });

  describe('期限なし', () => {
    const DEVICE = 'azt.client.1.x';

    it('指定しなければ 60 日', async () => {
      const { setUiToken, isTokenNeverExpiring } = await import('./token');
      setUiToken(DEVICE);
      expect(isTokenNeverExpiring()).toBe(false);
      expect(storedExpiresAt()).toBeLessThanOrEqual(Date.now() + TTL_MS);
    });

    it('60 日を大きく過ぎても残り、更新処理で縮まない', async () => {
      const { setUiToken, getUiToken, NEVER_EXPIRES } = await import('./token');
      expect(setUiToken(DEVICE, { neverExpires: true })).toBe(true);
      expect(getUiToken(Date.now() + 100 * TTL_MS)).toBe(DEVICE);
      expect(storedExpiresAt()).toBe(NEVER_EXPIRES);
    });

    it('切り替えて戻せる。イベントは出さない', async () => {
      const { setUiToken, getUiToken, setDeviceTokenExpiry, isTokenNeverExpiring } = await import('./token');
      setUiToken(DEVICE);
      const changed = vi.fn();
      window.addEventListener('azito:token-changed', changed);
      expect(setDeviceTokenExpiry(true)).toBe(true);
      expect(isTokenNeverExpiring()).toBe(true);
      expect(setDeviceTokenExpiry(false)).toBe(true);
      expect(isTokenNeverExpiring()).toBe(false);
      expect(getUiToken(Date.now() + TTL_MS + DAY_MS)).toBe('');
      expect(changed).not.toHaveBeenCalled();
    });

    it('保存できなければ失敗を返し、元の保存を残す', async () => {
      const { setUiToken, setDeviceTokenExpiry } = await import('./token');
      setUiToken(DEVICE);
      const before = local.getItem(KEY);
      local.setItem = () => { throw new DOMException('QuotaExceededError'); };
      expect(setDeviceTokenExpiry(true)).toBe(false);
      expect(local.getItem(KEY)).toBe(before);
      expect(session.getItem(KEY)).toBeNull();
    });

    it('localStorage に書けなければ期限なしにせず、sessionStorage の保存を残す', async () => {
      local.setItem = () => { throw new DOMException('QuotaExceededError'); };
      const { setUiToken, getUiToken, setDeviceTokenExpiry, canStoreToken } = await import('./token');
      expect(canStoreToken()).toBe(true);
      expect(canStoreToken({ lasting: true })).toBe(false);
      expect(setUiToken(DEVICE)).toBe(true);
      const before = session.getItem(KEY);
      expect(setUiToken('azt.client.2.y', { neverExpires: true })).toBe(false);
      expect(setDeviceTokenExpiry(true)).toBe(false);
      expect(session.getItem(KEY)).toBe(before);
      expect(getUiToken()).toBe(DEVICE);
    });

    it('localStorage に書けたら sessionStorage の古い値を消す', async () => {
      const { setUiToken, setDeviceTokenExpiry, NEVER_EXPIRES } = await import('./token');
      session.setItem(KEY, JSON.stringify({ token: DEVICE, expiresAt: Date.now() + TTL_MS }));
      expect(setDeviceTokenExpiry(true)).toBe(true);
      expect(storedExpiresAt()).toBe(NEVER_EXPIRES);
      expect(session.getItem(KEY)).toBeNull();
      session.setItem(KEY, 'old');
      expect(setUiToken(DEVICE, { neverExpires: true })).toBe(true);
      expect(session.getItem(KEY)).toBeNull();
    });

    it('UI トークンには設定できない', async () => {
      const { setUiToken, getUiToken, setDeviceTokenExpiry, isTokenNeverExpiring } = await import('./token');
      expect(setUiToken('ui', { neverExpires: true })).toBe(false);
      expect(getUiToken()).toBe('');
      setUiToken('ui');
      expect(setDeviceTokenExpiry(true)).toBe(false);
      expect(isTokenNeverExpiring()).toBe(false);
    });
  });

  describe('validateTokenInput', () => {
    it('前後の空白を除いて受け入れる', async () => {
      const { validateTokenInput } = await import('./token');
      expect(validateTokenInput('  abc123  ')).toEqual({ ok: true, token: 'abc123' });
    });

    it('hex と - _ を含む値を受け入れる', async () => {
      const { validateTokenInput } = await import('./token');
      expect(validateTokenInput('0123abcdef').ok).toBe(true);
      expect(validateTokenInput('my-token_1').ok).toBe(true);
    });

    it('空・空白のみは empty', async () => {
      const { validateTokenInput } = await import('./token');
      expect(validateTokenInput('   ')).toEqual({ ok: false, reason: 'empty' });
    });

    it('全角文字・途中の空白は invalidChars', async () => {
      const { validateTokenInput } = await import('./token');
      expect(validateTokenInput('abc\uFF11')).toEqual({ ok: false, reason: 'invalidChars' });
      expect(validateTokenInput('ab cd')).toEqual({ ok: false, reason: 'invalidChars' });
    });
  });
});
