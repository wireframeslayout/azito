import type { ApiError, ContractKey, JsonRouteKey, RouteBody, RouteParams, RouteQuery, RouteResponse, RouteResult } from '@azito/contract';
import { api, apiWithStatus } from './client';

type Given<Name extends string, T> = [T] extends [never]
  ? object
  : object extends T ? { [K in Name]?: T } : { [K in Name]: T };

type PathInput<K extends ContractKey> = Given<'params', RouteParams<K>> & Given<'query', RouteQuery<K>>;
type CallInput<K extends ContractKey> = PathInput<K> & Given<'body', RouteBody<K>>;

type Args<Input> = object extends Input ? [input?: Input] : [input: Input];

interface RawInput {
  params?: Record<string, string>;
  query?: Record<string, string | undefined>;
  body?: unknown;
}

/** `:name` takes one segment; `*` takes the rest of the path, whose slashes stay. */
function fillPath(template: string, params: Record<string, string> = {}): string {
  return template.replace(/:(\w+)|\*/g, (_, name: string | undefined) =>
    (name ? encodeURIComponent(params[name]) : params['*'].split('/').map(encodeURIComponent).join('/')));
}

function pathOf(key: ContractKey, input: RawInput): string {
  const path = fillPath(key.slice(key.indexOf(' ') + 1).slice('/api'.length), input.params);
  const query = Object.entries(input.query ?? {})
    .flatMap(([name, value]) => (value === undefined ? [] : [`${name}=${encodeURIComponent(value)}`]))
    .join('&');
  return query ? `${path}?${query}` : path;
}

/** The arguments of `api()` for a route: its path and, for anything but a bare GET, its options. */
function toRequest(key: ContractKey, input: RawInput = {}): [string, RequestInit?] {
  const url = pathOf(key, input);
  const method = key.slice(0, key.indexOf(' '));
  if (method === 'GET') return [url];
  return [url, { method, ...(input.body !== undefined && { body: JSON.stringify(input.body) }) }];
}

/**
 * The path (without `/api`) of a route that `callApi` cannot call, for `uploadFile` / `postFormWithProgress` (multipart)
 * and `fetchBlob` (files).
 */
export function contractPath<K extends ContractKey>(key: K, ...[input]: Args<PathInput<K>>): string {
  return pathOf(key, (input ?? {}) as RawInput);
}

/**
 * `api()` typed by the contract: the same 401 / operator_required handling, and like it the error body is returned, not
 * thrown (hence `error`).
 */
export function callApi<K extends JsonRouteKey>(key: K, ...[input]: Args<CallInput<K>>): Promise<RouteResponse<K> & Partial<ApiError>> {
  return api(...toRequest(key, input as RawInput | undefined));
}

/** `apiWithStatus()` typed by the contract, for a caller that acts on the status: `status` narrows `body`. */
export function callApiWithStatus<K extends JsonRouteKey>(key: K, ...[input]: Args<CallInput<K>>): Promise<RouteResult<K>> {
  return apiWithStatus(...toRequest(key, input as RawInput | undefined)) as Promise<RouteResult<K>>;
}
