import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { callApiWithStatus } from '../../api/contractClient';

/** Whose pictures and files the entries below hold: a headless conversation, or the chat of a terminal window. */
export interface MediaScope {
  scope: 'session' | 'window';
  id: number;
}

export const MediaScopeContext = createContext<MediaScope | null>(null);

/** Why the bytes are not there: the hub's code, or `failed` for anything else. */
export type MediaFailure = 'media_gone' | 'agent_outdated' | 'agent_unreachable' | 'too_large' | 'failed';

const WORDED: ReadonlySet<string> = new Set<MediaFailure>(['media_gone', 'agent_outdated', 'agent_unreachable', 'too_large']);

class MediaError extends Error {
  constructor(readonly reason: MediaFailure) {
    super(reason);
  }
}

const failureOf = (code: string | undefined): MediaError => new MediaError(code && WORDED.has(code) ? code as MediaFailure : 'failed');

async function fetchMedia({ scope, id }: MediaScope, mediaId: string): Promise<Blob> {
  const input = { params: { id: String(id) }, query: { mediaId } };
  const issued = scope === 'session'
    ? await callApiWithStatus('GET /api/sessions/:id/media-url', input)
    : await callApiWithStatus('GET /api/windows/:id/media-url', input);
  const body = issued.body as { url?: string; error?: string };
  if (issued.status !== 200 || !body.url) throw failureOf(body.error);
  // Signed: the URL carries its own permission.
  const response = await fetch(body.url);
  if (!response.ok) throw failureOf((await response.json() as { error?: string }).error);
  return response.blob();
}

export type MediaLoad =
  | { status: 'loading' }
  | { status: 'ready'; url: string }
  | { status: 'error'; reason: MediaFailure };

/**
 * The bytes of one picture or file as a blob URL, read while `enabled`. `type` is what the blob is opened as; `retry`
 * reads again.
 */
export function useMedia(mediaId: string, type: string, enabled: boolean): { load: MediaLoad; retry: () => void } {
  const scope = useContext(MediaScopeContext);
  const [load, setLoad] = useState<MediaLoad>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const scopeName = scope?.scope;
  const scopeId = scope?.id;

  useEffect(() => {
    if (!enabled) return;
    if (scopeName === undefined || scopeId === undefined) {
      setLoad({ status: 'error', reason: 'failed' });
      return;
    }
    let active = true;
    let url: string | null = null;
    setLoad({ status: 'loading' });
    fetchMedia({ scope: scopeName, id: scopeId }, mediaId)
      .then((blob) => {
        if (!active) return;
        url = URL.createObjectURL(new Blob([blob], { type }));
        setLoad({ status: 'ready', url });
      })
      .catch((err: unknown) => {
        if (active) setLoad({ status: 'error', reason: err instanceof MediaError ? err.reason : 'failed' });
      });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [scopeName, scopeId, mediaId, type, enabled, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { load, retry };
}

/** Saves a blob URL under a name. */
export function saveUrl(url: string, name: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
}
