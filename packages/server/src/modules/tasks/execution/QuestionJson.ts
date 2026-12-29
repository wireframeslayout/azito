export interface ReadableQuestion {
  text: string;
  type: string;
  options?: string[];
}

export interface ReadableQuestions {
  value: ReadableQuestion[] | null;
  readable: boolean;
}

/** Parse the question JSON once; legacy route callers can retain parse-only behavior. */
export function parseQuestionJson(raw: string | null): unknown {
  return raw === null ? [] : JSON.parse(raw) as unknown;
}

/** Shared display/held-answer shape validation and legacy type default. */
export function readQuestionJson(raw: string | null): ReadableQuestions {
  try {
    const parsed = parseQuestionJson(raw);
    if (!Array.isArray(parsed) || parsed.some((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return true;
      return typeof (entry as Record<string, unknown>)['text'] !== 'string';
    })) return { value: null, readable: false };
    return {
      value: parsed.map((entry) => {
        const question = entry as Record<string, unknown>;
        return {
          text: question['text'] as string,
          type: typeof question['type'] === 'string' ? question['type'] : 'text',
          ...(Array.isArray(question['options']) && question['options'].every((option) => typeof option === 'string')
            ? { options: question['options'] as string[] }
            : {}),
        };
      }),
      readable: true,
    };
  } catch {
    return { value: null, readable: false };
  }
}
