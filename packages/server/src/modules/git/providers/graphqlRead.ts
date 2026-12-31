import { GitProviderHttpError, type WatchReadOptions } from './types';
import { retryAfterMs, watchInit } from './watchRead';

/**
 * One GraphQL query. Anything but a whole answer rejects: an HTTP refusal, and `errors` beside the data. The message never
 * holds the key or what was answered, which can quote it.
 */
export async function graphqlRead(
  url: string, headers: Record<string, string>, limitHeaders: 'x-ratelimit' | 'ratelimit',
  query: string, variables: Record<string, unknown>, opts: WatchReadOptions,
): Promise<unknown> {
  const res = await fetch(url, {
    ...watchInit(opts), method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }),
  });
  const refused = (): GitProviderHttpError => (
    new GitProviderHttpError(`GraphQL refused (HTTP ${res.status})`, res.status, retryAfterMs(res.headers, limitHeaders))
  );
  if (!res.ok) throw refused();
  const answer = await res.json() as { data?: unknown; errors?: unknown };
  if (answer.errors !== undefined) throw refused();
  return answer.data;
}
