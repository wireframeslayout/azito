export interface LanePartner {
  stepId: string;
  /** From 0. */
  lane: number;
  /** How many partners the step asks. */
  lanes: number;
  profile: string | null;
}

/** `review 1/2 [opus]`, to tell the partners of one step apart. Null for a step with one partner, which needs no such name. */
export function laneName({ stepId, lane, lanes, profile }: LanePartner): string | null {
  if (lanes < 2) return null;
  // A row nothing could carry out (`unknown_step_kind`) has no profile.
  return `${stepId} ${lane + 1}/${lanes}${profile === null ? '' : ` [${profile}]`}`;
}
