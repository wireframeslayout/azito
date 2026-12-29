/** Parse the question JSON once; consumers decide whether they need legacy or display-safe fields. */
export function parseQuestionJson(raw: string | null): unknown {
  return raw === null ? [] : JSON.parse(raw) as unknown;
}
