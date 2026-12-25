import type { ApiError, JsonRouteKey, RouteResponse } from '@azito/contract';
import i18n from '../../../i18n';
import { callApiWithStatus } from '../../../api/contractClient';
import type { PageRef, WikiScope } from './wikiTypes';

/** A refusal or a failed request, with the text a person reads. */
export class WikiApiError extends Error {
  constructor(message: string, readonly code: string | null) {
    super(message);
    this.name = 'WikiApiError';
  }
}

/** Refusals whose detail (from the hub, in English) is needed to act. */
const WITH_DETAIL = new Set(['hidden_characters', 'secret_detected', 'invalid_input', 'wiki_git_locked', 'wiki_unavailable', 'unsafe_path']);

function refusal(body: Partial<ApiError>, status: number): WikiApiError {
  const code = body.code ?? null;
  const key = `wiki:error.${code}`;
  if (code && i18n.exists(key)) {
    const text = i18n.t(key);
    return new WikiApiError(WITH_DETAIL.has(code) && body.error ? `${text} (${body.error})` : text, code);
  }
  return new WikiApiError(body.error ?? i18n.t('wiki:error.status', { status }), code);
}

/** The success body of a call; anything else is thrown as a `WikiApiError`. */
export async function wikiCall<K extends JsonRouteKey>(...args: Parameters<typeof callApiWithStatus<K>>): Promise<RouteResponse<K>> {
  const result = await callApiWithStatus<K>(...args) as unknown as { status: number; body: unknown };
  if (result.status >= 200 && result.status < 300) return result.body as RouteResponse<K>;
  throw refusal(result.body as Partial<ApiError>, result.status);
}

export const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export const scopeQuery = (scope: WikiScope): { projectId?: string } =>
  (scope.type === 'project' ? { projectId: String(scope.projectId) } : {});

export const pageInput = (ref: PageRef): { params: { pageId: string }; query: { projectId?: string } } =>
  ({ params: { pageId: ref.pageId }, query: scopeQuery(ref.scope) });
