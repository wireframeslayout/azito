import type { ApiError, ContractKey, JsonRouteKey, RouteBody, RouteParams, RouteQuery, RouteResponse, RouteResult } from '@azito/contract';
import { api, apiWithStatus } from './client';
import { pathProblem } from './routePath';

type Given<Name extends string, T> = [T] extends [never]
  ? object
  : object extends T ? { [K in Name]?: T } : { [K in Name]: T };

type PathInput<K extends ContractKey> = Given<'params', RouteParams<K>> & Given<'query', RouteQuery<K>>;
type CallInput<K extends ContractKey> = PathInput<K> & Given<'body', RouteBody<K>>;

type Args<Input> = object extends Input ? [input?: Input, init?: CallInit] : [input: Input, init?: CallInit];

/** What a call may pass on to `fetch` besides what the route says. */
type CallInit = Pick<RequestInit, 'signal'>;

/** The path of a route (without `/api`), each `:name` and `*` being any text. */
type PathShape<P extends string> =
  P extends `${infer Head}:${infer Rest}`
    ? `${Head}${string}${Rest extends `${string}/${infer Tail}` ? `/${PathShape<Tail>}` : ''}`
    : P extends `${infer Head}*` ? `${Head}${string}` : P;

/** A route with a required query value takes a path with a query only. */
type RoutePath<K extends ContractKey> = K extends `${string} /api${infer P}`
  ? (object extends RouteQuery<K> ? PathShape<P> : never) | ([RouteQuery<K>] extends [never] ? PathShape<P> : never) | `${PathShape<P>}?${string}`
  : never;

/** In development a path of another route is said out loud, and in a test it fails; what is sent is not changed. */
function checkPath(key: ContractKey, path: string): void {
  if (!import.meta.env.DEV) return;
  const problem = pathProblem(key, path);
  if (!problem) return;
  if (import.meta.env.MODE === 'test') throw new Error(problem);
  console.error(`[contract] ${problem}`);
}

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

/** The arguments of `api()` for a route at `url`: nothing but the URL for a bare GET. */
function toOptions(key: ContractKey, url: string, body: unknown, init?: CallInit): [string, RequestInit?] {
  const method = key.slice(0, key.indexOf(' '));
  if (method === 'GET') return init ? [url, init] : [url];
  return [url, { method, ...(body !== undefined && { body: JSON.stringify(body) }), ...init }];
}

function toRequest(key: ContractKey, input: RawInput = {}, init?: CallInit): [string, RequestInit?] {
  return toOptions(key, pathOf(key, input), input.body, init);
}

/**
 * The path (without `/api`) of a route that `callApi` cannot call, for `uploadFile` / `postFormWithProgress` (multipart)
 * and `fetchBlob` (files).
 */
export function contractPath<K extends ContractKey>(key: K, ...[input]: Args<PathInput<K>>): RoutePath<K> {
  return pathOf(key, (input ?? {}) as RawInput) as RoutePath<K>;
}

/**
 * `api()` typed by the contract: the same 401 / operator_required handling, and like it the error body is returned, not
 * thrown (hence `error`).
 */
export function callApi<K extends JsonRouteKey>(key: K, ...[input, init]: Args<CallInput<K>>): Promise<RouteResponse<K> & Partial<ApiError>> {
  return api(...toRequest(key, input as RawInput | undefined, init));
}

/** `apiWithStatus()` typed by the contract, for a caller that acts on the status: `status` narrows `body`. */
export function callApiWithStatus<K extends JsonRouteKey>(key: K, ...[input, init]: Args<CallInput<K>>): Promise<RouteResult<K> & { servedAt?: number }> {
  return apiWithStatus(...toRequest(key, input as RawInput | undefined, init)) as Promise<RouteResult<K> & { servedAt?: number }>;
}

type BodyArgs<K extends ContractKey> = Args<Given<'body', RouteBody<K>>>;

/**
 * `callApi` with the path as the caller writes it, for one that `callApi` would spell differently (a `URLSearchParams`
 * query, a segment that is not percent-encoded) or that is built elsewhere. The types come from `key`.
 */
export function callApiAt<K extends JsonRouteKey>(
  key: K, path: RoutePath<K>, ...[input, init]: BodyArgs<K>
): Promise<RouteResponse<K> & Partial<ApiError>> {
  checkPath(key, path);
  return api(...toOptions(key, path, (input as RawInput | undefined)?.body, init));
}

export function callApiWithStatusAt<K extends JsonRouteKey>(key: K, path: RoutePath<K>, ...[input, init]: BodyArgs<K>): Promise<RouteResult<K>> {
  checkPath(key, path);
  return apiWithStatus(...toOptions(key, path, (input as RawInput | undefined)?.body, init)) as Promise<RouteResult<K>>;
}

/** `contractPath` for a path the caller writes itself (see `callApiAt`): the path, checked against the route. */
export function contractPathAt<K extends ContractKey>(key: K, path: RoutePath<K>): RoutePath<K> {
  checkPath(key, path);
  return path;
}
