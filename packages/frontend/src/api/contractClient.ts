import type { ApiError, ContractKey, RouteBody, RouteParams, RouteQuery, RouteResponse } from '@azito/contract';
import { api, apiWithStatus } from './client';

type Given<Name extends string, T> = [T] extends [never]
  ? object
  : object extends T ? { [K in Name]?: T } : { [K in Name]: T };

type CallInput<K extends ContractKey> =
  Given<'params', RouteParams<K>> & Given<'query', RouteQuery<K>> & Given<'body', RouteBody<K>>;

type CallArgs<K extends ContractKey> = object extends CallInput<K> ? [input?: CallInput<K>] : [input: CallInput<K>];

interface RawInput {
  params?: Record<string, string>;
  query?: Record<string, string | undefined>;
  body?: unknown;
}

/** The arguments of `api()` for a route: its path (without `/api`) and, for anything but a bare GET, its options. */
function toRequest(key: ContractKey, input: RawInput = {}): [string, RequestInit?] {
  const [method, template] = key.split(' ');
  const path = template.slice('/api'.length).replace(/:(\w+)/g, (_, name: string) => encodeURIComponent(input.params![name]));
  const query = Object.entries(input.query ?? {})
    .flatMap(([name, value]) => (value === undefined ? [] : [`${name}=${encodeURIComponent(value)}`]))
    .join('&');
  const url = query ? `${path}?${query}` : path;
  if (method === 'GET') return [url];
  return [url, { method, ...(input.body !== undefined && { body: JSON.stringify(input.body) }) }];
}

/**
 * `api()` typed by the contract: the same 401 / operator_required handling, and like it the error body is returned, not
 * thrown (hence `error`).
 */
export function callApi<K extends ContractKey>(key: K, ...[input]: CallArgs<K>): Promise<RouteResponse<K> & Partial<ApiError>> {
  return api(...toRequest(key, input as RawInput | undefined));
}

/** `apiWithStatus()` typed by the contract, for a caller that acts on the status. */
export function callApiWithStatus<K extends ContractKey>(
  key: K,
  ...[input]: CallArgs<K>
): Promise<{ status: number; body: RouteResponse<K> }> {
  return apiWithStatus(...toRequest(key, input as RawInput | undefined));
}
