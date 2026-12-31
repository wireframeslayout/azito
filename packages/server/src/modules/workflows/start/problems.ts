/** Why a workflow run cannot be started. `stepId` is null for what is not one step's. */
export interface StartProblem {
  stepId: string | null;
  code: string;
  message: string;
  /** The folder, branch or name the reason is about, for a screen that says the reason in its own words. */
  detail?: string;
  /** The sub-thread of a `many` workflow the reason is about. */
  threadId?: number;
}

export const problem = (code: string, message: string, detail?: string, stepId: string | null = null): StartProblem => (
  { stepId, code, message, ...(detail !== undefined && { detail }) }
);

/** The conversations named in what has not stopped. */
export const conversationsNamed = (left: readonly string[]): string | undefined => left.join(' ').match(/W-\d+/g)?.join(', ');
