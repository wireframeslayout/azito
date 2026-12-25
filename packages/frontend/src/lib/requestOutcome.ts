import { failureOf } from './failureReason';

/**
 * How a request sent with `api()` ended. `refused`: the hub answered that it did not do it. `unknown`: no usable
 * answer came back, so it may or may not have been done.
 */
export type RequestOutcome<T> =
  | { kind: 'ok'; body: T }
  | { kind: 'refused'; body: T; reason: string }
  | { kind: 'unknown'; reason: string };

export async function outcomeOf<T>(request: Promise<T>): Promise<RequestOutcome<T>> {
  let body: T;
  try {
    body = await request;
  } catch (err) {
    return { kind: 'unknown', reason: err instanceof Error ? err.message : String(err) };
  }
  const reason = await failureOf(Promise.resolve(body));
  return reason === null ? { kind: 'ok', body } : { kind: 'refused', body, reason };
}
