/**
 * What a push step's row says when the pull request that was there already goes into another branch than the run was shown
 * to: the server writes it, the screen words it.
 */
export interface PrOtherBase {
  number: number;
  /** Where the pull request goes. It is left as it is. */
  base: string;
  /** Where the run was shown to open one. */
  shown: string;
}

export const prOtherBaseReason = ({ number, base, shown }: PrOtherBase): string => `pr_other_base: ${number} ${base} ${shown}`;

/** A branch name holds no space, so the three parts are told apart. */
export function readPrOtherBase(reason: string): PrOtherBase | null {
  const found = /(?:^|; )pr_other_base: (\d+) (\S+) (\S+?)(?=; |$)/.exec(reason);
  return found ? { number: Number(found[1]), base: found[2], shown: found[3] } : null;
}
