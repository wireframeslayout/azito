import { wordConversationHeld } from '../lib/conversationHeld';
import i18n from 'i18next';
import { isFromRolledBackHub, isHeld, passWrite, refusedAfterSending, whenHubRecovered } from './hubVersion';
import { getUiToken, clearUiToken, isTaskToken, isClientToken } from './token';
import { isOutOfReach, refusedKey } from './readScope';
import { isOperatorRequiredError, reportIfOperatorRequired, ClientRefusedError, dispatchClientRefused } from './operatorRequired';

/**
 * What a refusal for lack of rights does. A task token is not what this screen should hold, so it goes back to the token prompt.
 * A registered device keeps its token: its scope simply does not cover the operation, which is said when the person asked for a change
 * (reads that fail show in the view that asked).
 */
function throwIfRefused(status: number, body: unknown, method = 'GET'): void {
  if (!isOperatorRequiredError(status, body)) return;
  if (!isTaskToken(getUiToken())) {
    if (method !== 'GET') dispatchClientRefused();
    throw new ClientRefusedError(i18n.t(`common:${refusedKey()}`));
  }
  reportIfOperatorRequired(status, body);
  // Cleared, so the caller never treats this 403 body as a success value.
  clearUiToken({ refusedOperation: body.operation });
  throw new Error('OperatorRequired');
}

/** A `read` device sends nothing outside its scope (see readScope.ts); a change it asked for is said like the hub's refusal. */
function assertWithinReach(path: string, method = 'GET'): void {
  if (!isOutOfReach(method, path)) return;
  if (method !== 'GET') dispatchClientRefused();
  throw new ClientRefusedError(i18n.t(`common:${refusedKey()}`));
}

const readHealth = (): Promise<Response> => fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(10_000) });

const isRead = (method: string): boolean => method === 'GET' || method === 'HEAD';

/** The reads waiting for a rolled-back hub to come back, so that a screen that polls does not pile them up. */
const waitingReads = new Map<string, Promise<unknown>>();

/** A read that a rolled-back hub cannot answer: sent once more when the hub is back. A save is never sent again. */
function readAfterRecovery<T>(key: string, signal: AbortSignal | null | undefined, again: () => Promise<T>): Promise<T> {
  if (signal) return whenHubRecovered(signal).then(again);
  let waiting = waitingReads.get(key) as Promise<T> | undefined;
  if (!waiting) {
    waiting = whenHubRecovered().then(() => { waitingReads.delete(key); return again(); });
    waitingReads.set(key, waiting);
  }
  return waiting;
}

/** A 401: the token is dropped and the token prompt comes back, saying so when it was a device's. */
function signOut(): void {
  clearUiToken(isClientToken(getUiToken()) ? { deviceRevoked: true } : undefined);
}

/** A GET with a token other than the one kept here, to ask the hub about it: a refusal leaves the kept one alone. */
export function fetchWithToken(path: string, token: string): Promise<Response> {
  return fetch(`/api${path}`, { headers: { Authorization: `Bearer ${token}` } });
}

export async function api<T = unknown>(
  path: string,
  options?: RequestInit,
): Promise<T> {
  assertWithinReach(path, options?.method);
  const method = options?.method ?? 'GET';
  const later = () => readAfterRecovery(`api ${path}`, options?.signal, () => api<T>(path, options));
  if (isHeld(path)) {
    if (isRead(method)) return later();
    await passWrite(path);
  }
  const token = getUiToken();
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (options?.body) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`/api${path}`, {
    ...options,
    headers,
  });
  if (res.status === 401) {
    signOut();
    throw new Error('Unauthorized');
  }
  if (await isFromRolledBackHub(path, res, readHealth)) {
    if (isRead(method)) return later();
    throw refusedAfterSending(path);
  }
  const body = await res.json();
  throwIfRefused(res.status, body, options?.method);
  return wordConversationHeld(body);
}

/**
 * api() と同じ呼び出し規約だが、レスポンスの HTTP ステータスも返す。
 * 呼び出し元が「404（見つからない）」と「その他のエラー（一時的な 500 等）」を区別したい場合に使う。
 * api() の既存挙動（ステータス無視で body を返す）は変更しない。
 */
