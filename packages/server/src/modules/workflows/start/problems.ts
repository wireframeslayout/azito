/** Why a workflow run cannot be started. `stepId` is null for what is not one step's. */
export interface StartProblem {
  stepId: string | null;
  code: string;
  message: string;
  /** The folder to be trusted. */
  path?: string;
}

export const problem = (code: string, message: string, stepId: string | null = null): StartProblem => ({ stepId, code, message });
