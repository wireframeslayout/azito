import type { ApiError, JsonRouteKey, RouteResponse } from '@azito/contract';
import { callApiWithStatus } from './contractClient';

/** The success body of a call; anything else is thrown with what the hub said. */
export async function readRoute<K extends JsonRouteKey>(...args: Parameters<typeof callApiWithStatus<K>>): Promise<RouteResponse<K>> {
  const result = await callApiWithStatus<K>(...args) as unknown as { status: number; body: unknown };
  if (result.status >= 200 && result.status < 300) return result.body as RouteResponse<K>;
  throw new Error((result.body as Partial<ApiError>).error ?? `HTTP ${result.status}`);
}