/** When the hub answered, by the hub's clock (the response's `Date`, to the second); undefined if it does not say. */
function servedAtOf(res: Response): number | undefined {
  const time = Date.parse(res.headers?.get('date') ?? '');
  return Number.isNaN(time) ? undefined : time;
}

export async function apiWithStatus<T = unknown>(
  path: string,
  options?: RequestInit,
): Promise<{ status: number; body: T; servedAt?: number }> {
  assertWithinReach(path, options?.method);
  const method = options?.method ?? 'GET';
  const later = () => readAfterRecovery(`apiWithStatus ${path}`, options?.signal, () => apiWithStatus<T>(path, options));
  if (isHeld(path)) {
    if (isRead(method)) return later();
    await passWrite(path);
  }
  const token = getUiToken();
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (options?.body) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`/api${path}`, {
    ...options,
    headers,
  });
  if (res.status === 401) {
    signOut();
    throw new Error('Unauthorized');
  }
  if (await isFromRolledBackHub(path, res, readHealth)) {
    if (isRead(method)) return later();
    throw refusedAfterSending(path);
  }
  const body = (await res.json()) as T;
  throwIfRefused(res.status, body, options?.method);
  return { status: res.status, body: wordConversationHeld(body), servedAt: servedAtOf(res) };
}

export async function fetchBlob(path: string): Promise<Blob> {
  assertWithinReach(path);
  const token = getUiToken();
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`/api${path}`, { headers });
  if (res.status === 401) {
    signOut();
    throw new Error('Unauthorized');
  }
  if (res.status === 403) {
    // Body may or may not be JSON-parseable; clone so a failed parse never
    // consumes the stream the `!res.ok` branch below still needs.
    try {
      reportIfOperatorRequired(res.status, await res.clone().json());
    } catch {
      // Not a JSON body — not an operator_required response, nothing to report.
    }
  }
  if (!res.ok) {
    throw new Error(`Failed to fetch file: ${res.status}`);
  }
  return res.blob();
}

export async function uploadFile<T = unknown>(
  path: string,
  file: File,
): Promise<T> {
  assertWithinReach(path, 'POST');
  if (isHeld(path)) await passWrite(path);
  const token = getUiToken();
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(`/api${path}`, {
    method: 'POST',
    body: form,
    headers,
  });
  if (res.status === 401) {
    signOut();
    throw new Error('Unauthorized');
  }
  const body = await res.json();
  throwIfRefused(res.status, body, 'POST');
  return body;
}

/**
 * POSTs a multipart form and reports how much of it has gone, which `fetch` cannot do. Same handling of a missing or
 * task-shaped token as `apiWithStatus`. Aborting `signal` cuts the request (the hub then discards what it received).
 */
export function postFormWithProgress<T>(
  path: string,
  form: FormData,
  { onProgress, signal }: { onProgress: (fraction: number) => void; signal: AbortSignal },
): Promise<{ status: number; body: T }> {
  try {
    assertWithinReach(path, 'POST');
  } catch (err) {
    return Promise.reject(err);
  }
  if (isHeld(path)) return passWrite(path).then(() => postFormWithProgress<T>(path, form, { onProgress, signal }));
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    const settle = (finish: () => void) => { signal.removeEventListener('abort', abort); finish(); };
    request.open('POST', `/api${path}`);
    const token = getUiToken();
    if (token) request.setRequestHeader('Authorization', `Bearer ${token}`);
    request.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(event.loaded / event.total); };
    request.onabort = () => settle(() => reject(new DOMException('Aborted', 'AbortError')));
    request.onerror = () => settle(() => reject(new TypeError('Network request failed')));
    request.onload = () => settle(() => {
      if (request.status === 401) {
        signOut();
        reject(new Error('Unauthorized'));
        return;
      }
      let body: T;
      try { body = JSON.parse(request.responseText) as T; } catch { reject(new Error(`HTTP ${request.status}`)); return; }
      try {
        throwIfRefused(request.status, body, 'POST');
      } catch (err) {
        reject(err);
        return;
      }
      resolve({ status: request.status, body });
    });
    if (signal.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
    signal.addEventListener('abort', abort);
    request.send(form);
  });
}
