import type { z } from 'zod';
import type { ApiError, InvalidRequest } from './common';
import type { contract } from './index';

export type ContractKey = keyof typeof contract;

type Definition<K extends ContractKey> = (typeof contract)[K];

type Part<K extends ContractKey, P extends 'params' | 'query' | 'body'> =
  Definition<K> extends Record<P, infer S extends z.ZodType> ? z.input<S> : never;

export type RouteParams<K extends ContractKey> = Part<K, 'params'>;
export type RouteQuery<K extends ContractKey> = Part<K, 'query'>;
export type RouteBody<K extends ContractKey> = Part<K, 'body'>;

/** The body of a success: never for a route that answers a file, a string or nothing. */
export type RouteResponse<K extends ContractKey> =
  Definition<K> extends { response: infer S extends z.ZodType } ? z.input<S> : never;

/** The routes `callApi` can call: a JSON body out (or none), a JSON answer back. */
export type JsonRouteKey = {
  [K in ContractKey]: Definition<K> extends { bodyType: string } | { responseType: 'binary' | 'text' | 'event-stream' } ? never : K;
}[ContractKey];

type SuccessOf<K extends ContractKey> =
  Definition<K> extends { status: infer S } ? (S extends readonly number[] ? S[number] : S) : 200;

type Errors<K extends ContractKey> = Definition<K> extends { errors: infer E } ? E : object;

type DeclaredError<K extends ContractKey> = {
  [S in keyof Errors<K>]: { status: S; body: Errors<K>[S] extends z.ZodType ? z.input<Errors<K>[S]> : undefined };
}[keyof Errors<K>];

/** Statuses a layer above a route may answer with. Listed one by one so that a status narrows the body. */
type CommonStatus = 400 | 401 | 403 | 404 | 406 | 409 | 413 | 415 | 500 | 501 | 502 | 503 | 504;

type ValidationError<K extends ContractKey> =
  Definition<K> extends { validateInput: true } ? { status: 400; body: InvalidRequest } : never;

/** What a call can get back, told apart by `status`. */
export type RouteResult<K extends ContractKey> =
  | { status: SuccessOf<K>; body: RouteResponse<K> }
  | DeclaredError<K>
  | ValidationError<K>
  | { status: Exclude<CommonStatus, keyof Errors<K> | SuccessOf<K>>; body: ApiError };
