import { apiWithStatus } from '../../api/client';

/** One read of a transcript's entries, by the path of the conversation and the query. The one place that asks for them. */
export function readTranscript<T>(path: string): Promise<{ status: number; body: T }> {
  return apiWithStatus<T>(path);
}
