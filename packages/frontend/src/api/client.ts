import { getUiToken, clearUiToken } from './token';
import { isOperatorRequiredError, reportIfOperatorRequired } from './operatorRequired';

export async function api<T = unknown>(
  path: string,
  options?: RequestInit,
): Promise<T> {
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
    clearUiToken();
    throw new Error('Unauthorized');
  }
  const body = await res.json();
  if (isOperatorRequiredError(res.status, body)) {
    reportIfOperatorRequired(res.status, body);
    // The stored token is task-shaped, not the operator's `AZITO_UI_TOKEN`
    // (see operatorRequired.ts) — clear it and drop back to TokenGate, same
    // as the 401 branch above, so the caller never treats this 403 body as
    // a success value.
    clearUiToken({ refusedOperation: body.operation });
    throw new Error('OperatorRequired');
  }
  return body;
}

/**
 * api() と同じ呼び出し規約だが、レスポンスの HTTP ステータスも返す。
 * 呼び出し元が「404（見つからない）」と「その他のエラー（一時的な 500 等）」を区別したい場合に使う。
 * api() の既存挙動（ステータス無視で body を返す）は変更しない。
 */
export async function apiWithStatus<T = unknown>(
  path: string,
  options?: RequestInit,
): Promise<{ status: number; body: T }> {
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
    clearUiToken();
    throw new Error('Unauthorized');
  }
  const body = (await res.json()) as T;
  if (isOperatorRequiredError(res.status, body)) {
    reportIfOperatorRequired(res.status, body);
    clearUiToken({ refusedOperation: body.operation });
    throw new Error('OperatorRequired');
  }
  return { status: res.status, body };
}

export async function fetchBlob(path: string): Promise<Blob> {
  const token = getUiToken();
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`/api${path}`, { headers });
  if (res.status === 401) {
    clearUiToken();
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
    clearUiToken();
    throw new Error('Unauthorized');
  }
  const body = await res.json();
  if (isOperatorRequiredError(res.status, body)) {
    reportIfOperatorRequired(res.status, body);
    clearUiToken({ refusedOperation: body.operation });
    throw new Error('OperatorRequired');
  }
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
        clearUiToken();
        reject(new Error('Unauthorized'));
        return;
      }
      let body: T;
      try { body = JSON.parse(request.responseText) as T; } catch { reject(new Error(`HTTP ${request.status}`)); return; }
      if (isOperatorRequiredError(request.status, body)) {
        reportIfOperatorRequired(request.status, body);
        clearUiToken({ refusedOperation: body.operation });
        reject(new Error('OperatorRequired'));
        return;
      }
      resolve({ status: request.status, body });
    });
    if (signal.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
    signal.addEventListener('abort', abort);
    request.send(form);
  });
}
